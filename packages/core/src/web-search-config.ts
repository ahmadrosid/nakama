import { isValidBaseUrl } from "./compatible-provider-config";
import { resolveManagedSecret } from "./config";
import type { WebSearchProvider } from "./contract";
import { readTextOrNull } from "./fs";
import { maskTrailingSecret, REDACTED_SECRET_VALUE } from "./secret-mask";
import {
  getUserConfigPath,
  parseIniWithSections,
  withUserConfigSaveLock,
  writeParsedConfigIni,
} from "./user-config";

export const WEB_SEARCH_SECTION = "web_search";

/** Search back-ends that can replace the provider-hosted `web_search` tool. */
export const WEB_SEARCH_PROVIDERS = [
  "exa",
  "firecrawl",
  "serply",
  "keenable",
  "youcom",
] as const satisfies readonly WebSearchProvider[];

export const WEB_SEARCH_PROVIDER_ENDPOINTS: Record<WebSearchProvider, string> =
  {
    exa: "https://api.exa.ai/search",
    firecrawl: "https://api.firecrawl.dev/v2/search",
    keenable: "https://api.keenable.ai/v1/search",
    serply: "https://api.serply.io/v1/search",
    youcom: "https://ydc-index.io/v1/search",
  };

export const WEB_SEARCH_PROVIDER_ENV_NAMES: Record<WebSearchProvider, string> =
  {
    exa: "EXA_API_KEY",
    firecrawl: "FIRECRAWL_API_KEY",
    keenable: "KEENABLE_API_KEY",
    serply: "SERPLY_API_KEY",
    youcom: "YDC_API_KEY",
  };

export const WEB_SEARCH_PROVIDER_LABELS: Record<WebSearchProvider, string> = {
  exa: "Exa",
  firecrawl: "Firecrawl",
  keenable: "Keenable",
  serply: "Serply",
  youcom: "You.com",
};

export interface WebSearchConfigFile {
  apiKey: string;
  endpoint: string;
  provider: WebSearchProvider;
}

export interface WebSearchSettingsPublic {
  apiKeyMasked: string | null;
  /** false means the active LLM provider's own hosted web search is used. */
  configured: boolean;
  endpoint: string | null;
  provider: WebSearchProvider | null;
}

export interface UpdateWebSearchSettingsInput {
  apiKey?: string;
  endpoint?: string;
  /** null clears the override and restores the built-in hosted search. */
  provider?: WebSearchProvider | null;
}

export function isWebSearchProvider(
  value: string | null | undefined
): value is WebSearchProvider {
  return WEB_SEARCH_PROVIDERS.some((provider) => provider === value);
}

export function parseWebSearchProvider(
  value: string | null | undefined
): WebSearchProvider | null {
  const trimmed = value?.trim().toLowerCase();

  return isWebSearchProvider(trimmed) ? trimmed : null;
}

export function resolveWebSearchEndpoint(
  provider: WebSearchProvider,
  endpoint: string | undefined
): string {
  return endpoint?.trim() || WEB_SEARCH_PROVIDER_ENDPOINTS[provider];
}

export function isWebSearchConfigComplete(
  config: WebSearchConfigFile | null
): config is WebSearchConfigFile {
  if (!config) {
    return false;
  }

  if (!isValidBaseUrl(config.endpoint)) {
    return false;
  }

  // Keenable answers without a key; a key only lifts its rate limits.
  return config.provider === "keenable" || Boolean(config.apiKey.trim());
}

function parseWebSearchSection(
  values: Record<string, string>
): WebSearchConfigFile | null {
  const provider = parseWebSearchProvider(values.provider);

  if (!provider) {
    return null;
  }

  return {
    apiKey: "",
    endpoint: resolveWebSearchEndpoint(provider, values.endpoint),
    provider,
  };
}

function buildWebSearchSectionValues(config: WebSearchConfigFile) {
  return {
    endpoint: config.endpoint,
    provider: config.provider,
  };
}

export async function loadWebSearchConfig(): Promise<WebSearchConfigFile | null> {
  const raw = await readTextOrNull(getUserConfigPath());

  if (raw === null) {
    return null;
  }

  const section = parseIniWithSections(raw).sections[WEB_SEARCH_SECTION];

  const config = section ? parseWebSearchSection(section) : null;

  if (!config) {
    return null;
  }

  return {
    ...config,
    apiKey:
      (await resolveManagedSecret("global", `web-search:${config.provider}`, [
        WEB_SEARCH_PROVIDER_ENV_NAMES[config.provider],
      ])) ?? "",
  };
}

