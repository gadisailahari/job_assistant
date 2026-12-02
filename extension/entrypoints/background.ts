import { api } from "../lib/api";
import { buildFillData, type BuiltFill } from "../lib/fill";

interface SeenJob {
  url: string;
  title: string;
  company: string;
  location: string;
  description: string;
}

// The last job description seen in each tab, plus the most recent one overall: "Apply" buttons
// often open the company's form in a new tab or on another site. Kept in session storage so it
// survives the service worker going to sleep.
async function rememberJob(tabId: number, job: SeenJob) {
  await chrome.storage.session.set({ [`job:${tabId}`]: job, "job:last": { ...job, at: Date.now() } });
}
async function jobFor(tabId: number): Promise<SeenJob | null> {
  const got = await chrome.storage.session.get([`job:${tabId}`, "job:last"]);
  const last = got["job:last"] as (SeenJob & { at: number }) | undefined;
  return (got[`job:${tabId}`] as SeenJob) ?? (last && Date.now() - last.at < 45 * 60_000 ? last : null);
}

const tailoring = new Map<string, Promise<unknown>>();

// Fill data per tab, reused for a couple of minutes so multi-step forms don't refetch PDFs each step.
const cache = new Map<number, { at: number; url: string; value: BuiltFill }>();
const CACHE_MS = 2 * 60_000;

export default defineBackground(() => {
  // Clicking the toolbar icon opens the side panel.
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error);

  chrome.runtime.onInstalled.addListener(({ reason }) => {
    if (reason === "install") chrome.runtime.openOptionsPage();
  });

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    const tabId = sender.tab?.id ?? -1;

    // A job posting was seen on a page: remember it for the application form.
    if (msg?.type === "luna:job-seen" && msg.job?.description) {
      rememberJob(tabId, msg.job).catch(() => {});
      return false;
    }

    // Tailor a resume + cover letter for the job being applied to, then return fill data with them.
    if (msg?.type === "luna:tailor") {
      (async () => {
        const job: SeenJob | null = msg.job?.description ? msg.job : await jobFor(tabId);
        if (!job) throw new Error("Open the job description first so Luna can read it, then come back to this form.");
        const key = `${job.company}|${job.title}`;
        if (!tailoring.has(key)) {
          tailoring.set(
            key,
            api("/apply-from-page", "POST", { ...job, url: job.url }).finally(() =>
              setTimeout(() => tailoring.delete(key), 60_000),
            ),
          );
        }
        const app = (await tailoring.get(key)) as { id: number; ats_score?: number; review?: { verdict?: string } };
        const built = await buildFillData({ appId: app.id });
        cache.delete(tabId);
        return { ok: true, ...built, ats: app.ats_score ?? null, verdict: app.review?.verdict ?? null };
      })()
        .then(sendResponse)
        .catch((e: Error) => sendResponse({ ok: false, error: e.message }));
      return true;
    }

    // The on-page "Autofill with Luna" button asks for everything it needs to fill a form.
    if (msg?.type !== "luna:fill-data") return false;
    const url = sender.tab?.url || msg.url || "";
    const hit = cache.get(tabId);
    if (hit && hit.url === url && Date.now() - hit.at < CACHE_MS && !msg.fresh) {
      sendResponse({ ok: true, ...hit.value });
      return false;
    }
    buildFillData({ pageUrl: url })
      .then((value) => {
        cache.set(tabId, { at: Date.now(), url, value });
        sendResponse({ ok: true, ...value });
      })
      .catch((e: Error) => sendResponse({ ok: false, error: e.message }));
    return true; // keep the channel open for the async reply
  });

  chrome.tabs.onRemoved.addListener((tabId) => {
    cache.delete(tabId);
    chrome.storage.session.remove(`job:${tabId}`).catch(() => {});
  });
});
