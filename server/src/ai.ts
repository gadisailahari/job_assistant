import Anthropic from "@anthropic-ai/sdk";
import type { FitResult, JobInput, Profile } from "./types.js";

const client = new Anthropic(); // reads ANTHROPIC_API_KEY
const FAST = process.env.MODEL_FAST ?? "claude-haiku-5-5";
const SMART = process.env.MODEL_SMART ?? "claude-sonnet-5-5";

const HONESTY =
  "Never invent experience, employers, titles, dates, degrees, certifications, skills or metrics. " +
  "Only rephrase, reorder and emphasize what is in the candidate's resume. If a requirement is not met, do not fake it.";

async function ask(model: string, system: string, user: string, maxTokens: number): Promise<string> {
  const res = await client.messages.create({
    model,
    max_tokens: maxTokens,
    system,
    messages: [{ role: "user", content: user }],
  });
  return res.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");
}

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

export async function scoreFit(profile: Profile, job: JobInput): Promise<FitResult> {
  const out = await ask(
    FAST,
    "You are a strict technical recruiter. Score how well the candidate fits the job. Respond ONLY with JSON.",
    `${candidate(profile)}\n${jobText(job)}

Return JSON exactly like:
{"score": 1-10, "summary": "one sentence", "matches": ["..."], "gaps": ["..."], "dealbreaker": true|false}
dealbreaker = true if the job conflicts with the candidate's dealbreakers, location/remote needs, sponsorship needs, or is far below minSalary.`,
    800,
  );
  const m = out.match(/\{[\s\S]*\}/);
  if (!m) throw new Error("Model did not return JSON for fit score");
  const r = JSON.parse(m[0]) as FitResult;
  r.score = Math.max(1, Math.min(10, Math.round(Number(r.score) || 1)));
  return r;
}

export async function tailor(
  profile: Profile,
  job: JobInput,
): Promise<{ resume_md: string; cover_letter: string }> {
  const out = await ask(
    SMART,
    `You are an expert resume writer. ${HONESTY}`,
    `${candidate(profile)}\n${jobText(job)}

Task 1: Rewrite the resume for this job.
- Lead with the most relevant experience; reorder and rewrite bullets to mirror the job's keywords where they truthfully apply.
- Quantify impact using only numbers present in the original.
- ATS-friendly markdown only: "# Name", a contact line, "## Section" headings, "- " bullets. No tables, columns or images.
- One page for under 10 years of experience, otherwise max two.

Task 2: Write a cover letter (250-350 words): a specific opening about this company, 2-3 short proof points mapped to their top requirements, a confident close. Tone: ${profile.data.tone ?? "warm, direct, professional"}. No cliches like "I am writing to express my interest". Plain text paragraphs, signed with the candidate's name.

Return:
<resume>...markdown...</resume>
<cover_letter>...text...</cover_letter>`,
    4000,
  );
  const resume_md = between(out, "resume");
  const cover_letter = between(out, "cover_letter");
  if (!resume_md) throw new Error("Model did not return a resume");
  return { resume_md, cover_letter };
}

export async function answerQuestions(
  profile: Profile,
  job: JobInput,
  questions: string[],
): Promise<{ question: string; answer: string }[]> {
  const out = await ask(
    SMART,
    `You help a candidate answer job application questions in first person. ${HONESTY} Keep answers concise (40-150 words) unless the question asks for more. If the resume doesn't contain the needed fact, answer with "[NEEDS YOUR INPUT: ...]".`,
    `${candidate(profile)}\n${jobText(job)}

Questions:
${questions.map((q, i) => `${i + 1}. ${q}`).join("\n")}

Respond ONLY with JSON: {"answers":[{"question":"...","answer":"..."}]}`,
    3000,
  );
  const m = out.match(/\{[\s\S]*\}/);
  if (!m) throw new Error("Model did not return JSON answers");
  return (JSON.parse(m[0]) as { answers: { question: string; answer: string }[] }).answers;
}
