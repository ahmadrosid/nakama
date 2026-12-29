import {
  apiKeyEnvVarForProvider,
  findCustomModel,
  getActiveProviderInstance,
  isChatgptProviderConnected,
  isOllamaCloudInstance,
  normalizeBaseUrl,
  type ProviderClient,
  type ProviderInstance,
  type ProviderName,
  readChatgptOAuthFromInstance,
  readEnvValue,
  readXaiOAuthFromInstance,
  type UserConfig,
} from "@nakama/core";
import type {
  ChatgptOAuthCredentials,
  XaiOAuthCredentials,
} from "@nakama/core/contract";
import {
  defaultDiscoveryBaseUrl,
  NETRA_AGENT_MODEL_ID,
  netraBaseUrl,
} from "@nakama/core/discovery-providers";
import { resolveDefaultModelForInstance } from "../services/provider-instance-helpers";
import { createAnthropicProvider } from "./anthropic";
import { CEREBRAS_CHAT_BASE_URL } from "./cerebras";
import { createChatgptProvider } from "./chatgpt";
import { createCloudflareProvider } from "./cloudflare";
import { createCommandCodeProvider } from "./command-code";
import {
  compatibleModelSupportsThinking,
  fetchNetraModelLimits,
} from "./compatible-models";
import { FIREWORKS_INFERENCE_BASE_URL } from "./fireworks";
import { createGeminiProvider } from "./gemini";
import { resolveModel } from "./models";
import {
  activeNakamaCloudPasses,
  createNakamaCloudProvider,
  type NakamaCloudPasses,
} from "./nakama-cloud";
import { createOllamaProvider } from "./ollama";
import { createOpenAIProvider } from "./openai";
import { createOpenAICompatibleProvider } from "./openai-compatible";
import { createOpenCodeGoProvider } from "./opencode-go";
import { createOpenRouterProvider } from "./openrouter";
import { createXaiProvider } from "./xai-oauth";

const NETRA_MAX_OUTPUT_TOKENS = 32_000;

/** The `max_tokens` for a Netra model with no saved limit. The one Netra reports
 * is capped: a larger `max_tokens` can reserve more credit, so asking for the
 * model's maximum can get a 402 on a key that can pay for the reply. */
export function netraMaxOutputTokens(reported: number | undefined): number {
  return Math.min(reported ?? NETRA_MAX_OUTPUT_TOKENS, NETRA_MAX_OUTPUT_TOKENS);
}

// OpenAI-compatible providers. Their clients differ only by display name and
// default base URL. A null URL uses the core discovery default
// (DISCOVERY_PROVIDER_BASE_URLS).
const OPENAI_COMPATIBLE_PROVIDERS = {
  api_route: null,
  cheaper_inference: null,
  deepseek: "https://api.deepseek.com",
  doubao: "https://ark.cn-beijing.volces.com/api/v3",
  groq: null,
  meta: "https://api.meta.ai/v1",
  minimax: null,
  minimax_cn: null,
  mistral: "https://api.mistral.ai/v1",
  moonshot: null,
  moonshot_cn: null,
  perplexity: "https://api.perplexity.ai",
  qwen: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
  qwen_cn: "https://dashscope.aliyuncs.com/compatible-mode/v1",
  standardcompute: null,
  together: "https://api.together.xyz/v1",
  vercel_ai_gateway: "https://ai-gateway.vercel.sh/v1",
  xai: "https://api.x.ai/v1",
  xiaomi: "https://api.xiaomimimo.com/v1",
  zhipu: null,
  zhipu_cn: null,
} as const satisfies Partial<Record<ProviderName, string | null>>;

type OpenAiCompatibleProvider = keyof typeof OPENAI_COMPATIBLE_PROVIDERS;

function isOpenAiCompatibleProvider(
  provider: ProviderName
): provider is OpenAiCompatibleProvider {
  return Object.hasOwn(OPENAI_COMPATIBLE_PROVIDERS, provider);
}

interface CreateProviderOptions {
  apiKey: string;
  instance?: ProviderInstance | null;
  model?: string;
  provider: Exclude<ProviderName, "chatgpt" | "nakama_cloud" | "xai_oauth">;
  sessionId?: string;
}

