// These functions are injected into the job page with chrome.scripting.executeScript,
// so each must be fully self-contained (no imports, no outer variables).

export interface PageJob {
  isTop: boolean;
  url: string;
  title: string;
  company: string;
  location: string;
  description: string;
  questions: string[];
  ats: { type: "greenhouse" | "lever" | "ashby"; token: string } | null;
}

export function extractJob(): PageJob {
  const labelOf = (el: Element): string => {
    const id = (el as HTMLElement).id;
    const byFor = id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : null;
    if (byFor) return (byFor as HTMLElement).innerText;
    const wrap = el.closest("label");
    if (wrap) return wrap.innerText;
    const aria = el.getAttribute("aria-label");
    if (aria) return aria;
    const lb = el.getAttribute("aria-labelledby");
    if (lb) return lb.split(/\s+/).map((x) => document.getElementById(x)?.innerText ?? "").join(" ");
    const field = el.closest('fieldset, .field, .form-group, .application-question, [class*="field"], [class*="question"]');
    const l = field?.querySelector("label, legend, .application-label, .text");
    if (l) return (l as HTMLElement).innerText;
    return el.getAttribute("placeholder") ?? "";
  };

  const host = location.hostname;
  const parts = location.pathname.split("/").filter(Boolean);
  let ats: PageJob["ats"] = null;
  if (host.endsWith("greenhouse.io")) {
    const token = parts[0] === "embed" ? new URLSearchParams(location.search).get("for") : parts[0];
    if (token) ats = { type: "greenhouse", token };
  } else if (host === "jobs.lever.co" && parts[0]) ats = { type: "lever", token: parts[0] };
  else if (host === "jobs.ashbyhq.com" && parts[0]) ats = { type: "ashby", token: decodeURIComponent(parts[0]) };

  const meta = (n: string) =>
    (document.querySelector(`meta[property="${n}"], meta[name="${n}"]`) as HTMLMetaElement | null)?.content ?? "";
  const h1 = (document.querySelector("h1") as HTMLElement | null)?.innerText.trim() ?? "";
  const siteName = meta("og:site_name");
  const company =
    (siteName && !/linkedin|indeed|glassdoor|greenhouse|lever|ashby|workday/i.test(siteName) ? siteName : "") ||
    (ats?.token ?? "") ||
    host.replace(/^(www|jobs|careers)\./, "").split(".")[0];
  const main =
    (document.querySelector(
      ".jobs-description, #job-details, .job__description, .posting-page, #content, main, [role=main], article",
    ) as HTMLElement | null) ?? document.body;
  const description = (main.innerText || document.body.innerText).replace(/\n{3,}/g, "\n\n").slice(0, 20000);
  const locEl = document.querySelector(
    '.location, .posting-categories .location, .job__location, [class*="location"]',
  ) as HTMLElement | null;

  const questions = Array.from(document.querySelectorAll("textarea"))
    .filter((el) => el.offsetParent !== null)
    .map((el) => labelOf(el).replace(/\s*\*\s*$/, "").trim())
    .filter((q) => q.length > 8 && !/cover letter/i.test(q));

  return {
    isTop: window === window.top,
    url: location.href,
    title: h1 || meta("og:title") || document.title,
    company,
    location: locEl?.innerText.trim().slice(0, 120) ?? "",
    description,
    questions,
    ats,
  };
}

export interface FillData {
  fields: Record<string, string>;
  resume?: { b64: string; name: string };
  cover?: { b64: string; name: string; text: string };
  answers: { question: string; answer: string }[];
}

export function autofill(data: FillData): { filled: number; files: number } {
  const labelOf = (el: Element): string => {
    const id = (el as HTMLElement).id;
    const byFor = id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : null;
    if (byFor) return (byFor as HTMLElement).innerText;
    const wrap = el.closest("label");
    if (wrap) return wrap.innerText;
    const aria = el.getAttribute("aria-label");
    if (aria) return aria;
    const lb = el.getAttribute("aria-labelledby");
    if (lb) return lb.split(/\s+/).map((x) => document.getElementById(x)?.innerText ?? "").join(" ");
    const field = el.closest('fieldset, .field, .form-group, .application-question, [class*="field"], [class*="question"]');
    const l = field?.querySelector("label, legend, .application-label, .text");
    if (l) return (l as HTMLElement).innerText;
    return el.getAttribute("placeholder") ?? "";
  };
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const mark = (el: HTMLElement) => {
    el.style.outline = "2px solid #7c3aed";
    el.style.outlineOffset = "2px";
  };
  const setValue = (el: HTMLInputElement | HTMLTextAreaElement, v: string) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    el.dispatchEvent(new Event("blur", { bubbles: true }));
    mark(el);
  };
  const toFile = (b64: string, name: string) => {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new File([bytes], name, { type: "application/pdf" });
  };

  const f = data.fields;
  const rules: [RegExp, string | undefined][] = [
    [/first name|given name|^first$|firstname/, f.firstName],
    [/last name|family name|surname|^last$|lastname/, f.lastName],
    [/full name|^name$|your name|legal name/, f.name],
    [/e ?mail/, f.email],
    [/phone|mobile|telephone/, f.phone],
    [/linkedin/, f.linkedin],
    [/github/, f.github],
    [/website|portfolio|personal site/, f.website],
    [/^location|city|current location|where are you based/, f.location],
  ];

  let filled = 0;
  let files = 0;
  const visible = (el: HTMLElement) => el.offsetParent !== null || el.getClientRects().length > 0;

  for (const el of Array.from(document.querySelectorAll<HTMLInputElement>("input"))) {
    const type = (el.type || "text").toLowerCase();
    const label = norm(`${labelOf(el)} ${el.name} ${el.id} ${el.getAttribute("autocomplete") ?? ""}`);

    if (type === "file") {
      const isCover = /cover/.test(label);
      const src = isCover ? data.cover : data.resume;
      if (src && (isCover || /resume|cv|attach|upload/.test(label) || !files)) {
        const dt = new DataTransfer();
        dt.items.add(toFile(src.b64, src.name));
        el.files = dt.files;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        files++;
      }
      continue;
    }
    if (!["text", "email", "tel", "url", ""].includes(type) || el.value || el.disabled || !visible(el)) continue;
    const hit = rules.find(([re, v]) => v && re.test(label));
    if (hit) {
      setValue(el, hit[1]!);
      filled++;
    }
  }

  for (const el of Array.from(document.querySelectorAll<HTMLTextAreaElement>("textarea"))) {
    if (el.value || el.disabled || !visible(el)) continue;
    const label = norm(labelOf(el));
    if (/cover letter/.test(label) && data.cover?.text) {
      setValue(el, data.cover.text);
      filled++;
      continue;
    }
    const a = data.answers.find((x) => {
      const q = norm(x.question);
      return q && (label.includes(q) || q.includes(label)) && label.length > 5;
    });
    if (a) {
      setValue(el, a.answer);
      filled++;
    }
  }
  return { filled, files };
}
