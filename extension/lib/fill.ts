// Builds everything autofill needs from the server: contact fields, dropdown rules and PDFs.
// Used by the side panel and by the background worker (for the on-page Autofill button).
import { api, apiBlob, blobToBase64 } from "./api";
import type { FillData } from "./page";

/** Turn the profile into dropdown / radio rules: [regex on the question label, answer]. */
export function choiceRules(d: Record<string, any>): FillData["choices"] {
  const eeo = d.eeo ?? {};
  const sc = d.screening ?? {};
  const rules: [string, unknown][] = [
    // Your own rules first: "screening": { "custom": { "keyword in question": "answer" } }
    ...Object.entries(sc.custom ?? {}).map(
      ([k, v]) => [k.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(), v] as [string, unknown],
    ),
    ["consent.*(demographic|survey|collect|voluntary)", eeo.consent ? "Yes" : undefined],
    ["transgender|cisgender|^i identify as$", eeo.transgender],
    ["gender", eeo.gender],
    ["sexual orientation", eeo.sexualOrientation],
    ["veteran", eeo.veteran],
    ["disabilit", eeo.disability],
    ["hispanic|latin", eeo.hispanic],
    ["\\brace\\b|ethnicit", eeo.race],
    ["sponsor", d.needsSponsorship === undefined ? undefined : d.needsSponsorship ? "Yes" : "No"],
    ["authori[sz]ed to work|eligible to work|legally (able|permitted|authori[sz]ed)|right to work", sc.authorizedToWork],
    ["relocat", sc.willingToRelocate],
    ["how did you (hear|learn|find)|where did you (hear|find|learn)", sc.howDidYouHear],
    ["^(country|country of residence)$", sc.country],
    ["^(location|city|current location|location city)$", d.location],
  ];
  return rules
    .filter(([, a]) => typeof a === "string" && a.trim())
    .map(([pattern, answer]) => ({ pattern, answer: String(answer) }));
}

export interface FillOptions {
  /** A tailored application to use; if missing, `pageUrl` is looked up. */
  appId?: number;
  pageUrl?: string;
  coverText?: string;
  answers?: { question: string; answer: string }[];
}

export interface BuiltFill {
  data: FillData;
  /** "tailored" when a Luna application matched this job, otherwise "master". */
  resumeKind: "tailored" | "master" | "none";
  appTitle?: string;
}

export async function buildFillData(opts: FillOptions = {}): Promise<BuiltFill> {
  const profile = await api<{ data: Record<string, any> }>("/profile");
  const d = profile.data ?? {};
  const [first, ...rest] = String(d.name ?? "").split(" ");
  const who = String(d.name ?? "Resume").replace(/[^\w]+/g, "_");

  let appId = opts.appId;
  let coverText = opts.coverText;
  let answers = opts.answers ?? [];
  let appTitle: string | undefined;
  if (!appId && opts.pageUrl) {
    try {
      const r = await api<{ application: { id: number; title: string; company: string; cover_letter?: string; answers?: any } | null }>(
        `/applications/lookup?url=${encodeURIComponent(opts.pageUrl)}`,
      );
      if (r.application) {
        appId = r.application.id;
        appTitle = `${r.application.title} @ ${r.application.company}`;
        coverText ??= r.application.cover_letter ?? undefined;
        if (!answers.length && Array.isArray(r.application.answers)) answers = r.application.answers;
      }
    } catch {
      /* lookup is best-effort */
    }
  }

  const data: FillData = {
    fields: {
      name: d.name ?? "",
      firstName: d.firstName ?? first ?? "",
      lastName: d.lastName ?? rest.join(" "),
      email: d.email ?? "",
      phone: d.phone ?? "",
      linkedin: d.linkedin ?? "",
      github: d.github ?? "",
      website: d.website ?? "",
      location: d.location ?? "",
    },
    answers,
    choices: choiceRules(d),
  };

  let resumeKind: BuiltFill["resumeKind"] = "none";
  if (appId) {
    data.resume = { b64: await blobToBase64(await apiBlob(`/applications/${appId}/resume.pdf`)), name: `${who}_Resume.pdf` };
    data.cover = {
      b64: await blobToBase64(await apiBlob(`/applications/${appId}/cover-letter.pdf`)),
      name: `${who}_Cover_Letter.pdf`,
      text: coverText ?? "",
    };
    resumeKind = "tailored";
  } else {
    try {
      data.resume = { b64: await blobToBase64(await apiBlob("/profile/resume.pdf")), name: `${who}_Resume.pdf` };
      resumeKind = "master";
    } catch {
      /* no resume saved yet */
    }
  }
  return { data, resumeKind, appTitle };
}
