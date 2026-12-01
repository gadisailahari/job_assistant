import { buildFillData, type BuiltFill } from "../lib/fill";

// Fill data per tab, reused for a couple of minutes so multi-step forms don't refetch PDFs each step.
const cache = new Map<number, { at: number; url: string; value: BuiltFill }>();
const CACHE_MS = 2 * 60_000;

export default defineBackground(() => {
  // Clicking the toolbar icon opens the side panel.
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error);

  chrome.runtime.onInstalled.addListener(({ reason }) => {
    if (reason === "install") chrome.runtime.openOptionsPage();
  });

  // The on-page "Autofill with Luna" button asks for everything it needs to fill a form.
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg?.type !== "luna:fill-data") return false;
    const tabId = sender.tab?.id ?? -1;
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

  chrome.tabs.onRemoved.addListener((tabId) => cache.delete(tabId));
});
