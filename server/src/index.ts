import cors from "@fastify/cors";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { answerQuestions, scoreFit, tailor } from "./ai.js";
import { migrate, pool } from "./db.js";
import { describeAi } from "./llm.js";
import { markdownToPdf, textToPdf } from "./pdf.js";
import { getJob, getProfile, saveFit, saveProfile, upsertJob } from "./store.js";

const app = Fastify({ logger: true, bodyLimit: 1024 * 1024 });
// Railway's proxy sets X-Real-IP itself. X-Forwarded-For can be typed in by the caller to dodge the login limit.
const clientIp = (req: FastifyRequest) => String(req.headers["x-real-ip"] ?? "").trim() || req.ip;
// Only the Luna extension may call from another origin; the dashboard is served from this one.
await app.register(cors, { origin: [/^chrome-extension:\/\/[a-p]{32}$/], methods: ["GET", "POST", "PUT", "PATCH", "DELETE"] });

const DASHBOARD_HTML = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const scriptHashes = [...DASHBOARD_HTML.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  .map((m) => `'sha256-${createHash("sha256").update(m[1]!).digest("base64")}'`).join(" ");
const CSP = `default-src 'self'; script-src ${scriptHashes}; style-src 'unsafe-inline'; img-src 'self' data: blob:; object-src 'self' blob:; frame-src blob:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`;
app.addHook("onSend", async (_req, reply) => {
  reply.headers({
    "content-security-policy": CSP,
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
    "strict-transport-security": "max-age=31536000",
    "x-robots-tag": "noindex, nofollow",
    "cache-control": "no-store",
  });
});

/** Remove control characters from every piece of text that arrives. */
function clean(v: unknown, depth = 0): unknown {
  if (depth > 12) throw Object.assign(new Error("Input is nested too deeply"), { statusCode: 400 });
  // eslint-disable-next-line no-control-regex
  if (typeof v === "string") return v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, "");
  if (Array.isArray(v)) return v.map((x) => clean(x, depth + 1));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [clean(k), clean(x, depth + 1)]));
  return v;
}
app.addHook("preValidation", async (req) => { req.body = clean(req.body); });
const text = (max: number) => z.string().max(max);
const webUrl = text(2000).regex(/^https?:\/\//i, "must be a web address"); // no javascript: links

// --- Auth: every route except /health needs the x-api-key header -------------
const API_KEY = process.env.APP_API_KEY ?? "";
if (API_KEY.length < 16) {
  console.error("APP_API_KEY must be set to a random string of at least 16 characters");
  process.exit(1);
}
const sha = (v: string) => createHash("sha256").update(v).digest();
const keyHash = sha(API_KEY);
const same = (a: string, bHash: Buffer) => timingSafeEqual(sha(a), bHash);

// --- Dashboard login: DASHBOARD_USER + DASHBOARD_PASSWORD -> signed session token (7 days) ---
const DASH_USER = process.env.DASHBOARD_USER ?? "";
const DASH_PASS = process.env.DASHBOARD_PASSWORD ?? "";
const SESSION_DAYS = 7;
// The username and password are part of the signing key, so changing either one signs everyone out.
const sessionKey = createHmac("sha256", API_KEY).update(`luna-session\0${DASH_USER}\0${DASH_PASS}`).digest();
const sign = (payload: string) => createHmac("sha256", sessionKey).update(payload).digest("base64url");
function makeToken(user: string): string {
  const payload = Buffer.from(JSON.stringify({ u: user, exp: Date.now() + SESSION_DAYS * 864e5 })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}
function validToken(token: string): boolean {
  if (!DASH_USER || !DASH_PASS) return false;
  const [payload, sig] = token.slice(0, 500).split(".");
  if (!payload || !sig) return false;
  const expected = sign(payload);
  if (!same(sig, sha(expected))) return false;
  try {
    const { exp } = JSON.parse(Buffer.from(payload, "base64url").toString());
    return typeof exp === "number" && exp > Date.now();
  } catch {
    return false;
  }
}

// Slow down password guessing: 5 wrong tries per IP -> locked for 15 minutes.
const failures = new Map<string, { n: number; until: number }>();

app.addHook("onRequest", async (req, reply) => {
  const path = req.url.split("?")[0];
  if (["/health", "/", "/app", "/login"].includes(path) || req.method === "OPTIONS") return;
  const key = String(req.headers["x-api-key"] ?? "");
  if (key && same(key, keyHash)) return; // Chrome extension / scripts
  const auth = String(req.headers.authorization ?? "");
  if (auth.startsWith("Bearer ") && validToken(auth.slice(7))) return; // dashboard session
  return reply.code(401).send({ error: "unauthorized" });
});

app.post("/login", async (req, reply) => {
  const ip = clientIp(req);
  if (failures.size > 10_000) for (const [k, v] of failures) if (v.until < Date.now()) failures.delete(k);
  const f = failures.get(ip);
  if (f && f.until > Date.now()) {
    return reply.code(429).send({ error: "Too many wrong attempts. Try again in 15 minutes." });
  }
  const b = z.object({ username: text(200), password: text(200) }).parse(req.body);
  if (!DASH_USER || !DASH_PASS) {
    return reply.code(400).send({ error: "Login isn't set up: add DASHBOARD_USER and DASHBOARD_PASSWORD in Railway." });
  }
  const ok =
    timingSafeEqual(sha(b.username.trim().toLowerCase()), sha(DASH_USER.trim().toLowerCase())) &&
    timingSafeEqual(sha(b.password), sha(DASH_PASS));
  if (!ok) {
    const lockExpired = f !== undefined && f.until > 0 && f.until <= Date.now();
    const n = (lockExpired ? 0 : (f?.n ?? 0)) + 1;
    failures.set(ip, { n, until: n >= 5 ? Date.now() + 15 * 60_000 : 0 });
    return reply.code(401).send({ error: "Wrong username or password." });
  }
  failures.delete(ip);
  return { token: makeToken(DASH_USER), days: SESSION_DAYS };
});

app.get("/health", async () => ({ ok: true }));

// --- Web dashboard (static page; it asks for your APP_API_KEY and sends it on every call) ---
app.get("/", async (_req, reply) => reply.redirect("/app"));
app.get("/app", async (_req, reply) =>
  reply.header("content-type", "text/html; charset=utf-8").send(DASHBOARD_HTML),
);

app.get("/stats", async () => {
  const { rows } = await pool.query(`
    select
      (select count(*) from jobs where status = 'new' and coalesce(fit_score,0) >= 7)::int as strong_new,
      (select count(*) from jobs where status = 'new')::int as all_new,
      (select count(*) from applications where status = 'To apply')::int as to_apply,
      (select count(*) from applications where applied_at >= current_date - 7)::int as applied_week,
      (select count(*) from applications where status = 'Applied')::int as applied,
      (select count(*) from applications where status = 'Interviewing')::int as interviewing,
      (select count(*) from applications where status = 'Offer')::int as offers,
      (select count(*) from applications where status = 'Applied' and follow_up_by <= current_date)::int as follow_ups_due`);
  return rows[0];
});
app.get("/ai", async () => describeAi()); // which provider/model each task uses

// --- Profile -------------------------------------------------------------------
app.get("/profile", async () => getProfile());
app.get("/profile/resume.pdf", async (_req, reply) => {
  const p = await getProfile();
  if (!p.resume_md.trim()) return reply.code(404).send({ error: "No resume saved in your profile yet" });
  const who = (p.data.name ?? "Candidate").replace(/[^\w]+/g, "_");
  return reply
    .header("content-type", "application/pdf")
    .header("content-disposition", `inline; filename="${who}_Resume.pdf"`)
    .send(Buffer.from(await markdownToPdf(p.resume_md)));
});
app.put("/profile", async (req) => {
  const body = z
    .object({ data: z.record(z.any()).optional(), resume_md: text(100_000).optional() })
    .parse(req.body);
  return saveProfile(body);
});

// --- Companies the daily worker watches ---------------------------------------------
app.get("/companies", async () => (await pool.query("select * from companies order by name")).rows);
app.post("/companies", async (req) => {
  const b = z
    .object({ name: text(200).min(1), ats: z.enum(["greenhouse", "lever", "ashby"]), board_token: text(200).regex(/^[\w.-]+$/) })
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
    `select id, source, company, title, location, url, salary, posted_at, fit_score, fit_summary, fit_details, status, created_at
     from jobs where coalesce(fit_score,0) >= $1 and ($2::text is null or status = $2)
     order by fit_score desc nulls last, created_at desc limit 200`,
    [min, req.query.status ?? null],
  );
  return rows;
});

app.get<{ Params: { id: string } }>("/jobs/:id", async (req, reply) => {
  const { rows } = await pool.query("select * from jobs where id = $1", [Number(req.params.id)]);
  return rows[0] ?? reply.code(404).send({ error: "not found" });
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
      url: webUrl,
      company: text(300).default("Unknown"),
      title: text(300).default("Unknown role"),
      location: text(300).optional(),
      description: text(200_000).min(50),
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
async function createApplication(job: Awaited<ReturnType<typeof getJob>> & {}) {
  const profile = await getProfile();
  const t = await tailor(profile, job);
  const { rows } = await pool.query(
    `insert into applications (job_id, company, title, url, resume_md, cover_letter, ats_score, review)
     values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`,
    [job.id, job.company, job.title, job.url, t.resume_md, t.cover_letter, t.ats_score, JSON.stringify(t.review)],
  );
  await pool.query("update jobs set status = 'saved' where id = $1 and status = 'new'", [job.id]);
  return rows[0];
}

/** Tailor resume + cover letter for a job and create an application record. */
app.post<{ Params: { id: string } }>("/jobs/:id/apply", async (req, reply) => {
  const job = await getJob(Number(req.params.id));
  if (!job) return reply.code(404).send({ error: "job not found" });
  return createApplication(job);
});

/**
 * Used by the extension while you apply: given the job you're applying to (from the page),
 * reuse its tailored application if one exists, otherwise tailor one now.
 */
app.post("/apply-from-page", async (req) => {
  const b = z
    .object({
      url: webUrl,
      company: text(300).default("Unknown"),
      title: text(300).default("Unknown role"),
      location: text(300).optional(),
      description: text(200_000).min(200),
    })
    .parse(req.body);
  const profile = await getProfile();
  if (!profile.resume_md.trim()) throw new Error("Add your resume in Luna's profile first.");
  const base = b.url.split(/[?#]/)[0].replace(/\/(apply|application)\/?$/, "").replace(/\/+$/, "");
  const existing = await pool.query(
    `select a.* from applications a left join jobs j on j.id = a.job_id
     where rtrim(split_part(coalesce(a.url, j.url, ''), '?', 1), '/') = $1
        or (lower(a.company) = lower($2) and lower(a.title) = lower($3) and a.created_at > now() - interval '30 days')
     order by a.created_at desc limit 1`,
    [base, b.company, b.title],
  );
  if (existing.rows[0]) return { ...existing.rows[0], reused: true };
  const { id } = await upsertJob({ ...b, url: base, source: "manual", external_id: base });
  const job = await getJob(id);
  return { ...(await createApplication(job!)), reused: false };
});

// --- Applications -------------------------------------------------------------------
app.get("/applications", async () =>
  (await pool.query(
    `select a.id, a.job_id, a.company, a.title, a.url, a.status, a.applied_at, a.follow_up_by, a.notes, a.created_at,
            a.ats_score, a.review->>'verdict' as verdict,
            j.fit_score, j.location, j.salary
     from applications a left join jobs j on j.id = a.job_id
     order by a.created_at desc`,
  )).rows,
);

/** Find the application for a page the user is on (matched on the job URL, ignoring the query string). */
app.get<{ Querystring: { url?: string } }>("/applications/lookup", async (req) => {
  const raw = req.query.url ?? "";
  const base = raw.split(/[?#]/)[0].replace(/\/(apply|application)\/?$/, "").replace(/\/+$/, "");
  if (!base) return { application: null };
  const { rows } = await pool.query(
    `select a.id, a.company, a.title, a.cover_letter, a.answers from applications a
     left join jobs j on j.id = a.job_id
     where coalesce(a.url, j.url, '') <> ''
       and (rtrim(split_part(coalesce(a.url, j.url), '?', 1), '/') = $1
            or $2 like rtrim(split_part(coalesce(a.url, j.url), '?', 1), '/') || '%')
     order by a.created_at desc limit 1`,
    [base, raw],
  );
  return { application: rows[0] ?? null };
});

app.get<{ Params: { id: string } }>("/applications/:id", async (req, reply) => {
  const { rows } = await pool.query("select * from applications where id = $1", [Number(req.params.id)]);
  return rows[0] ?? reply.code(404).send({ error: "not found" });
});

app.patch<{ Params: { id: string } }>("/applications/:id", async (req) => {
  const b = z
    .object({
      status: z.enum(["To apply", "Applied", "Interviewing", "Offer", "Rejected", "Withdrawn"]).optional(),
      notes: text(20_000).optional(),
      resume_md: text(100_000).optional(),
      cover_letter: text(50_000).optional(),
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
  const b = z.object({ questions: z.array(text(2000)).min(1).max(30) }).parse(req.body);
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
      : await textToPdf(rows[0].cover_letter ?? "", {
          name: profile.data.name,
          contact: [profile.data.location, profile.data.phone, profile.data.email, profile.data.linkedin?.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")]
            .filter(Boolean)
            .join(" | "),
        });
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
app.setErrorHandler((err: unknown, req, reply) => {
  if (err instanceof z.ZodError) return reply.code(400).send({ error: err.issues });
  const e = err as { statusCode?: number; message?: string };
  req.log.error(err);
  // Only someone already signed in gets the detail (it is your own app, and AI errors are useful to see).
  const open = ["/", "/app", "/login", "/health"].includes(req.url.split("?")[0]!);
  reply.code(e.statusCode ?? 500).send({ error: open ? "Something went wrong. Please try again." : (e.message ?? String(err)) });
});

await migrate();
await app.listen({ port: Number(process.env.PORT ?? 3000), host: "0.0.0.0" });