export function toWebSearchSettingsPublic(
  file: WebSearchConfigFile | null
): WebSearchSettingsPublic {
  if (!file) {
    return {
      apiKeyMasked: null,
      configured: false,
      endpoint: null,
      provider: null,
    };
  }

  return {
    apiKeyMasked: maskTrailingSecret(file.apiKey),
    configured: isWebSearchConfigComplete(file),
    endpoint: file.endpoint || null,
    provider: file.provider,
  };
}

export async function loadWebSearchSettingsPublic(): Promise<WebSearchSettingsPublic> {
  return toWebSearchSettingsPublic(await loadWebSearchConfig());
}

export function resolveWebSearchApiKey(
  input: string | undefined,
  existing: WebSearchConfigFile | null
): string {
  if (input === undefined) {
    return existing?.apiKey ?? "";
  }

  const trimmed = input.trim();

  if (!trimmed || trimmed === REDACTED_SECRET_VALUE) {
    return existing?.apiKey ?? "";
  }

  return trimmed;
}

/** Checks that need only the request, so a bad request fails before the lock wait. */
function assertWebSearchInput(input: UpdateWebSearchSettingsInput): void {
  const { endpoint, provider } = input;

  if (provider === null) {
    return;
  }

  if (provider !== undefined && !isWebSearchProvider(provider)) {
    throw new Error(`Unsupported web search provider: ${provider}.`);
  }

  if (endpoint === undefined) {
    return;
  }

  // An endpoint with no provider would go to the provider that is in the
  // file at lock time, which a concurrent save can change.
  if (provider === undefined) {
    throw new Error("Select a web search provider.");
  }

  if (!isValidBaseUrl(resolveWebSearchEndpoint(provider, endpoint))) {
    throw new Error("Endpoint must be a valid http or https URL.");
  }
}

function buildSavedWebSearchConfig(
  input: UpdateWebSearchSettingsInput,
  existing: WebSearchConfigFile | null
): WebSearchConfigFile {
  const provider =
    input.provider === undefined
      ? (existing?.provider ?? null)
      : input.provider;

  if (!provider) {
    throw new Error("Select a web search provider.");
  }

  // Switching vendors must not inherit the previous vendor's endpoint.
  const carriedEndpoint =
    existing?.provider === provider ? existing.endpoint : undefined;

  const endpoint = resolveWebSearchEndpoint(
    provider,
    input.endpoint === undefined ? carriedEndpoint : input.endpoint
  );

  if (!isValidBaseUrl(endpoint)) {
    throw new Error("Endpoint must be a valid http or https URL.");
  }

  const apiKey = resolveWebSearchApiKey(
    input.apiKey,
    existing?.provider === provider ? existing : null
  );

  return {
    apiKey,
    endpoint: endpoint.trim(),
    provider,
  };
}

export async function saveWebSearchConfig(
  input: UpdateWebSearchSettingsInput
): Promise<WebSearchSettingsPublic> {
  if (input.apiKey?.trim() && input.apiKey !== REDACTED_SECRET_VALUE) {
    throw new Error("Save the web search key through the secret settings API.");
  }

  assertWebSearchInput(input);

  await withUserConfigSaveLock(async () => {
    const raw = await readTextOrNull(getUserConfigPath());

    const parsed =
      raw === null ? { global: {}, sections: {} } : parseIniWithSections(raw);

    if (input.provider === null) {
      delete parsed.sections[WEB_SEARCH_SECTION];
    } else {
      const section = parsed.sections[WEB_SEARCH_SECTION];
      const existing = section ? parseWebSearchSection(section) : null;
      // INI values hold no secrets, so merging inside the lock avoids secret-store I/O.
      const next = buildSavedWebSearchConfig(input, existing);
      parsed.sections[WEB_SEARCH_SECTION] = buildWebSearchSectionValues(next);
    }

    await writeParsedConfigIni(parsed.global, parsed.sections);
  });

  return toWebSearchSettingsPublic(
    input.provider === null ? null : await loadWebSearchConfig()
  );
}