function createProvider(options: CreateProviderOptions): ProviderClient {
  const model = resolveModel(
    options.provider,
    options.model,
    options.instance?.customModels
  );

  const baseUrlOverride = options.instance?.baseUrl?.trim();

  if (isOpenAiCompatibleProvider(options.provider)) {
    const baseUrl =
      baseUrlOverride ??
      OPENAI_COMPATIBLE_PROVIDERS[options.provider] ??
      defaultDiscoveryBaseUrl(options.provider);

    if (!baseUrl) {
      throw new Error(`No default base URL for ${options.provider}.`);
    }

    return createOpenAIProvider({
      apiKey: options.apiKey,
      baseUrl,
      model,
      providerName: options.provider,
    });
  }

  switch (options.provider) {
    case "openai": {
      const providerOptions: Parameters<typeof createOpenAIProvider>[0] = {
        apiKey: options.apiKey,
        customModels: options.instance?.customModels,
        model,
      };

      if (baseUrlOverride) {
        providerOptions.baseUrl = baseUrlOverride;
      }

      return createOpenAIProvider(providerOptions);
    }

    case "anthropic": {
      const providerOptions: Parameters<typeof createAnthropicProvider>[0] = {
        apiKey: options.apiKey,
        model,
      };

      if (baseUrlOverride) {
        providerOptions.baseUrl = baseUrlOverride;
      }

      return createAnthropicProvider(providerOptions);
    }

    case "openrouter":
      return createOpenRouterProvider({
        apiKey: options.apiKey,
        customModels: options.instance?.customModels,
        model,
        openRouterRouting: options.instance?.openRouterRouting,
      });
    case "gemini": {
      const providerOptions: Parameters<typeof createGeminiProvider>[0] = {
        apiKey: options.apiKey,
        model,
      };

      if (baseUrlOverride) {
        providerOptions.baseUrl = baseUrlOverride;
      }

      return createGeminiProvider(providerOptions);
    }

    case "netra":
      // Start the one lookup now, so it is usually done by the first request.
      if (
        !findCustomModel(options.instance?.customModels, model)?.maxOutputTokens
      ) {
        fetchNetraModelLimits(options.apiKey, model, options.instance?.baseUrl);
      }

      return createOpenAICompatibleProvider({
        apiKey: options.apiKey,
        baseUrl: netraBaseUrl(options.apiKey, options.instance?.baseUrl),
        displayName: options.instance?.label.trim() || "Netra Runtime",
        model,
        providerName: "netra",
        // A limit saved on the model wins, then the one Netra reports, capped.
        resolveMaxOutputTokens: async () =>
          findCustomModel(options.instance?.customModels, model)
            ?.maxOutputTokens ??
          netraMaxOutputTokens(
            (
              await fetchNetraModelLimits(
                options.apiKey,
                model,
                options.instance?.baseUrl
              )
            ).maxOutputTokens
          ),
        // V4.1 Flash always thinks; a model added by hand uses its saved flag.
        supportsThinking:
          model === NETRA_AGENT_MODEL_ID ||
          compatibleModelSupportsThinking(
            model,
            options.instance?.customModels
          ),
      });
    case "opencode_go":
      return createOpenCodeGoProvider({
        apiKey: options.apiKey,
        customModels: options.instance?.customModels,
        model,
        sessionId: options.sessionId,
      });
    case "command_code":
      return createCommandCodeProvider({
        apiKey: options.apiKey,
        baseUrl: baseUrlOverride,
        model,
      });
    case "cerebras":
      return createOpenAICompatibleProvider({
        apiKey: options.apiKey,
        baseUrl: CEREBRAS_CHAT_BASE_URL,
        displayName: "Cerebras",
        model,
        providerName: "cerebras",
        supportsThinking: compatibleModelSupportsThinking(
          model,
          options.instance?.customModels
        ),
      });
    case "fireworks":
      return createOpenAICompatibleProvider({
        apiKey: options.apiKey,
        baseUrl: FIREWORKS_INFERENCE_BASE_URL,
        displayName: "Fireworks",
        model,
        providerName: "fireworks",
        supportsThinking: compatibleModelSupportsThinking(
          model,
          options.instance?.customModels
        ),
      });
    case "cloudflare":
      return createCloudflareProvider({
        accountId: readEnvValue(process.env, "CLOUDFLARE_ACCOUNT_ID") ?? "",
        apiKey: options.apiKey,
        instance: options.instance,
        model,
      });
    case "ollama":
      return createOllamaProvider({
        apiKey: options.apiKey,
        instance: options.instance,
        model,
      });
    case "openai_compatible": {
      const displayName = options.instance?.label?.trim();

      if (!(baseUrlOverride && displayName)) {
        throw new Error(
          "OpenAI-compatible provider requires baseUrl and label."
        );
      }

      return createOpenAICompatibleProvider({
        apiKey: options.apiKey,
        baseUrl: baseUrlOverride,
        displayName,
        model,
        supportsThinking: compatibleModelSupportsThinking(
          model,
          options.instance?.customModels
        ),
        wireApi: options.instance?.wireApi,
      });
    }
  }
}

