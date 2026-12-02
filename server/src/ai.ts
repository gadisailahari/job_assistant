import { ask, askJson } from "./llm.js";
import type { FitResult, JobInput, Profile } from "./types.js";

const HONESTY =
  "Never invent experience, employers, titles, dates, degrees, certifications, skills or metrics. " +
  "Only rephrase, reorder and emphasize what is in the candidate's resume. If a requirement is not met, do not fake it.";

function between(text: string, tag: string): string {
  const m = text.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
  return m ? m[1].trim() : "";
}

function candidate(profile: Profile): string {
  return `<preferences>${JSON.stringify(profile.data)}</preferences>\n<resume>\n${profile.resume_md}\n</resume>`;
}

function jobText(job: Pick<JobInput, "company" | "title" | "location" | "salary" | "description">): string {
  return `<job>
Company: ${job.company}
Title: ${job.title}
Location: ${job.location ?? "n/a"}
Salary: ${job.salary ?? "n/a"}
Description:
${job.description.slice(0, 12000)}
</job>`;
}

const FIT_SCHEMA = {
  name: "report_fit",
  description: "Report how well the candidate fits the job.",
  input_schema: {
    type: "object",
    properties: {
      score: { type: "integer", minimum: 1, maximum: 10, description: "1 = no fit, 10 = perfect fit" },
      summary: { type: "string", description: "One sentence explaining the score" },
      matches: { type: "array", items: { type: "string" }, description: "Up to 5 short strengths for this job" },
      gaps: { type: "array", items: { type: "string" }, description: "Up to 5 short gaps or risks" },
      dealbreaker: {
        type: "boolean",
        description:
          "True if the job conflicts with the candidate's dealbreakers, location/remote needs, sponsorship needs, or is far below minSalary",
      },
    },
    required: ["score", "summary", "matches", "gaps", "dealbreaker"],
  },
};

export async function scoreFit(profile: Profile, job: JobInput): Promise<FitResult> {
  const r = await askJson<FitResult>(
    "fast",
    "You are a strict technical recruiter. Score how well the candidate fits the job using the report_fit tool. Be concise.",
    `${candidate(profile)}\n${jobText(job)}`,
    1200,
    FIT_SCHEMA,
  );
  r.score = Math.max(1, Math.min(10, Math.round(Number(r.score) || 1)));
  r.matches = (r.matches ?? []).slice(0, 5);
  r.gaps = (r.gaps ?? []).slice(0, 5);
  r.dealbreaker = Boolean(r.dealbreaker);
  return r;
}

