import { api, apiBlob, blobToBase64 } from "../../lib/api";
import { autofill, extractJob, type FillData, type PageJob } from "../../lib/page";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const input = (id: string) => $<HTMLInputElement>(id);

let page: PageJob | null = null;
let jobId: number | null = null;
let app: { id: number; cover_letter: string } | null = null;
let answers: { question: string; answer: string }[] = [];

function showError(e: unknown) {
  const box = $("error");
  box.textContent = e instanceof Error ? e.message : String(e);
  box.hidden = false;
}

/** Run an async action with the button disabled and errors shown. */
function action(id: string, busyText: string, fn: () => Promise<void>) {
  const btn = $<HTMLButtonElement>(id);
  btn.addEventListener("click", async (ev) => {
    ev.preventDefault();
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = busyText;
    $("error").hidden = true;
    try {
      await fn();
    } catch (e) {
      showError(e);
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  });
}

async function activeTabId(): Promise<number> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) throw new Error("No active tab");
  return tab.id;
}

async function scan() {
  const tabId = await activeTabId();
  const results = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: extractJob });
  const frames = results.map((r) => r.result as PageJob).filter(Boolean);
  if (!frames.length) throw new Error("Can't read this page (try a normal job page, not a chrome:// page).");
  const top = frames.find((f) => f.isTop) ?? frames[0];
  const richest = frames.reduce((a, b) => (b.description.length > a.description.length ? b : a));
  const p: PageJob = {
    ...top,
    description: richest.description,
    ats: top.ats ?? frames.find((f) => f.ats)?.ats ?? null,
    questions: [...new Set(frames.flatMap((f) => f.questions))],
  };
  page = p;
  input("title").value = p.title;
  input("company").value = p.company;
  input("location").value = p.location;

  const watch = $<HTMLButtonElement>("watch");
  watch.hidden = !p.ats;
  if (p.ats) watch.textContent = `Watch ${p.company || p.ats.token} for new jobs daily`;
  // State (analyzed job, tailored application) is kept across navigation, so you can
  // go from the job description to its application form. "Analyze fit" starts fresh.
}

function list(id: string, items: string[]) {
  $(id).replaceChildren(
    ...items.map((t) => {
      const li = document.createElement("li");
      li.textContent = t;
      return li;
    }),
  );
}

async function openPdf(kind: "resume" | "cover-letter") {
  if (!app) return;
  const blob = await apiBlob(`/applications/${app.id}/${kind}.pdf`);
  await chrome.tabs.create({ url: URL.createObjectURL(blob) });
}

// --- Actions ---------------------------------------------------------------------
$("openOptions").addEventListener("click", (e) => {
  e.preventDefault();
  chrome.runtime.openOptionsPage();
});

action("rescan", "Scanning…", scan);

action("analyze", "Analyzing…", async () => {
  if (!page) await scan();
  app = null;
  answers = [];
  $("app").hidden = true;
  $("answerList").replaceChildren();
  const r = await api<{ id: number; fit: { score: number; summary: string; matches: string[]; gaps: string[]; dealbreaker: boolean } }>(
    "/analyze",
    "POST",
    {
      url: page!.url,
      title: input("title").value,
      company: input("company").value,
      location: input("location").value,
      description: page!.description,
    },
  );
  jobId = r.id;
  $("score").textContent = String(r.fit.score);
  $("summary").textContent = (r.fit.dealbreaker ? "⚠️ Dealbreaker: " : "") + r.fit.summary;
  list("matches", r.fit.matches);
  list("gaps", r.fit.gaps);
  $("fit").hidden = false;
});

action("tailor", "Writing (about 30s)…", async () => {
  if (!jobId) throw new Error("Analyze the job first.");
  app = await api(`/jobs/${jobId}/apply`, "POST");
  input("coverText").value = app!.cover_letter;
  $("app").hidden = false;
});

action("openResume", "Opening…", () => openPdf("resume"));
action("openCover", "Opening…", () => openPdf("cover-letter"));

action("saveCover", "Saving…", async () => {
  if (!app) return;
  app.cover_letter = input("coverText").value;
  await api(`/applications/${app.id}`, "PATCH", { cover_letter: app.cover_letter });
});

