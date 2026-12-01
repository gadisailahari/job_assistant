import cors from "@fastify/cors";
import Fastify, { type FastifyReply } from "fastify";
import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { answerQuestions, scoreFit, tailor } from "./ai.js";
import { migrate, pool } from "./db.js";
import { describeAi } from "./llm.js";
import { markdownToPdf, textToPdf } from "./pdf.js";
import { getJob, getProfile, saveFit, saveProfile, upsertJob } from "./store.js";

const app = Fastify({ logger: true, bodyLimit: 2 * 1024 * 1024 });
await app.register(cors, { origin: true });

// --- Auth: every route except /health needs the x-api-key header -------------
const API_KEY = process.env.APP_API_KEY ?? "";
if (API_KEY.length < 16) {
  console.error("APP_API_KEY must be set to a random string of at least 16 characters");
  process.exit(1);
}
const keyHash = createHash("sha256").update(API_KEY).digest();
app.addHook("onRequest", async (req, reply) => {
  if (req.url === "/health" || req.method === "OPTIONS") return;
  const given = createHash("sha256").update(String(req.headers["x-api-key"] ?? "")).digest();
  if (!timingSafeEqual(given, keyHash)) return reply.code(401).send({ error: "unauthorized" });
});

app.get("/health", async () => ({ ok: true }));
app.get("/ai", async () => describeAi()); // which provider/model each task uses

// --- Profile -------------------------------------------------------------------
app.get("/profile", async () => getProfile());
app.put("/profile", async (req) => {
  const body = z
    .object({ data: z.record(z.any()).optional(), resume_md: z.string().optional() })
    .parse(req.body);
  return saveProfile(body);
});

// --- Companies the daily worker watches ---------------------------------------------
app.get("/companies", async () => (await pool.query("select * from companies order by name")).rows);
app.post("/companies", async (req) => {
  const b = z
    .object({ name: z.string().min(1), ats: z.enum(["greenhouse", "lever", "ashby"]), board_token: z.string().min(1) })
    .parse(req.body);
  const { rows } = await pool.query(
    `insert into companies (name, ats, board_token) values ($1,$2,$3)
     on conflict (ats, board_token) do update set name = excluded.name returning *`,
    [b.name, b.ats, b.board_token],
  );
  return rows[0];
});
app.delete<{ Params: { id: string } }>("/companies/:id", async (req) => {
  await pool.query("delete from companies where id = $1", [Number(req.params.id)]);
  return { ok: true };
});

// --- Jobs ---------------------------------------------------------------------------
app.get<{ Querystring: { minScore?: string; status?: string } }>("/jobs", async (req) => {
  const min = Number(req.query.minScore ?? 0);
  const { rows } = await pool.query(
    `select id, company, title, location, url, salary, fit_score, fit_summary, fit_details, status, created_at
     from jobs where coalesce(fit_score,0) >= $1 and ($2::text is null or status = $2)
     order by created_at desc, fit_score desc nulls last limit 200`,
    [min, req.query.status ?? null],
  );
  return rows;
});

app.patch<{ Params: { id: string } }>("/jobs/:id", async (req) => {
  const b = z.object({ status: z.enum(["new", "saved", "skipped", "applied"]) }).parse(req.body);
  await pool.query("update jobs set status = $2 where id = $1", [Number(req.params.id), b.status]);
  return { ok: true };
});

/** Analyze any job page (sent by the Chrome extension) and score the fit. */
app.post("/analyze", async (req) => {
  const b = z
    .object({
      url: z.string(),
      company: z.string().default("Unknown"),
      title: z.string().default("Unknown role"),
      location: z.string().optional(),
      description: z.string().min(50),
    })
    .parse(req.body);
  const profile = await getProfile();
  if (!profile.resume_md.trim()) throw new Error("Add your resume in the extension options first.");
  const job = { ...b, source: "manual", external_id: b.url.split("?")[0] };
  const { id } = await upsertJob(job);
  const fit = await scoreFit(profile, job);
  await saveFit(id, fit);
  return { id, ...job, fit };
});

/** Tailor resume + cover letter for a job and create an application record. */
app.post<{ Params: { id: string } }>("/jobs/:id/apply", async (req, reply) => {
  const job = await getJob(Number(req.params.id));
  if (!job) return reply.code(404).send({ error: "job not found" });
  const profile = await getProfile();
  const { resume_md, cover_letter } = await tailor(profile, job);
  const { rows } = await pool.query(
    `insert into applications (job_id, company, title, url, resume_md, cover_letter)
     values ($1,$2,$3,$4,$5,$6) returning *`,
    [job.id, job.company, job.title, job.url, resume_md, cover_letter],
  );
  await pool.query("update jobs set status = 'saved' where id = $1 and status = 'new'", [job.id]);
  return rows[0];
});

