// One small wrapper over several AI providers, so you can switch with env vars.
//
//   AI_PROVIDER=groq                # default for everything: anthropic | groq | gemini | openrouter
//   AI_PROVIDER_FAST=groq           # optional: provider for job scoring (high volume)
//   AI_PROVIDER_SMART=anthropic     # optional: provider for resume / cover letter writing
//   MODEL_FAST=..., MODEL_SMART=... # optional: override the default model names below
//
// Keys: ANTHROPIC_API_KEY, GROQ_API_KEY, GEMINI_API_KEY, OPENROUTER_API_KEY

import Anthropic from "@anthropic-ai/sdk";

export type Tier = "fast" | "smart";
type Provider = "anthropic" | "groq" | "gemini" | "openrouter";

const DEFAULT_MODELS: Record<Provider, Record<Tier, string>> = {
  anthropic: { fast: "claude-haiku-5-5", smart: "claude-sonnet-5-5" },
  groq: { fast: "openai/gpt-oss-20b", smart: "openai/gpt-oss-120b" },
  gemini: { fast: "gemini-flash-lite-latest", smart: "gemini-flash-latest" },
  openrouter: { fast: "openai/gpt-oss-20b:free", smart: "openai/gpt-oss-120b:free" },
};

const OPENAI_COMPATIBLE: Record<Exclude<Provider, "anthropic">, { url: string; keyVar: string }> = {
  groq: { url: "https://api.groq.com/openai/v1/chat/completions", keyVar: "GROQ_API_KEY" },
  gemini: {
    url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    keyVar: "GEMINI_API_KEY",
  },
  openrouter: { url: "https://openrouter.ai/api/v1/chat/completions", keyVar: "OPENROUTER_API_KEY" },
};

function providerFor(tier: Tier): Provider {
  const p = (
    (tier === "fast" ? process.env.AI_PROVIDER_FAST : process.env.AI_PROVIDER_SMART) ??
    process.env.AI_PROVIDER ??
    "anthropic"
  ).toLowerCase();
  if (!(p in DEFAULT_MODELS)) throw new Error(`Unknown AI provider "${p}"`);
  return p as Provider;
}

function modelFor(tier: Tier, provider: Provider): string {
  const override = tier === "fast" ? process.env.MODEL_FAST : process.env.MODEL_SMART;
  return override || DEFAULT_MODELS[provider][tier];
}

let anthropic: Anthropic | null = null;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function askAnthropic(model: string, system: string, user: string, maxTokens: number) {
  anthropic ??= new Anthropic(); // reads ANTHROPIC_API_KEY
  const res = await anthropic.messages.create({
    model,
    max_tokens: maxTokens,
    system,
    messages: [{ role: "user", content: user }],
  });
  return res.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");
}

async function askOpenAICompatible(
  provider: Exclude<Provider, "anthropic">,
  model: string,
  system: string,
  user: string,
  maxTokens: number,
) {
  const { url, keyVar } = OPENAI_COMPATIBLE[provider];
  const key = process.env[keyVar];
  if (!key) throw new Error(`${keyVar} is not set`);
  const body: Record<string, unknown> = {
    model,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    // Reasoning models spend part of the budget thinking, so allow extra room.
    max_tokens: maxTokens * 2,
  };
  if (provider === "groq" && model.includes("gpt-oss")) body.reasoning_effort = "low";

  // Free tiers rate-limit quickly; wait and retry a few times on 429 / 5xx.
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
    });
    if (res.ok) {
      const j = (await res.json()) as { choices?: { message?: { content?: string } }[] };
      return j.choices?.[0]?.message?.content ?? "";
    }
    const retryable = res.status === 429 || res.status >= 500;
    if (!retryable || attempt >= 4) {
      throw new Error(`${provider} API error ${res.status}: ${(await res.text()).slice(0, 300)}`);
    }
    const retryAfter = Number(res.headers.get("retry-after"));
    await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 2000 * 2 ** attempt);
  }
}

export async function ask(tier: Tier, system: string, user: string, maxTokens: number): Promise<string> {
  const provider = providerFor(tier);
  const model = modelFor(tier, provider);
  return provider === "anthropic"
    ? askAnthropic(model, system, user, maxTokens)
    : askOpenAICompatible(provider, model, system, user, maxTokens);
}

/**
 * Ask for structured JSON. Anthropic: a forced tool call, so the reply is always valid JSON
 * matching `schema`. Other providers: JSON mode plus a tolerant parse.
 */
export async function askJson<T>(
  tier: Tier,
  system: string,
  user: string,
  maxTokens: number,
  schema: { name: string; description: string; input_schema: Record<string, unknown> },
): Promise<T> {
  const provider = providerFor(tier);
  const model = modelFor(tier, provider);
  if (provider === "anthropic") {
    anthropic ??= new Anthropic();
    const res = await anthropic.messages.create({
      model,
      max_tokens: maxTokens,
      system,
      tools: [schema as any],
      tool_choice: { type: "tool", name: schema.name },
      messages: [{ role: "user", content: user }],
    });
    const block = res.content.find((b) => b.type === "tool_use") as { input?: unknown } | undefined;
    if (!block?.input) throw new Error(`No structured reply (stop_reason: ${res.stop_reason})`);
    return block.input as T;
  }
  const text = await askOpenAICompatible(
    provider,
    model,
    `${system}\nRespond ONLY with a JSON object matching this schema: ${JSON.stringify(schema.input_schema)}`,
    user,
    maxTokens,
  );
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error(`Model did not return JSON: ${text.slice(0, 160)}`);
  return JSON.parse(m[0]) as T;
}

export function describeAi() {
  return (["fast", "smart"] as Tier[]).map((t) => {
    const p = providerFor(t);
    return { tier: t, provider: p, model: modelFor(t, p) };
  });
}