// A cheap authenticated read that answers 401/403 for a bad key. Null when the
// provider has no such endpoint we know, or checks its key another way.
export function apiKeyCheckRequest(
  instance: ProviderInstance
): { url: string; headers: Record<string, string> } | null {
  const apiKey = instance.apiKey.trim();

  const baseUrlOverride =
    instance.baseUrl && normalizeBaseUrl(instance.baseUrl);

  if (!apiKey) {
    return null;
  }

  const bearer = { Authorization: `Bearer ${apiKey}` };

  if (instance.type === "anthropic") {
    return baseUrlOverride
      ? null
      : {
          headers: { "anthropic-version": "2023-06-01", "x-api-key": apiKey },
          url: "https://api.anthropic.com/v1/models",
        };
  }

  if (instance.type === "openrouter") {
    return { headers: bearer, url: "https://openrouter.ai/api/v1/key" };
  }

  const defaultBaseUrls: Partial<Record<ProviderInstance["type"], string>> = {
    deepseek: OPENAI_COMPATIBLE_PROVIDERS.deepseek,
    mistral: OPENAI_COMPATIBLE_PROVIDERS.mistral,
    openai: "https://api.openai.com/v1",
    together: OPENAI_COMPATIBLE_PROVIDERS.together,
    xai: OPENAI_COMPATIBLE_PROVIDERS.xai,
  };

  const defaultBaseUrl =
    defaultBaseUrls[instance.type] ??
    (instance.type === "netra" ? null : defaultDiscoveryBaseUrl(instance.type));

  if (!(defaultBaseUrl || instance.type === "openai_compatible")) {
    return null;
  }

  const baseUrl = baseUrlOverride || defaultBaseUrl;

  return baseUrl ? { headers: bearer, url: `${baseUrl}/models` } : null;
}

export function readApiKeyForInstance(
  instance: ProviderInstance,
  env: Record<string, string | undefined>
): string | undefined {
  if (instance.apiKey.trim()) {
    return instance.apiKey;
  }

  const envVar = apiKeyEnvVarForProvider(instance.type, instance.baseUrl);

  if (!envVar) {
    return;
  }

  return readEnvValue(env, envVar);
}

export interface CreateProviderForInstanceOptions {
  /** This computer's passes for a Nakama Cloud instance; null when signed out. */
  nakamaCloudPasses?: (instance: ProviderInstance) => NakamaCloudPasses | null;
  onChatgptTokenRefresh?: (
    instanceId: string,
    oauth: ChatgptOAuthCredentials
  ) => Promise<void>;
  onXaiTokenRefresh?: (
    instanceId: string,
    oauth: XaiOAuthCredentials
  ) => Promise<void>;
  resolveInstance?: (instanceId: string) => ProviderInstance | null;
  sessionId?: string;
}

export function createProviderForInstance(
  instance: ProviderInstance,
  model: string,
  env: Record<string, string | undefined> = process.env,
  options?: CreateProviderForInstanceOptions
): ProviderClient | null {
  if (instance.type === "xai_oauth") {
    if (!readXaiOAuthFromInstance(instance)) {
      return null;
    }

    const providerOptions: Parameters<typeof createXaiProvider>[0] = {
      getOAuth: () => {
        const latest = options?.resolveInstance
          ? options.resolveInstance(instance.id)
          : instance;

        return readXaiOAuthFromInstance(latest);
      },
      model,
    };

    if (options?.onXaiTokenRefresh) {
      providerOptions.onTokenRefresh = (oauth) =>
        options.onXaiTokenRefresh!(instance.id, oauth);
    }

    return createXaiProvider(providerOptions);
  }

  if (instance.type === "chatgpt") {
    if (!isChatgptProviderConnected(instance)) {
      return null;
    }

    const providerOptions: Parameters<typeof createChatgptProvider>[0] = {
      getOAuth: () => {
        const latest = options?.resolveInstance?.(instance.id) ?? instance;

        return readChatgptOAuthFromInstance(latest);
      },
      model,
    };

    if (options?.onChatgptTokenRefresh) {
      providerOptions.onTokenRefresh = (oauth) =>
        options.onChatgptTokenRefresh!(instance.id, oauth);
    }

    return createChatgptProvider(providerOptions);
  }

  if (instance.type === "nakama_cloud") {
    const passes =
      options?.nakamaCloudPasses?.(instance) ??
      activeNakamaCloudPasses(instance);

    return passes && instance.baseUrl
      ? createNakamaCloudProvider({ baseUrl: instance.baseUrl, model, passes })
      : null;
  }

  const apiKey = readApiKeyForInstance(instance, env);

  if (
    !apiKey?.trim() &&
    instance.type !== "openai_compatible" &&
    instance.type !== "ollama"
  ) {
    return null;
  }

  if (
    instance.type === "ollama" &&
    isOllamaCloudInstance(instance) &&
    !apiKey?.trim()
  ) {
    return null;
  }

  return createProvider({
    apiKey: apiKey ?? "",
    instance,
    model,
    provider: instance.type,
    sessionId: options?.sessionId,
  });
}

export function createProviderFromActiveConfig(
  userConfig: UserConfig | null | undefined,
  env: Record<string, string | undefined> = process.env
): ProviderClient | null {
  const instance = getActiveProviderInstance(userConfig);

  if (!instance) {
    return null;
  }

  const model = resolveDefaultModelForInstance(instance);

  if (!model) {
    return null;
  }

  return createProviderForInstance(instance, model, env);
}
