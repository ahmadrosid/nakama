import type { ProviderName } from "./contract";

export const NETRA_AGENT_MODEL_ID = "deepseek/deepseek-v4.1-flash";

const NETRA_BASE_URL = "https://api.netraruntime.com/v1";

// Saved selections remain readable; never send the retired ID to Netra.
export function resolveNetraModelId(model: string): string {
  return model === "deepseek/deepseek-v4-flash-0731"
    ? NETRA_AGENT_MODEL_ID
    : model;
}

// Netra's /v1/models reports input_modalities ["text", "image"] for V4.1
// Flash. Saved entries predate that: tenant setup stores no flag, and older
// configs keep supportsVision false from the retired text-only 0731 model.
const NETRA_VISION_MODEL_IDS: ReadonlySet<string> = new Set([
  NETRA_AGENT_MODEL_ID,
]);

export function netraModelSupportsVision(model: string): boolean {
  return NETRA_VISION_MODEL_IDS.has(resolveNetraModelId(model.trim()));
}

// Command Code's /models response carries no modality field, so infer image
// input from the model family. Everything else stays text-only.
export function commandCodeModelSupportsVision(modelId: string): boolean {
  const id = modelId.trim().toLowerCase();

  return (
    id.startsWith("claude-") ||
    id.startsWith("gpt-") ||
    id.startsWith("google/gemini-") ||
    id.startsWith("xai/grok-") ||
    id.includes("vision") ||
    id.includes("omni") ||
    id.includes("-vl")
  );
}

// Providers whose model lists are discovered live from the platform's
// /models endpoint and stored as instance custom models, instead of a
// hardcoded catalog. Adding a discovery-based provider is one entry here
// plus its type/env-key/label/base-URL wiring — no resolution edits.
//
// Browser-safe: type-imports only from ./contract. Do not import node-only
// modules here — the web settings card consumes this file.
export const DISCOVERY_MODEL_PROVIDERS: ReadonlySet<ProviderName> =
  new Set<ProviderName>([
    "openai_compatible",
    "command_code",
    "netra",
    "opencode_go",
    "minimax",
    "minimax_cn",
    "moonshot",
    "moonshot_cn",
    "xai",
    "groq",
    "cheaper_inference",
    "standardcompute",
    "api_route",
    "zhipu",
    "zhipu_cn",
  ]);

// Provider values accepted by the one-shot POST /v1/models/discover request
// when no saved instance is given. Different from DISCOVERY_MODEL_PROVIDERS
// above, which lists stored instance types whose model lists refresh live.
export const DISCOVER_MODELS_PROVIDERS = [
  "ollama",
  "openai_compatible",
  "fireworks",
  "netra",
  "cloudflare",
  "opencode_go",
] as const;

export type DiscoverModelsProvider = (typeof DISCOVER_MODELS_PROVIDERS)[number];

// Region-default base URLs. Families with split platforms (intl / CN) list
// one entry per variant; single-platform providers may omit an entry and
// declare their URL in the server factory instead.
export const DISCOVERY_PROVIDER_BASE_URLS: Readonly<
  Partial<Record<ProviderName, string>>
> = {
  api_route: "https://global.api-route.com/v1",
  cheaper_inference: "https://api.cheaperinference.com/v1",
  command_code: "https://api.commandcode.ai/provider/v1",
  groq: "https://api.groq.com/openai/v1",
  minimax: "https://api.minimax.io/v1",
  minimax_cn: "https://api.minimaxi.com/v1",
  moonshot: "https://api.moonshot.ai/v1",
  moonshot_cn: "https://api.moonshot.cn/v1",
  netra: NETRA_BASE_URL,
  opencode_go: "https://opencode.ai/inference/go/v1",
  standardcompute: "https://api.stdcmpt.com/v1",
  zhipu: "https://api.z.ai/api/paas/v4",
  zhipu_cn: "https://open.bigmodel.cn/api/paas/v4",
};

// Nakama Tokens (token packs from Nakama Cloud) are Netra behind our own proxy: the same model
// and wire format, so they stay on the netra type and only the address differs.
const NAKAMA_CLOUD_KEY_PREFIX = "nk_code_";

export const NAKAMA_CLOUD_BASE_URL = "https://api.withnakama.com/v1";

/** A netra instance saved with this address is a Nakama Cloud token pack. */
export function isNakamaCloudBaseUrl(baseUrl?: string | null): boolean {
  return baseUrl?.trim() === NAKAMA_CLOUD_BASE_URL;
}

/**
 * Where a key of the netra type is sent. Neither a Nakama Cloud key nor any key
 * of a provider added as Nakama Tokens goes to Netra.
 */
export function netraBaseUrl(apiKey: string, baseUrl?: string | null): string {
  return isNakamaCloudBaseUrl(baseUrl) ||
    apiKey.trim().startsWith(NAKAMA_CLOUD_KEY_PREFIX)
    ? NAKAMA_CLOUD_BASE_URL
    : NETRA_BASE_URL;
}

/** Why a key cannot belong to a Nakama Cloud token pack, or null. */
export function nakamaCloudKeyError(
  apiKey: string,
  baseUrl?: string | null
): string | null {
  return isNakamaCloudBaseUrl(baseUrl) &&
    !apiKey.trim().startsWith(NAKAMA_CLOUD_KEY_PREFIX)
    ? `A Nakama Tokens API key starts with ${NAKAMA_CLOUD_KEY_PREFIX}.`
    : null;
}

export function isDiscoveryModelProvider(provider: ProviderName): boolean {
  return DISCOVERY_MODEL_PROVIDERS.has(provider);
}

// Region-default base URL for a discovery provider, or null when the family
// has no fixed default (openai_compatible users supply their own endpoint).
export function defaultDiscoveryBaseUrl(provider: ProviderName): string | null {
  return DISCOVERY_PROVIDER_BASE_URLS[provider] ?? null;
}
