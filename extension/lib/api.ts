export interface Settings {
  serverUrl: string;
  apiKey: string;
}

export async function getSettings(): Promise<Settings> {
  const s = await chrome.storage.local.get(["serverUrl", "apiKey"]);
  return { serverUrl: (s.serverUrl as string) ?? "", apiKey: (s.apiKey as string) ?? "" };
}

export async function saveSettings(s: Settings): Promise<void> {
  await chrome.storage.local.set({ serverUrl: s.serverUrl.trim().replace(/\/+$/, ""), apiKey: s.apiKey.trim() });
}

async function request(path: string, init: RequestInit = {}): Promise<Response> {
  const { serverUrl, apiKey } = await getSettings();
  if (!serverUrl || !apiKey) throw new Error("Set your server URL and API key in the extension options.");
  const res = await fetch(serverUrl + path, {
    ...init,
    headers: {
      "x-api-key": apiKey,
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`;
    try {
      const j = await res.json();
      msg = typeof j.error === "string" ? j.error : JSON.stringify(j.error ?? j);
    } catch {}
    throw new Error(msg);
  }
  return res;
}

export async function api<T = any>(path: string, method = "GET", body?: unknown): Promise<T> {
  const res = await request(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
  return (await res.json()) as T;
}

export async function apiBlob(path: string): Promise<Blob> {
  return (await request(path)).blob();
}

export async function blobToBase64(b: Blob): Promise<string> {
  const bytes = new Uint8Array(await b.arrayBuffer());
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
