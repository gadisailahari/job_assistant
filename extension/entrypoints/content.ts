// Runs on every page (and inside iframes, where many application forms live).
// When it sees a job application form, it shows a "🌙 Autofill with Luna" button and,
// if auto mode is on, fills the form by itself. It never submits anything.
import { autofill, type FillData } from "../lib/page";

const SIGNALS =
  /first name|last name|full name|legal name|e-?mail|phone|mobile|resume|\bcv\b|cover letter|linkedin|github|portfolio|work authori|sponsor|veteran|disabilit|gender|how did you hear|salary expectation|notice period|years of experience/i;

export default defineContentScript({
  matches: ["http://*/*", "https://*/*"],
  allFrames: true,
  runAt: "document_idle",
  async main() {
    const s = await chrome.storage.local.get(["serverUrl", "apiKey", "autoFill"]);
    const serverUrl = String(s.serverUrl ?? "");
    if (!serverUrl || !s.apiKey) return; // not connected yet
    if (location.href.startsWith(serverUrl)) return; // Luna's own dashboard
    const auto = s.autoFill !== false; // on by default

    let ui: ReturnType<typeof makeButton> | null = null;
    let lastSignature = "";
    let filling = false;
    let dismissed = false;

    async function fill(manual: boolean) {
      if (filling) return;
      filling = true;
      ui?.set("Filling…", "busy");
      try {
        const res = await chrome.runtime.sendMessage({
          type: "luna:fill-data",
          url: location.href,
          fresh: manual,
        });
        if (!res?.ok) throw new Error(res?.error || "Couldn't reach Luna");
        const r = await autofill(res.data as FillData);
        const parts = [`${r.filled + r.choices} fields`];
        if (r.files) parts.push(res.resumeKind === "tailored" ? "tailored resume" : "resume");
        ui?.set(`✓ Filled ${parts.join(" + ")}. Review, then submit`, "done");
        lastSignature = signature();
      } catch (e) {
        ui?.set((e as Error).message.slice(0, 80), "error");
      } finally {
        filling = false;
      }
    }

    function check() {
      if (dismissed || filling) return;
      const info = detectForm();
      if (!info.isForm) return;
      if (!ui) ui = makeButton(() => fill(true), () => {
        dismissed = true;
        ui?.remove();
        ui = null;
      });
      const sig = signature();
      // Auto mode: fill each new form / form step once, when it has empty fields.
      if (auto && sig !== lastSignature && info.emptyFields > 0) {
        lastSignature = sig;
        setTimeout(() => fill(false), 600); // let the page finish rendering
      }
    }

    // Single-page apps and multi-step forms change without reloading: watch the DOM.
    let timer: number | undefined;
    const schedule = () => {
      clearTimeout(timer);
      timer = window.setTimeout(check, 900);
    };
    // Steps appear either as new elements or by un-hiding existing ones (style/class changes).
    new MutationObserver(schedule).observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style", "class", "hidden", "aria-hidden"],
    });
    // "Next" / "Continue" clicks usually reveal the next step.
    document.addEventListener("click", () => window.setTimeout(check, 1200), true);
    check();
  },
});

// ---------- form detection ----------

function visible(el: Element): boolean {
  const r = (el as HTMLElement).getBoundingClientRect?.();
  return !!r && r.width > 0 && r.height > 0;
}

function labelText(el: Element): string {
  const id = (el as HTMLElement).id;
  const byFor = id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : null;
  const near =
    byFor?.textContent ||
    el.closest("label")?.textContent ||
    el.getAttribute("aria-label") ||
    el.closest('fieldset, .field, .form-group, [class*="field"], [class*="question"]')?.querySelector("label, legend")?.textContent ||
    "";
  return `${near} ${el.getAttribute("name") ?? ""} ${el.getAttribute("placeholder") ?? ""} ${el.getAttribute("autocomplete") ?? ""}`;
}

function fields(): Element[] {
  return Array.from(
    document.querySelectorAll(
      'input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=search]), textarea, select, [role="combobox"]',
    ),
  ).filter((el) => visible(el) || (el as HTMLInputElement).type === "file");
}

function detectForm(): { isForm: boolean; emptyFields: number } {
  const list = fields();
  // Login and sign-up screens: leave them alone.
  if (document.querySelector('input[type="password"]') && list.length < 6) return { isForm: false, emptyFields: 0 };
  if (list.length < 3) return { isForm: false, emptyFields: 0 };
  const hits = new Set<string>();
  for (const el of list) {
    const m = labelText(el).match(SIGNALS);
    if (m) hits.add(m[0].toLowerCase());
  }
  const hasResumeUpload = list.some((el) => (el as HTMLInputElement).type === "file" && /resume|cv|attach|upload/i.test(labelText(el)));
  const isForm = hits.size >= 2 || (hasResumeUpload && hits.size >= 1);
  const emptyFields = list.filter((el) => {
    const v = (el as HTMLInputElement).value;
    return (el as HTMLInputElement).type !== "file" && (v === "" || v === undefined);
  }).length;
  return { isForm, emptyFields };
}

/** Identifies the current form step, so auto mode fills each step once. */
function signature(): string {
  return fields()
    .slice(0, 40)
    .map((el) => `${el.tagName}:${el.getAttribute("name") ?? el.id ?? ""}`)
    .join("|");
}

// ---------- floating button (in a shadow root so the page's CSS can't touch it) ----------

function makeButton(onFill: () => void, onClose: () => void) {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;right:18px;bottom:18px;z-index:2147483647;";
  const root = host.attachShadow({ mode: "closed" });
  root.innerHTML = `
    <style>
      .wrap{display:flex;align-items:center;gap:6px;font:600 14px/1.3 system-ui,-apple-system,Segoe UI,sans-serif}
      button.main{border:0;border-radius:999px;padding:11px 16px;background:#6d28d9;color:#fff;cursor:pointer;
        box-shadow:0 6px 20px rgba(76,29,149,.35);max-width:340px;text-align:left;font:inherit}
      button.main.busy{opacity:.8;cursor:progress}
      button.main.done{background:#047857}
      button.main.error{background:#b91c1c}
      button.x{border:0;border-radius:999px;width:28px;height:28px;background:#fff;color:#555;cursor:pointer;
        box-shadow:0 2px 8px rgba(0,0,0,.2);font:700 14px system-ui}
    </style>
    <div class="wrap"><button class="main" title="Fill this application with your Luna profile">🌙 Autofill with Luna</button>
    <button class="x" title="Hide on this page">×</button></div>`;
  const main = root.querySelector("button.main") as HTMLButtonElement;
  const x = root.querySelector("button.x") as HTMLButtonElement;
  main.addEventListener("click", onFill);
  x.addEventListener("click", onClose);
  document.documentElement.appendChild(host);
  return {
    set(text: string, state: "busy" | "done" | "error") {
      main.textContent = state === "busy" ? `🌙 ${text}` : text;
      main.className = `main ${state}`;
      if (state !== "busy") {
        setTimeout(() => {
          main.textContent = "🌙 Autofill with Luna";
          main.className = "main";
        }, state === "error" ? 6000 : 8000);
      }
    },
    remove: () => host.remove(),
  };
}