// --- Applications -------------------------------------------------------------------
app.get("/applications", async () =>
  (await pool.query(
    "select id, job_id, company, title, url, status, applied_at, follow_up_by, notes, created_at from applications order by created_at desc",
  )).rows,
);

app.get<{ Params: { id: string } }>("/applications/:id", async (req, reply) => {
  const { rows } = await pool.query("select * from applications where id = $1", [Number(req.params.id)]);
  return rows[0] ?? reply.code(404).send({ error: "not found" });
});

app.patch<{ Params: { id: string } }>("/applications/:id", async (req) => {
  const b = z
    .object({
      status: z.enum(["To apply", "Applied", "Interviewing", "Offer", "Rejected", "Withdrawn"]).optional(),
      notes: z.string().optional(),
      resume_md: z.string().optional(),
      cover_letter: z.string().optional(),
    })
    .parse(req.body);
  const id = Number(req.params.id);
  const { rows } = await pool.query(
    `update applications set
       status = coalesce($2, status),
       notes = coalesce($3, notes),
       resume_md = coalesce($4, resume_md),
       cover_letter = coalesce($5, cover_letter),
       applied_at = case when $2 = 'Applied' and applied_at is null then current_date else applied_at end,
       follow_up_by = case when $2 = 'Applied' and follow_up_by is null then current_date + 7 else follow_up_by end
     where id = $1 returning *`,
    [id, b.status ?? null, b.notes ?? null, b.resume_md ?? null, b.cover_letter ?? null],
  );
  if (b.status === "Applied" && rows[0]?.job_id) {
    await pool.query("update jobs set status = 'applied' where id = $1", [rows[0].job_id]);
  }
  return rows[0];
});

/** Draft answers to the free-text questions found on an application form. */
app.post<{ Params: { id: string } }>("/applications/:id/answers", async (req, reply) => {
  const b = z.object({ questions: z.array(z.string()).min(1).max(30) }).parse(req.body);
  const { rows } = await pool.query("select * from applications where id = $1", [Number(req.params.id)]);
  if (!rows[0]) return reply.code(404).send({ error: "not found" });
  const job = rows[0].job_id ? await getJob(rows[0].job_id) : undefined;
  const profile = await getProfile();
  const answers = await answerQuestions(
    { ...profile, resume_md: rows[0].resume_md || profile.resume_md },
    job ?? { source: "manual", external_id: "", company: rows[0].company, title: rows[0].title, description: "" },
    b.questions,
  );
  await pool.query("update applications set answers = $2 where id = $1", [rows[0].id, JSON.stringify(answers)]);
  return { answers };
});

async function sendPdf(id: number, kind: "resume" | "cover-letter", reply: FastifyReply) {
  const { rows } = await pool.query("select * from applications where id = $1", [id]);
  if (!rows[0]) return reply.code(404).send({ error: "not found" });
  const profile = await getProfile();
  const who = (profile.data.name ?? "Candidate").replace(/[^\w]+/g, "_");
  const bytes =
    kind === "resume"
      ? await markdownToPdf(rows[0].resume_md ?? "")
      : await textToPdf(rows[0].cover_letter ?? "");
  const name = kind === "resume" ? `${who}_Resume.pdf` : `${who}_Cover_Letter.pdf`;
  return reply
    .header("content-type", "application/pdf")
    .header("content-disposition", `inline; filename="${name}"`)
    .send(Buffer.from(bytes));
}
app.get<{ Params: { id: string } }>("/applications/:id/resume.pdf", (req, reply) =>
  sendPdf(Number(req.params.id), "resume", reply),
);
app.get<{ Params: { id: string } }>("/applications/:id/cover-letter.pdf", (req, reply) =>
  sendPdf(Number(req.params.id), "cover-letter", reply),
);

// --- Start ------------------------------------------------------------------------
app.setErrorHandler((err: unknown, _req, reply) => {
  if (err instanceof z.ZodError) return reply.code(400).send({ error: err.issues });
  const e = err as { statusCode?: number; message?: string };
  reply.code(e.statusCode ?? 500).send({ error: e.message ?? String(err) });
});

await migrate();
await app.listen({ port: Number(process.env.PORT ?? 3000), host: "0.0.0.0" });
