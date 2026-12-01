import { pool } from "./db.js";
import type { FitResult, JobInput, Profile } from "./types.js";

export async function getProfile(): Promise<Profile> {
  const { rows } = await pool.query("select data, resume_md from profile where id = 1");
  return rows[0] ?? { data: {}, resume_md: "" };
}

export async function saveProfile(p: Partial<Profile>): Promise<Profile> {
  const cur = await getProfile();
  const data = p.data ?? cur.data;
  const resume = p.resume_md ?? cur.resume_md;
  await pool.query(
    "update profile set data = $1, resume_md = $2, updated_at = now() where id = 1",
    [data, resume],
  );
  return { data, resume_md: resume };
}

/** Insert a job if new; returns its id and whether it was new. */
export async function upsertJob(j: JobInput): Promise<{ id: number; isNew: boolean }> {
  const { rows } = await pool.query(
    `insert into jobs (source, external_id, company, title, location, url, description, salary, posted_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     on conflict (source, external_id) do update set
       title = excluded.title, location = excluded.location, url = excluded.url,
       description = excluded.description, salary = coalesce(excluded.salary, jobs.salary)
     returning id, (xmax = 0) as is_new`,
    [j.source, j.external_id, j.company, j.title, j.location ?? null, j.url ?? null, j.description, j.salary ?? null, j.posted_at ?? null],
  );
  return { id: rows[0].id, isNew: rows[0].is_new };
}

export async function saveFit(id: number, fit: FitResult): Promise<void> {
  await pool.query(
    "update jobs set fit_score = $2, fit_summary = $3, fit_details = $4, status = case when $5 then 'skipped' else status end where id = $1",
    [id, fit.score, fit.summary, { matches: fit.matches, gaps: fit.gaps, dealbreaker: fit.dealbreaker }, fit.dealbreaker],
  );
}

export async function getJob(id: number) {
  const { rows } = await pool.query("select * from jobs where id = $1", [id]);
  return rows[0] as (JobInput & { id: number; fit_score: number | null }) | undefined;
}

/** Does a job title/location match the profile's targets? Cheap filter before paying for AI scoring. */
export function matchesTargets(p: Profile, title: string, location = ""): boolean {
  const titles = p.data.targetTitles ?? [];
  const t = title.toLowerCase();
  const titleOk =
    titles.length === 0 ||
    titles.some((target) => target.toLowerCase().split(/\s+/).filter(Boolean).every((w) => t.includes(w)));
  if (!titleOk) return false;
  const locs = (p.data.locations ?? []).map((x) => x.toLowerCase());
  const l = location.toLowerCase();
  // "USA" (or an empty list) means anywhere in the US: keep everything that isn't clearly abroad.
  const anywhereUS = locs.length === 0 || locs.some((x) => ["usa", "us", "united states", "anywhere in usa"].includes(x));
  if (anywhereUS) return !NON_US.test(l) || /\b(united states|usa|us)\b/.test(l);
  if (p.data.remoteOk && /remote|anywhere/.test(l)) return true;
  if (!l) return true;
  return locs.some((x) => l.includes(x));
}

// Locations that are clearly outside the US (used when searching "anywhere in the US").
const NON_US =
  /\b(canada|toronto|vancouver|montreal|ontario|uk|united kingdom|england|london|ireland|dublin|germany|berlin|munich|france|paris|netherlands|amsterdam|spain|madrid|barcelona|portugal|lisbon|poland|warsaw|india|bangalore|bengaluru|hyderabad|pune|mumbai|delhi|chennai|singapore|japan|tokyo|australia|sydney|melbourne|brazil|mexico|argentina|israel|tel aviv|emea|apac|latam|europe)\b/;
