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
  /** Dropdown / radio / checkbox answers: `pattern` is a regex (source) tested against the question label. */
  choices: { pattern: string; answer: string }[];
}

export async function autofill(data: FillData): Promise<{ filled: number; files: number; choices: number }> {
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
    if (el.getAttribute("role") === "combobox" || el.closest('[class*="select__"]')) continue; // dropdowns: below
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
  // ---- Dropdowns, radio buttons and checkboxes -------------------------------------
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const DECLINE = /decline|prefer not|i don t wish|don t wish|do not wish|not to answer|not to disclose|choose not|rather not|not specified/;
  const pickOption = (options: string[], answer: string): number => {
    const a = norm(answer);
    const opts = options.map(norm);
    let i = opts.findIndex((o) => o === a);
    if (i < 0 && DECLINE.test(a)) i = opts.findIndex((o) => DECLINE.test(o));
    if (i < 0 && (a === "yes" || a === "no")) i = opts.findIndex((o) => o.startsWith(a + " ") || o === a);
    if (i < 0) i = opts.findIndex((o) => o && (o.startsWith(a) || o.includes(a)));
    if (i < 0) i = opts.findIndex((o) => o.length > 2 && a.includes(o));
    return i;
  };
  const answerFor = (label: string): string | undefined => {
    const l = norm(label);
    if (!l) return undefined;
    return data.choices.find((c) => new RegExp(c.pattern, "i").test(l))?.answer;
  };
  let choices = 0;

  // Native <select>
  for (const sel of Array.from(document.querySelectorAll<HTMLSelectElement>("select"))) {
    if (sel.disabled || (sel.value && sel.selectedIndex > 0)) continue;
    const ans = answerFor(`${labelOf(sel)} ${sel.name}`);
    if (!ans) continue;
    const opts = Array.from(sel.options);
    const i = pickOption(opts.map((o) => o.text), ans);
    if (i < 0) continue;
    sel.value = opts[i].value;
    sel.dispatchEvent(new Event("input", { bubbles: true }));
    sel.dispatchEvent(new Event("change", { bubbles: true }));
    mark(sel);
    choices++;
  }

  // Custom comboboxes (Greenhouse / React-Select style)
  for (const box of Array.from(document.querySelectorAll<HTMLInputElement>('input[role="combobox"]'))) {
    if (box.disabled || !visible(box)) continue;
    const control = (box.closest('[class*="control"]') ?? box.parentElement) as HTMLElement | null;
    const shown = control?.querySelector('[class*="single-value"], [class*="multi-value"]');
    if (shown) continue; // already answered
    const ans = answerFor(labelOf(box));
    if (!ans) continue;
    box.focus();
    for (const t of ["mousedown", "mouseup", "click"]) {
      (control ?? box).dispatchEvent(new MouseEvent(t, { bubbles: true }));
    }
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", keyCode: 40, bubbles: true }));
    await sleep(250);
    const listId = box.getAttribute("aria-controls") || box.getAttribute("aria-owns");
    const findOptions = () =>
      Array.from(
        (listId ? document.getElementById(listId) : null)?.querySelectorAll<HTMLElement>('[role="option"]') ??
          document.querySelectorAll<HTMLElement>('[role="option"], [class*="option"]'),
      ).filter((o) => visible(o));
    let options = findOptions();
    let i = pickOption(options.map((o) => o.innerText), ans);
    if (i < 0) {
      // Searchable dropdown (e.g. location): type the answer and take the best suggestion.
      setValue(box, ans);
      await sleep(1200);
      options = findOptions();
      i = pickOption(options.map((o) => o.innerText), ans);
      if (i < 0 && options.length && norm(options[0].innerText).includes(norm(ans).split(" ")[0])) i = 0;
    }
    if (i >= 0) {
      const opt = options[i];
      for (const t of ["mousedown", "mouseup", "click"]) opt.dispatchEvent(new MouseEvent(t, { bubbles: true }));
      if (control) mark(control);
      choices++;
    } else {
      box.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true }));
    }
    box.blur();
    await sleep(150);
  }

  // Radio button / checkbox groups (fieldset + legend, or role=radiogroup)
  const groups = new Set<Element>();
  document.querySelectorAll('input[type="radio"], input[type="checkbox"]').forEach((el) => {
    const g = el.closest('fieldset, [role="radiogroup"], [role="group"]');
    if (g) groups.add(g);
  });
  for (const g of groups) {
    const inputs = Array.from(g.querySelectorAll<HTMLInputElement>('input[type="radio"], input[type="checkbox"]'));
    if (inputs.some((x) => x.checked)) continue;
    const legend = (g.querySelector("legend, [class*='label'], [class*='question']") as HTMLElement | null)?.innerText ?? g.getAttribute("aria-label") ?? "";
    const ans = answerFor(legend);
    if (!ans) continue;
    const texts = inputs.map((x) => labelOf(x) || x.value);
    const i = pickOption(texts, ans);
    if (i < 0) continue;
    inputs[i].click();
    mark(inputs[i].parentElement ?? inputs[i]);
    choices++;
  }

  // Single consent-style checkboxes whose own label matches a rule with answer "yes"
  for (const cb of Array.from(document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))) {
    if (cb.checked || cb.closest("fieldset, [role='group']")) continue;
    const ans = answerFor(labelOf(cb));
    if (ans && norm(ans) === "yes") {
      cb.click();
      mark(cb.parentElement ?? cb);
      choices++;
    }
  }

  return { filled, files, choices };
}