// Text that means the model left work for the user: brackets like "[one specific project...]", TODOs, "XX".
const PLACEHOLDER = /\[[^\]\n]{6,}\]|\{\{|\bTODO\b|\bTBD\b|\bXX+\b|\binsert (a|an|your|the)\b|\byour (project|metric|example|name)\b/i;

// Words and patterns that make recruiters think "AI wrote this".
const AI_TELLS = [
  "leverage", "leveraged", "leveraging", "spearhead", "spearheaded", "utilize", "utilized", "harness", "harnessed",
  "cutting-edge", "state-of-the-art", "seamless", "seamlessly", "robust", "synergy", "dynamic", "passionate",
  "results-driven", "detail-oriented", "proven track record", "delve", "tapestry", "landscape", "realm",
  "fast-paced", "innovative solutions", "drive innovation", "thrilled", "excited to", "game-changer", "meticulous",
  "furthermore", "moreover", "in today's", "ever-evolving", "showcase", "pivotal", "foster", "empower",
];

const WRITING_RULES = `Write like an experienced human professional, not like AI:
- Never use these words or phrases: ${AI_TELLS.join(", ")}.
- No em dashes as punctuation; use commas, periods or "and". Date ranges use a plain hyphen ("Aug 2023 - Aug 2024").
- Plain, specific language: tools, systems, numbers, outcomes. No filler adjectives, no self-praise.
- Vary how bullets start. Never start with "Responsible for", "Helped", "Worked on" or "Assisted".
- Numbers as digits (40+, 0.802, 5,114). Only numbers that appear in the original resume.`;

const RESUME_RULES = `Resume rules (ATS + senior recruiter standard):
- Format: "# Full Name", one contact line, then a one-line headline that uses the job's exact title (e.g. "AI Engineer | LLMs, RAG, Agentic Systems").
- Sections, with these exact headings: "## Summary", "## Experience", "## Projects", "## Skills", "## Education", "## Certifications" (omit Certifications if weak or irrelevant). Put Projects before Experience only if the projects match this job much better than the jobs do.
- Summary: 2-3 lines. Target title, real years of experience, 3 core skills that match the job, one concrete proof point with a number.
- Bullets: one line or two at most, each an accomplishment in the form "did X using Y, resulting in Z" when the original supports a result. Max 5 bullets per job, 3 per project. Keep only the 2-4 projects most relevant to this job.
- Mirror the job description's exact keywords and phrasing (tools, methods, title words) wherever the candidate's real experience supports them, so ATS keyword matching succeeds. Never add a keyword the resume does not support.
- Skills: at most 5 grouped lines, most relevant to this job first; drop skills unrelated to this job.
- Keep the candidate's real dates, employers, titles, degrees and certifications exactly as written. If a date is missing, leave it out rather than invent it.
- Fit on one page (about 450-600 words).
- ATS-safe markdown only: no tables, columns, icons, images or special characters beyond "|" in the contact line.`;

function tailorPrompt(profile: Profile, job: JobInput, feedback = ""): string {
  const name = profile.data.name ?? "the candidate";
  return `${candidate(profile)}\n${jobText(job)}

${WRITING_RULES}

Task 1: Rewrite the resume for this exact job.
${RESUME_RULES}

Task 2: Write a COMPLETE, READY-TO-SEND cover letter (300-400 words) that ${name} can submit without editing.
- Start with "Dear <Company> Hiring Team," (or the hiring manager's name if the posting gives it). No address block or date; those are added separately.
- Opening: what specifically draws ${name} to THIS role and company, using details from the job description. Sound like a person, not a template.
- Body: 2-3 paragraphs. Name real projects, employers and results from the resume (project names, tools, numbers) and tie each to a specific requirement of this job. Full prose, no bullet points.
- If the job asks for something the resume doesn't show, lead with the closest real experience; never mention the gap and never invent it.
- Close: location/availability if relevant, GitHub/portfolio links if present, a confident and simple call to action.
- End with "Warm regards," on its own line and then "${name}" on the next line.
- Tone: ${profile.data.tone ?? "warm, direct, professional"}.
- ABSOLUTELY NO placeholders, brackets, template slots, TODOs or notes to the candidate.
${feedback}
Return:
<resume>...markdown...</resume>
<cover_letter>...plain text, paragraphs separated by blank lines...</cover_letter>`;
}

export interface TailorReview {
  keywords: string[];
  missing: string[];
  ats_score: number;
  verdict: "yes" | "maybe" | "no";
  reasons: string[];
  fixes: string[];
  ai_tells: string[];
}

const REVIEW_SCHEMA = {
  name: "review_application",
  description: "Review a tailored resume as a senior technical recruiter and an ATS.",
  input_schema: {
    type: "object",
    properties: {
      keywords: {
        type: "array",
        items: { type: "string" },
        description:
          "The 12-18 most important hard skills, tools, methods and title words from the JOB DESCRIPTION, each a short exact phrase as written in the posting (e.g. 'Databricks', 'RAG', 'Python', 'LLM evaluation').",
      },
      verdict: {
        type: "string",
        enum: ["yes", "maybe", "no"],
        description: "Would a senior recruiter move this resume to a phone screen for this job?",
      },
      reasons: { type: "array", items: { type: "string" }, description: "2-4 short reasons for the verdict" },
      fixes: {
        type: "array",
        items: { type: "string" },
        description:
          "Specific edits that would make the verdict 'yes', using ONLY facts already in the original resume (reorder, reword, cut, surface a number). Empty if nothing to fix.",
      },
      ai_tells: {
        type: "array",
        items: { type: "string" },
        description: "Exact phrases in the resume or cover letter that sound AI-generated or generic",
      },
    },
    required: ["keywords", "verdict", "reasons", "fixes", "ai_tells"],
  },
};

function coverage(keywords: string[], text: string): { found: string[]; missing: string[]; score: number } {
  const t = text.toLowerCase();
  const found: string[] = [];
  const missing: string[] = [];
  for (const k of keywords) {
    const words = k.toLowerCase().split(/[^a-z0-9+#.]+/).filter((w) => w.length > 1);
    const hit = t.includes(k.toLowerCase()) || (words.length > 1 && words.every((w) => t.includes(w)));
    (hit ? found : missing).push(k);
  }
  return { found, missing, score: keywords.length ? Math.round((100 * found.length) / keywords.length) : 0 };
}

async function review(profile: Profile, job: JobInput, resume_md: string, cover_letter: string): Promise<TailorReview> {
  const r = await askJson<Omit<TailorReview, "missing" | "ats_score">>(
    "fast",
    "You are a senior technical recruiter with 15 years of experience hiring AI/ML engineers, and you also know exactly how ATS keyword matching works. Be honest and specific. Use the review_application tool.",
    `${jobText(job)}\n<original_resume>\n${profile.resume_md}\n</original_resume>\n<tailored_resume>\n${resume_md}\n</tailored_resume>\n<cover_letter>\n${cover_letter}\n</cover_letter>`,
    1500,
    REVIEW_SCHEMA,
  );
  const keywords = (r.keywords ?? []).slice(0, 18);
  const cov = coverage(keywords, resume_md);
  // Our own scan for banned phrases, so they are fixed even if the reviewer missed them.
  const text = `${resume_md}\n${cover_letter}`.toLowerCase();
  const tells = [...new Set([...(r.ai_tells ?? []), ...AI_TELLS.filter((w) => new RegExp(`\\b${w}\\b`).test(text))])];
  if (/\u2014/.test(`${resume_md}${cover_letter}`)) tells.push("em dashes");
  return {
    keywords,
    missing: cov.missing,
    ats_score: cov.score,
    verdict: r.verdict ?? "maybe",
    reasons: r.reasons ?? [],
    fixes: r.fixes ?? [],
    ai_tells: tells,
  };
}

function cleanDashes(s: string): string {
  // Em dashes read as AI-written; en dashes (date ranges like "2023 – 2024") become plain hyphens.
  return s.replace(/\s*\u2014\s*/g, ", ").replace(/\s*\u2013\s*/g, " - ").replace(/,\s*,/g, ",");
}

/**
 * Tailor a resume + cover letter, then review them like a senior recruiter and an ATS.
 * If the review isn't a clear "yes" with strong keyword coverage, revise once with that feedback.
 */
export async function tailor(
  profile: Profile,
  job: JobInput,
): Promise<{ resume_md: string; cover_letter: string; ats_score: number; review: TailorReview }> {
  const system = `You are a senior technical recruiter and professional resume writer who has placed hundreds of AI/ML engineers. ${HONESTY}`;
  let out = await ask("smart", system, tailorPrompt(profile, job), 6000);
  let resume_md = between(out, "resume");
  let cover_letter = between(out, "cover_letter");
  if (!resume_md) throw new Error("Model did not return a resume");

  let rev = await review(profile, job, resume_md, cover_letter);
  const placeholder = cover_letter.match(PLACEHOLDER)?.[0] ?? resume_md.match(PLACEHOLDER)?.[0];
  const needsRevision =
    rev.verdict !== "yes" || rev.ats_score < 80 || rev.ai_tells.length > 0 || Boolean(placeholder) || !cover_letter;

  if (needsRevision) {
    const feedback = `
A senior recruiter reviewed your first draft. Revise BOTH documents to fix everything below, using only facts from the original resume.
Verdict: ${rev.verdict}. Reasons: ${rev.reasons.join("; ")}
Fixes to make: ${rev.fixes.join("; ") || "none"}
Job keywords missing from the resume (add each one ONLY where the candidate's real experience supports it, using the posting's exact wording; skip any that are not supported): ${rev.missing.join(", ") || "none"}
Phrases that sound AI-written, rewrite them plainly: ${rev.ai_tells.join(", ") || "none"}
${placeholder ? `The draft contained "${placeholder}". Replace every placeholder with real details.` : ""}
<previous_resume>
${resume_md}
</previous_resume>
<previous_cover_letter>
${cover_letter}
</previous_cover_letter>
`;
    out = await ask("smart", system, tailorPrompt(profile, job, feedback), 6000);
    resume_md = between(out, "resume") || resume_md;
    cover_letter = between(out, "cover_letter") || cover_letter;
    resume_md = cleanDashes(resume_md);
    cover_letter = cleanDashes(cover_letter);
    rev = await review(profile, job, resume_md, cover_letter);
  }
  return { resume_md: cleanDashes(resume_md), cover_letter: cleanDashes(cover_letter), ats_score: rev.ats_score, review: rev };
}

const ANSWERS_SCHEMA = {
  name: "submit_answers",
  description: "Submit drafted answers to the application questions.",
  input_schema: {
    type: "object",
    properties: {
      answers: {
        type: "array",
        items: {
          type: "object",
          properties: { question: { type: "string" }, answer: { type: "string" } },
          required: ["question", "answer"],
        },
      },
    },
    required: ["answers"],
  },
};

export async function answerQuestions(
  profile: Profile,
  job: JobInput,
  questions: string[],
): Promise<{ question: string; answer: string }[]> {
  const r = await askJson<{ answers: { question: string; answer: string }[] }>(
    "smart",
    `You help a candidate answer job application questions in first person. ${HONESTY} Keep answers concise (40-150 words) unless the question asks for more. If the resume doesn't contain the needed fact, answer with "[NEEDS YOUR INPUT: ...]". Use the submit_answers tool.`,
    `${candidate(profile)}\n${jobText(job)}\n\nQuestions:\n${questions.map((q, i) => `${i + 1}. ${q}`).join("\n")}`,
    3000,
    ANSWERS_SCHEMA,
  );
  return r.answers ?? [];
}