action("answers", "Drafting…", async () => {
  if (!app) return;
  await scan().catch(() => {}); // pick up questions that appeared after page load
  if (!page?.questions.length) throw new Error("No free-text questions found on this page.");
  const r = await api<{ answers: typeof answers }>(`/applications/${app.id}/answers`, "POST", {
    questions: page.questions,
  });
  answers = r.answers;
  $("answerList").replaceChildren(
    ...answers.map((a) => {
      const li = document.createElement("li");
      const q = document.createElement("strong");
      q.textContent = a.question;
      li.append(q, document.createElement("br"), a.answer);
      return li;
    }),
  );
});

/** Turn the profile into dropdown / radio rules: [regex on the question label, answer]. */
function choiceRules(d: Record<string, any>): FillData["choices"] {
  const eeo = d.eeo ?? {};
  const sc = d.screening ?? {};
  const rules: [string, unknown][] = [
    // Your own rules first: "screening": { "custom": { "keyword in question": "answer" } }
    ...Object.entries(sc.custom ?? {}).map(([k, v]) => [k.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(), v] as [string, unknown]),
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

async function fillForm(buttonId: string) {
  const profile = await api<{ data: Record<string, any> }>("/profile");
  const d = profile.data;
  const [first, ...rest] = String(d.name ?? "").split(" ");
  const who = String(d.name ?? "Resume").replace(/[^\w]+/g, "_");
  const fill: FillData = {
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
  // Tailored PDFs only exist after "Tailor"; without them, autofill still does fields and dropdowns.
  if (app) {
    fill.resume = { b64: await blobToBase64(await apiBlob(`/applications/${app.id}/resume.pdf`)), name: `${who}_Resume.pdf` };
    fill.cover = {
      b64: await blobToBase64(await apiBlob(`/applications/${app.id}/cover-letter.pdf`)),
      name: `${who}_Cover_Letter.pdf`,
      text: input("coverText").value,
    };
  }
  const tabId = await activeTabId();
  const results = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: autofill,
    args: [fill],
  });
  const total = results.reduce(
    (acc, r) => {
      const v = r.result as { filled: number; files: number; choices: number } | undefined;
      return {
        filled: acc.filled + (v?.filled ?? 0),
        files: acc.files + (v?.files ?? 0),
        choices: acc.choices + (v?.choices ?? 0),
      };
    },
    { filled: 0, files: 0, choices: 0 },
  );
  $(buttonId).textContent = `Filled ${total.filled} fields, ${total.choices} choices, ${total.files} files`;
  await new Promise((r) => setTimeout(r, 3000));
}
action("fill", "Filling…", () => fillForm("fill"));
action("quickFill", "Filling…", () => fillForm("quickFill"));

action("applied", "Saving…", async () => {
  if (!app) return;
  await api(`/applications/${app.id}`, "PATCH", { status: "Applied" });
  $("applied").textContent = "✓ Applied — follow up in 7 days";
  await new Promise((r) => setTimeout(r, 2500));
});

action("watch", "Adding…", async () => {
  if (!page?.ats) return;
  await api("/companies", "POST", {
    name: input("company").value || page.ats.token,
    ats: page.ats.type,
    board_token: page.ats.token,
  });
  $("watch").textContent = "✓ Watching";
  await new Promise((r) => setTimeout(r, 2000));
});

action("loadMatches", "Loading…", async () => {
  const jobs = await api<{ id: number; title: string; company: string; location: string; url: string; fit_score: number; fit_summary: string }[]>(
    "/jobs?minScore=7&status=new",
  );
  $("matchList").replaceChildren(
    ...(jobs.length
      ? jobs.slice(0, 30).map((j) => {
          const li = document.createElement("li");
          const a = document.createElement("a");
          a.href = j.url;
          a.target = "_blank";
          a.textContent = `${j.fit_score}/10 · ${j.title} @ ${j.company}`;
          li.append(a, document.createElement("br"), `${j.location ?? ""} — ${j.fit_summary ?? ""}`);
          return li;
        })
      : [Object.assign(document.createElement("li"), { textContent: "No new strong matches yet." })]),
  );
});

// Rescan when the user switches tabs or a page finishes loading.
chrome.tabs.onActivated.addListener(() => scan().catch(() => {}));
chrome.tabs.onUpdated.addListener((_id, info, tab) => {
  if (info.status === "complete" && tab.active) scan().catch(() => {});
});
scan().catch(() => {});
