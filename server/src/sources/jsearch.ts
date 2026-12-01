// JSearch: real-time Google for Jobs results, which include listings from
// LinkedIn, Indeed, Dice, Glassdoor, ZipRecruiter and company career pages.
// Two ways to reach it (each query below = 1 request):
//   APIFY_TOKEN   -> Apify actor openweb-ninja/jsearch (~$0.005/request, covered by Apify's free monthly credit)
//   RAPIDAPI_KEY  -> RapidAPI JSearch (free plan: 200 requests/month)
import type { JobInput, Profile } from "../types.js";

interface JSearchJob {
  job_id: string;
  employer_name?: string;
  job_title?: string;
  job_publisher?: string;
  job_apply_link?: string;
  job_description?: string;
  job_city?: string;
  job_state?: string;
  job_country?: string;
  job_is_remote?: boolean;
  job_posted_at_datetime_utc?: string;
  job_min_salary?: number | null;
  job_max_salary?: number | null;
  job_salary_period?: string | null;
}

/** Build today's searches: JSEARCH_QUERIES ("q1; q2") if set, else from the profile. */
export function jsearchQueries(p: Profile): { query: string; remote: boolean }[] {
  const custom = process.env.JSEARCH_QUERIES;
  if (custom) {
    return custom
      .split(";")
      .map((q) => q.trim())
      .filter(Boolean)
      .map((q) => ({ query: q, remote: /\bremote\b/i.test(q) }));
  }
  const locs = p.data.locations ?? [];
  const anywhereUS = locs.length === 0 || locs.some((x) => /^(usa|us|united states|anywhere in usa)$/i.test(x.trim()));
  const out: { query: string; remote: boolean }[] = [];
  if (anywhereUS) {
    // One nationwide search per title (remote jobs are included in these results).
    const titles = (p.data.targetTitles ?? []).slice(0, Number(process.env.JSEARCH_TITLES ?? 6));
    for (const t of titles) out.push({ query: `${t} jobs in USA`, remote: false });
    return out;
  }
  const titles = (p.data.targetTitles ?? []).slice(0, Number(process.env.JSEARCH_TITLES ?? 3));
  const city = locs[0] ?? p.data.location ?? "";
  for (const t of titles) {
    if (city) out.push({ query: `${t} in ${city}`, remote: false });
    if (p.data.remoteOk) out.push({ query: `${t} remote`, remote: true });
  }
  return out;
}

export const jsearchEnabled = () => Boolean(process.env.APIFY_TOKEN || process.env.RAPIDAPI_KEY);

async function viaApify(query: string, remote: boolean): Promise<JSearchJob[]> {
  const input = {
    endpoint: "/search-v2",
    query,
    num_pages: 1,
    country: "us",
    date_posted: process.env.JSEARCH_DATE_POSTED ?? "3days",
    work_from_home: remote,
  };
  const res = await fetch(
    "https://api.apify.com/v2/acts/openweb-ninja~jsearch/run-sync-get-dataset-items?timeout=120",
    {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${process.env.APIFY_TOKEN}` },
      body: JSON.stringify(input),
    },
  );
  if (!res.ok) throw new Error(`Apify JSearch HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const items = (await res.json()) as (JSearchJob & { data?: JSearchJob[] | { jobs?: JSearchJob[] } })[];
  // Items are normally job objects; accept a wrapped response too, just in case.
  return items.flatMap((it) =>
    it.job_id ? [it] : Array.isArray(it.data) ? it.data : (it.data?.jobs ?? []),
  );
}

async function viaRapidApi(query: string, remote: boolean): Promise<JSearchJob[]> {
  const params = new URLSearchParams({
    query,
    page: "1",
    num_pages: "1",
    country: "us",
    date_posted: process.env.JSEARCH_DATE_POSTED ?? "3days",
  });
  if (remote) params.set("remote_jobs_only", "true");
  const res = await fetch(`https://jsearch.p.rapidapi.com/search?${params}`, {
    headers: { "x-rapidapi-key": process.env.RAPIDAPI_KEY!, "x-rapidapi-host": "jsearch.p.rapidapi.com" },
  });
  if (!res.ok) throw new Error(`JSearch HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return ((await res.json()) as { data?: JSearchJob[] }).data ?? [];
}

export async function jsearch(query: string, remote: boolean): Promise<JobInput[]> {
  if (!jsearchEnabled()) return [];
  const jobs = process.env.APIFY_TOKEN ? await viaApify(query, remote) : await viaRapidApi(query, remote);
  return jobs.map((j) => {
    const place = [j.job_city, j.job_state].filter(Boolean).join(", ");
    const salary =
      j.job_min_salary && j.job_max_salary
        ? `$${Math.round(j.job_min_salary).toLocaleString()}-$${Math.round(j.job_max_salary).toLocaleString()}${j.job_salary_period ? ` / ${j.job_salary_period.toLowerCase()}` : ""}`
        : undefined;
    return {
      source: "jsearch",
      external_id: j.job_id,
      company: j.employer_name ?? "Unknown",
      title: j.job_title ?? "Untitled",
      location: [place, j.job_is_remote ? "Remote" : "", j.job_publisher ? `via ${j.job_publisher}` : ""]
        .filter(Boolean)
        .join(" · "),
      url: j.job_apply_link,
      description: j.job_description ?? "",
      salary,
      posted_at: j.job_posted_at_datetime_utc ?? null,
    };
  });
}
