import type { JobInput } from "../types.js";

export type Ats = "greenhouse" | "lever" | "ashby";

export function htmlToText(html: string): string {
  return html
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/<(br|\/p|\/li|\/h\d|\/div)[^>]*>/gi, "\n")
    .replace(/<li[^>]*>/gi, "- ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return (await res.json()) as T;
}

// Greenhouse public Job Board API
async function greenhouse(token: string, company: string): Promise<JobInput[]> {
  type R = {
    jobs: {
      id: number;
      title: string;
      absolute_url: string;
      location?: { name?: string };
      content?: string;
      updated_at?: string;
    }[];
  };
  const r = await getJson<R>(`https://boards-api.greenhouse.io/v1/boards/${token}/jobs?content=true`);
  return r.jobs.map((j) => ({
    source: "greenhouse",
    external_id: `${token}:${j.id}`,
    company,
    title: j.title,
    location: j.location?.name,
    url: j.absolute_url,
    description: htmlToText(j.content ?? ""),
    posted_at: j.updated_at ?? null,
  }));
}

// Lever public Postings API
async function lever(token: string, company: string): Promise<JobInput[]> {
  type R = {
    id: string;
    text: string;
    hostedUrl: string;
    categories?: { location?: string };
    descriptionPlain?: string;
    lists?: { text: string; content: string }[];
    additionalPlain?: string;
    salaryRange?: { min?: number; max?: number; currency?: string };
    createdAt?: number;
  }[];
  const r = await getJson<R>(`https://api.lever.co/v0/postings/${token}?mode=json`);
  return r.map((j) => ({
    source: "lever",
    external_id: `${token}:${j.id}`,
    company,
    title: j.text,
    location: j.categories?.location,
    url: j.hostedUrl,
    description: [
      j.descriptionPlain ?? "",
      ...(j.lists ?? []).map((l) => `${l.text}\n${htmlToText(l.content)}`),
      j.additionalPlain ?? "",
    ].join("\n\n"),
    salary: j.salaryRange?.min
      ? `${j.salaryRange.currency ?? ""} ${j.salaryRange.min}-${j.salaryRange.max ?? ""}`.trim()
      : undefined,
    posted_at: j.createdAt ? new Date(j.createdAt).toISOString() : null,
  }));
}

// Ashby public Job Posting API
async function ashby(token: string, company: string): Promise<JobInput[]> {
  type R = {
    jobs: {
      id: string;
      title: string;
      location?: string;
      isRemote?: boolean;
      jobUrl: string;
      descriptionPlain?: string;
      publishedAt?: string;
      compensation?: { compensationTierSummary?: string };
    }[];
  };
  const r = await getJson<R>(
    `https://api.ashbyhq.com/posting-api/job-board/${token}?includeCompensation=true`,
  );
  return r.jobs.map((j) => ({
    source: "ashby",
    external_id: `${token}:${j.id}`,
    company,
    title: j.title,
    location: [j.location, j.isRemote ? "Remote" : ""].filter(Boolean).join(" / "),
    url: j.jobUrl,
    description: j.descriptionPlain ?? "",
    salary: j.compensation?.compensationTierSummary,
    posted_at: j.publishedAt ?? null,
  }));
}

export function fetchBoard(ats: Ats, token: string, company: string): Promise<JobInput[]> {
  if (ats === "greenhouse") return greenhouse(token, company);
  if (ats === "lever") return lever(token, company);
  return ashby(token, company);
}
