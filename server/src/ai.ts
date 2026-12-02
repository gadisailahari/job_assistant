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

function tailorPrompt(profile: Profile, job: JobInput, feedback = ""): string {
  const name = profile.data.name ?? "the candidate";
  return `${candidate(profile)}\n${jobText(job)}

Task 1: Rewrite the resume for this job.
- Lead with the most relevant experience; reorder and rewrite bullets to mirror the job's keywords where they truthfully apply.
- Quantify impact using only numbers present in the original.
- ATS-friendly markdown only: "# Name", a contact line, "## Section" headings, "- " bullets. No tables, columns or images.
- One page for under 10 years of experience, otherwise max two.

Task 2: Write a COMPLETE, READY-TO-SEND cover letter (330-420 words) that the candidate can submit without editing.
- Start with "Dear <Company> Hiring Team," (or the hiring manager's name if the posting gives it). Do not include an address block or date; those are added separately.
- Opening paragraph: what specifically draws ${name} to THIS role and company, using details from the job description.
- Body: 2-3 paragraphs of evidence. Name the candidate's real projects, employers and results from the resume (project names, tools, numbers such as counts, metrics and scale) and tie each to a specific requirement of this job. Write in full prose, not bullet points.
- If the job asks for something the resume doesn't show, lead with the closest real experience instead; never mention the gap and never invent it.
- Closing paragraph: location/availability if relevant (from the preferences), links to GitHub/portfolio if present, and a confident call to action.
- End with "Warm regards," on its own line and then "${name}" on the next line.
- Tone: ${profile.data.tone ?? "warm, direct, professional"}. No cliches like "I am writing to express my interest".
- ABSOLUTELY NO placeholders, brackets, template slots, TODOs or instructions to the candidate. Every sentence must be final text.
${feedback}
Return:
<resume>...markdown...</resume>
<cover_letter>...plain text, paragraphs separated by blank lines...</cover_letter>`;
}

export async function tailor(
  profile: Profile,
  job: JobInput,
): Promise<{ resume_md: string; cover_letter: string }> {
  const system = `You are an expert resume and cover letter writer. ${HONESTY}`;
  let out = await ask("smart", system, tailorPrompt(profile, job), 6000);
  let resume_md = between(out, "resume");
  let cover_letter = between(out, "cover_letter");
  // One retry if anything came back unfinished (placeholders) or missing.
  if (!resume_md || !cover_letter || PLACEHOLDER.test(cover_letter) || PLACEHOLDER.test(resume_md)) {
    const bad = (cover_letter.match(PLACEHOLDER) ?? resume_md.match(PLACEHOLDER) ?? ["missing section"])[0];
    out = await ask(
      "smart",
      system,
      tailorPrompt(
        profile,
        job,
        `\nIMPORTANT: a previous draft contained "${bad}". That is not acceptable. Replace every placeholder with real details from the resume and return both complete documents.\n`,
      ),
      6000,
    );
    resume_md = between(out, "resume") || resume_md;
    cover_letter = between(out, "cover_letter") || cover_letter;
  }
  if (!resume_md) throw new Error("Model did not return a resume");
  return { resume_md, cover_letter };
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
