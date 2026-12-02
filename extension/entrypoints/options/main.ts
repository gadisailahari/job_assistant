import { api, getSettings, saveSettings } from "../../lib/api";

const $ = <T extends HTMLElement = HTMLInputElement>(id: string) => document.getElementById(id) as unknown as T;

const TEMPLATE = {
  name: "Your Name",
  email: "you@example.com",
  phone: "+1 555 555 5555",
  location: "Austin, TX",
  linkedin: "https://linkedin.com/in/you",
  github: "",
  website: "",
  workAuthorization: "US citizen",
  needsSponsorship: false,
  targetTitles: ["data analyst", "business analyst"],
  locations: ["Austin", "Texas"],
  remoteOk: true,
  minSalary: 90000,
  dealbreakers: ["unpaid", "commission only"],
  tone: "warm, direct, professional",
  screening: {
    authorizedToWork: "Yes",
    willingToRelocate: "Yes",
    howDidYouHear: "LinkedIn",
    country: "United States",
    custom: { "previously worked": "No", "18 years": "Yes" },
  },
  eeo: {
    gender: "Decline to self-identify",
    transgender: "Decline to self-identify",
    sexualOrientation: "Decline to self-identify",
    race: "Decline to self-identify",
    hispanic: "Decline to self-identify",
    veteran: "I don't wish to answer",
    disability: "I don't wish to answer",
    consent: false,
  },
};

function status(id: string, text: string, ok = true) {
  const el = $<HTMLElement>(id);
  el.textContent = text;
  el.className = ok ? "ok" : "error";
}

async function loadProfile() {
  const p = await api<{ data: Record<string, unknown>; resume_md: string }>("/profile");
  $<HTMLTextAreaElement>("profileJson").value = JSON.stringify(
    Object.keys(p.data).length ? p.data : TEMPLATE,
    null,
    2,
  );
  $<HTMLTextAreaElement>("resume").value = p.resume_md;
}

async function loadCompanies() {
  const rows = await api<{ id: number; name: string; ats: string; board_token: string }[]>("/companies");
  $<HTMLUListElement>("companies").replaceChildren(
    ...rows.map((c) => {
      const li = document.createElement("li");
      li.textContent = `${c.name} (${c.ats}: ${c.board_token}) `;
      const del = document.createElement("a");
      del.href = "#";
      del.textContent = "remove";
      del.onclick = async (e) => {
        e.preventDefault();
        await api(`/companies/${c.id}`, "DELETE");
        loadCompanies();
      };
      li.append(del);
      return li;
    }),
  );
}

async function init() {
  const s = await getSettings();
  const { autoFill } = await chrome.storage.local.get("autoFill");
  const box = $<HTMLInputElement>("autoFill");
  box.checked = autoFill !== false;
  box.addEventListener("change", () => chrome.storage.local.set({ autoFill: box.checked }));
  const { autoTailor } = await chrome.storage.local.get("autoTailor");
  const tbox = $<HTMLInputElement>("autoTailor");
  tbox.checked = autoTailor !== false;
  tbox.addEventListener("change", () => chrome.storage.local.set({ autoTailor: tbox.checked }));
  $("serverUrl").value = s.serverUrl;
  $("apiKey").value = s.apiKey;
  if (s.serverUrl && s.apiKey) {
    try {
      await loadProfile();
      await loadCompanies();
      status("connStatus", "Connected ✓");
    } catch (e) {
      status("connStatus", (e as Error).message, false);
    }
  } else {
    $<HTMLTextAreaElement>("profileJson").value = JSON.stringify(TEMPLATE, null, 2);
  }
}

$("saveConn").addEventListener("click", async () => {
  await saveSettings({ serverUrl: $("serverUrl").value, apiKey: $("apiKey").value });
  try {
    await loadProfile();
    await loadCompanies();
    status("connStatus", "Connected ✓");
  } catch (e) {
    status("connStatus", (e as Error).message, false);
  }
});

$("saveProfile").addEventListener("click", async () => {
  try {
    const data = JSON.parse($<HTMLTextAreaElement>("profileJson").value);
    await api("/profile", "PUT", { data, resume_md: $<HTMLTextAreaElement>("resume").value });
    status("profileStatus", "Saved ✓");
  } catch (e) {
    status("profileStatus", (e as Error).message, false);
  }
});

$("addCompany").addEventListener("click", async () => {
  try {
    await api("/companies", "POST", {
      name: $("cName").value || $("cToken").value,
      ats: $<HTMLSelectElement>("cAts").value,
      board_token: $("cToken").value.trim(),
    });
    $("cName").value = "";
    $("cToken").value = "";
    await loadCompanies();
  } catch (e) {
    alert((e as Error).message);
  }
});

init();
