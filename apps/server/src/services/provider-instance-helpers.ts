import {
  applyChatgptOAuthToInstance,
  applyXaiOAuthToInstance,
  createProviderInstanceId,
  defaultOllamaBaseUrl,
  defaultOllamaLabel,
  isChatgptProviderConnected,
  isOllamaCloudBaseUrl,
  isOllamaCloudInstance,
  isValidBaseUrl,
  NakamaApiError,
  normalizeBaseUrl,
  normalizeProviderInstanceLabel,
  type OllamaHostMode,
  type ProviderClient,
  type ProviderInstance,
  parseWireApi,
  readChatgptOAuthFromInstance,
  readXaiOAuthFromInstance,
  resolveOllamaHostMode,
  type UserConfig,
  validateCustomModels,
  validateDisplayName,
  validateOpenRouterRoutingSettings,
  validateProviderApiKeyFormat,
  validateProviderInstanceLabel,
} from "@nakama/core";
import { createChatLock } from "@nakama/core/channel-chat-lock";
import type {
  CreateProviderRequest,
  ProviderInstanceSummary,
  ProviderModelOption,
  ProviderName,
  UpdateProviderRequest,
} from "@nakama/core/contract";
import {
  isDiscoveryModelProvider,
  isNakamaCloudBaseUrl,
  NAKAMA_CLOUD_BASE_URL,
  resolveNetraModelId,
} from "@nakama/core/discovery-providers";
import type { DatabaseAdapter } from "@nakama/db";
import {
  getDefaultModel,
  getModelById,
  getModelsForProviderInstance,
  resolveModel,
  validateCerebrasCustomModels,
  validateCloudflareCustomModels,
  validateFireworksCustomModels,
  validateOllamaCustomModels,
  validateOpenCodeGoCustomModels,
  validateOpenRouterCustomModels,
} from "../providers";
import { readChatgptPlanType } from "../providers/chatgpt/oauth";
import {
  type CreateProviderForInstanceOptions,
  createProviderForInstance,
} from "../providers/create";

import { modelExistsOnInstance } from "./provider-instance-models";

export { modelExistsOnInstance } from "./provider-instance-models";

// shortcut: One process only; use a shared lock if servers share provider configuration.
export const providerPublicationLock = createChatLock();

export function toProviderInstanceSummary(
  instance: ProviderInstance,
  modelCount: number
): ProviderInstanceSummary {
  const chatgptConnected = isChatgptProviderConnected(instance);

  return {
    baseUrl: instance.baseUrl ?? null,
    // Same token check as the automatic image pick.
    chatgptPlanType: readChatgptPlanType(
      chatgptConnected ? readChatgptOAuthFromInstance(instance) : null
    ),
    createdAt: instance.createdAt,
    customModels: instance.customModels?.length
      ? instance.customModels
      : undefined,
    hasApiKey:
      Boolean(instance.apiKey.trim()) ||
      chatgptConnected ||
      Boolean(readXaiOAuthFromInstance(instance)) ||
      instance.type === "openai_compatible" ||
      (instance.type === "ollama" && !isOllamaCloudInstance(instance)),
    hostMode:
      instance.type === "ollama" ? resolveOllamaHostMode(instance) : null,
    id: instance.id,
    label: normalizeProviderInstanceLabel(instance.type, instance.label, []),
    modelCount,
    openRouterRouting:
      instance.type === "openrouter" ? instance.openRouterRouting : undefined,
    type: instance.type,
    wireApi: instance.wireApi ?? null,
  };
}

export function countModelsForInstance(instance: ProviderInstance): number {
  return getModelsForProviderInstance(instance).length;
}

export function resolveInitialModel(
  instance: ProviderInstance,
  requestedModel?: string
): string {
  const trimmed = requestedModel?.trim();

  if (trimmed) {
    return resolveModel(instance.type, trimmed, instance.customModels);
  }

  return getDefaultModel(instance.type, instance.customModels);
}

export function resolveDefaultModelForInstance(
  instance: ProviderInstance
): string {
  return getDefaultModel(instance.type, instance.customModels);
}

// Catalog providers that keep the user's own model list, on create and update.
const CATALOG_LIST_TYPES: ReadonlySet<string> = new Set([
  "openai",
  "chatgpt",
  "xai_oauth",
  "anthropic",
  "gemini",
  "deepseek",
  "doubao",
  "together",
  "xiaomi",
  "meta",
  "vercel_ai_gateway",
  "mistral",
  "qwen",
  "qwen_cn",
  "perplexity",
]);

function keepsUserModelList(type: ProviderName): boolean {
  return isDiscoveryModelProvider(type) || CATALOG_LIST_TYPES.has(type);
}

export function buildProviderInstanceFromCreateRequest(
  // apiKey and type are widened here on purpose: request bodies reach this
  // unvalidated, so an absent field has to name itself rather than throw a
  // TypeError, and the type is what stops the guard being deleted later.
  request: Omit<CreateProviderRequest, "apiKey" | "type"> & {
    apiKey?: string;
    type?: CreateProviderRequest["type"];
  },
  existing: ProviderInstance[]
): ProviderInstance {
  const type = request.type;

  if (!type) {
    throw new NakamaApiError("Provider type is required.", 400);
  }

  const apiKey = request.apiKey?.trim() ?? "";

  if (type === "xai_oauth") {
    if (!request.xaiOAuth) {
      throw new NakamaApiError(
        "Sign in with Grok before saving this provider.",
        400
      );
    }

    const label = request.label?.trim()
      ? validateProviderInstanceLabel(request.label, type)
      : normalizeProviderInstanceLabel(
          type,
          "Grok (SuperGrok / Premium+)",
          existing
        );

    return applyXaiOAuthToInstance(
      {
        apiKey: "",
        createdAt: new Date().toISOString(),
        customModels: request.customModels?.length
          ? validateCustomModels(request.customModels)
          : undefined,
        id: createProviderInstanceId(),
        label,
        type,
      },
      request.xaiOAuth
    );
  }

  if (type === "chatgpt") {
    if (!request.chatgptOAuth) {
      throw new NakamaApiError(
        "Sign in with ChatGPT before saving this provider.",
        400
      );
    }

    const label = request.label?.trim()
      ? validateProviderInstanceLabel(request.label, type)
      : normalizeProviderInstanceLabel(type, "ChatGPT (Plus/Pro)", existing);

    return applyChatgptOAuthToInstance(
      {
        apiKey: "",
        createdAt: new Date().toISOString(),
        customModels: request.customModels?.length
          ? validateCustomModels(request.customModels)
          : undefined,
        id: createProviderInstanceId(),
        label,
        type,
      },
      request.chatgptOAuth
    );
  }

  if (apiKey) {
    validateProviderApiKeyFormat(apiKey, type);
  }

  const fields = buildProviderFieldsFromRequest({ ...request, apiKey, type });

  const rawLabel = request.label?.trim()
    ? validateProviderInstanceLabel(request.label, type)
    : fields.label;

  const label =
    type === "ollama" && fields.hostMode
      ? normalizeProviderInstanceLabel(type, rawLabel, existing, {
          hostMode: fields.hostMode,
        })
      : normalizeProviderInstanceLabel(type, rawLabel, existing);

  return {
    apiKey,
    id: createProviderInstanceId(),
    ...fields,
    createdAt: new Date().toISOString(),
    label,
    type,
  };
}

export function applyProviderInstanceUpdate(
  instance: ProviderInstance,
  request: UpdateProviderRequest
): ProviderInstance {
  if (instance.type === "netra" && request.wireApi === "responses") {
    throw new Error("Netra Runtime supports Chat Completions only.");
  }

  if (instance.type === "netra" && request.baseUrl !== undefined) {
    throw new Error("Netra Runtime uses its fixed API URL.");
  }

  const next: ProviderInstance = { ...instance };

  if (
    instance.type === "openrouter" &&
    request.openRouterRouting !== undefined
  ) {
    const routing = validateOpenRouterRoutingSettings(
      request.openRouterRouting
    );

    next.openRouterRouting = Object.keys(routing).length ? routing : undefined;
  }

  if (request.label !== undefined) {
    next.label = validateProviderInstanceLabel(request.label, instance.type);
  }

  if (request.apiKey !== undefined && request.apiKey.trim()) {
    next.apiKey = validateProviderApiKeyFormat(
      request.apiKey,
      instance.type,
      instance.baseUrl
    );
  }

  if (request.xaiOAuth && instance.type === "xai_oauth") {
    return applyXaiOAuthToInstance(next, request.xaiOAuth);
  }

  if (request.chatgptOAuth && instance.type === "chatgpt") {
    return applyChatgptOAuthToInstance(next, request.chatgptOAuth);
  }

  if (request.baseUrl !== undefined) {
    const normalized = normalizeBaseUrl(request.baseUrl);

    if (!isValidBaseUrl(normalized)) {
      throw new Error("A valid http(s) base URL is required.");
    }

    next.baseUrl = normalized;
  }

  if (request.hostMode !== undefined && instance.type === "ollama") {
    next.hostMode = request.hostMode;
  }

  if (request.wireApi !== undefined && instance.type === "openai_compatible") {
    next.wireApi = parseWireApi(request.wireApi);
  }

  if (request.customModels !== undefined) {
    if (instance.type === "openai_compatible" || instance.type === "netra") {
      next.customModels = validateCustomModels(request.customModels);

      if (!next.customModels.length) {
        throw new Error("At least one model is required.");
      }
    } else if (instance.type === "openrouter") {
      next.customModels = validateOpenRouterCustomModels(request.customModels);
    } else if (instance.type === "cerebras") {
      next.customModels = validateCerebrasCustomModels(request.customModels);
    } else if (instance.type === "fireworks") {
      next.customModels = validateFireworksCustomModels(request.customModels);
    } else if (instance.type === "ollama") {
      next.customModels = validateOllamaCustomModels(request.customModels);
    } else if (instance.type === "cloudflare") {
      next.customModels = validateCloudflareCustomModels(request.customModels);
    } else if (instance.type === "opencode_go") {
      next.customModels = validateOpenCodeGoCustomModels(request.customModels);
    } else if (keepsUserModelList(instance.type)) {
      next.customModels = validateCustomModels(request.customModels);
    }
  }

  return next;
}

function buildProviderFieldsFromRequest(
  request: CreateProviderRequest
): Partial<
  Pick<
    ProviderInstance,
    | "baseUrl"
    | "customModels"
    | "label"
    | "hostMode"
    | "wireApi"
    | "openRouterRouting"
  >
> {
  const type = request.type;

  if (type === "ollama") {
    const resolvedHostMode: OllamaHostMode =
      request.hostMode ??
      (isOllamaCloudBaseUrl(request.baseUrl) ? "cloud" : "local");

    const baseUrl = normalizeBaseUrl(
      request.baseUrl?.trim() || defaultOllamaBaseUrl(resolvedHostMode)
    );

    if (!isValidBaseUrl(baseUrl)) {
      throw new Error("A valid http(s) base URL is required.");
    }

    const customModels = request.customModels?.length
      ? validateOllamaCustomModels(request.customModels)
      : request.model?.trim()
        ? validateOllamaCustomModels([
            { default: true, id: request.model.trim() },
          ])
        : undefined;

    if (!customModels?.length) {
      throw new Error("At least one Ollama model is required.");
    }

    return {
      baseUrl,
      customModels,
      hostMode: resolvedHostMode,
      label: defaultOllamaLabel(resolvedHostMode),
    };
  }

  if (type === "opencode_go") {
    let customModels = request.customModels?.length
      ? validateOpenCodeGoCustomModels(request.customModels)
      : undefined;

    if (!customModels?.length && request.model?.trim()) {
      customModels = validateOpenCodeGoCustomModels([
        { default: true, id: request.model.trim() },
      ]);
    }

    return { customModels };
  }

  if (type === "netra") {
    if (request.wireApi === "responses") {
      throw new Error("Netra Runtime supports Chat Completions only.");
    }

    const customModels = request.customModels?.length
      ? validateCustomModels(request.customModels)
      : request.model?.trim()
        ? validateCustomModels([{ default: true, id: request.model.trim() }])
        : undefined;

    if (!customModels?.length) {
      throw new Error("At least one Netra model is required.");
    }

    // The only address kept: it marks a token pack, before its key is saved.
    return isNakamaCloudBaseUrl(request.baseUrl)
      ? { baseUrl: NAKAMA_CLOUD_BASE_URL, customModels }
      : { customModels };
  }

  if (type === "openai_compatible") {
    const label = validateDisplayName(request.label ?? "");
    const baseUrl = normalizeBaseUrl(request.baseUrl ?? "");

    if (!isValidBaseUrl(baseUrl)) {
      throw new Error("A valid http(s) base URL is required.");
    }

    let customModels = request.customModels?.length
      ? validateCustomModels(request.customModels)
      : undefined;

    if (!customModels?.length && request.model?.trim()) {
      customModels = validateCustomModels([
        { default: true, id: request.model.trim() },
      ]);
    }

    if (!customModels?.length) {
      throw new Error("At least one model is required.");
    }

    return {
      baseUrl,
      customModels,
      label,
      wireApi: parseWireApi(request.wireApi),
    };
  }

  if (type === "openrouter") {
    const customModels = request.customModels?.length
      ? validateOpenRouterCustomModels(request.customModels)
      : undefined;

    const routing =
      request.openRouterRouting === undefined
        ? undefined
        : validateOpenRouterRoutingSettings(request.openRouterRouting);

    return {
      customModels,
      openRouterRouting:
        routing && Object.keys(routing).length ? routing : undefined,
    };
  }

  if (type === "cerebras") {
    const customModels = request.customModels?.length
      ? validateCerebrasCustomModels(request.customModels)
      : undefined;

    return { customModels };
  }

  if (type === "fireworks") {
    let customModels = request.customModels?.length
      ? validateFireworksCustomModels(request.customModels)
      : undefined;

    if (!customModels?.length && request.model?.trim()) {
      const catalogModel = getModelById(request.model.trim());
      customModels = validateFireworksCustomModels([
        {
          default: true,
          id: request.model.trim(),
          inputPerMillionUsd: catalogModel?.inputPerMillionUsd,
          outputPerMillionUsd: catalogModel?.outputPerMillionUsd,
          supportsThinking: catalogModel?.supportsThinking,
          supportsVision: catalogModel?.supportsVision,
        },
      ]);
    }

    if (!customModels?.length) {
      throw new Error("At least one Fireworks model is required.");
    }

    return { customModels };
  }

  const pickedModel = request.model?.trim();

  // The Add form sends only the picked model for discovery providers.
  const customModels = request.customModels?.length
    ? type === "cloudflare"
      ? validateCloudflareCustomModels(request.customModels)
      : keepsUserModelList(type)
        ? validateCustomModels(request.customModels)
        : undefined
    : pickedModel && isDiscoveryModelProvider(type)
      ? validateCustomModels([{ default: true, id: pickedModel }])
      : undefined;

  if (isDiscoveryModelProvider(type) && !customModels?.length) {
    throw new Error("At least one model is required.");
  }

  const rawBaseUrl = request.baseUrl?.trim();

  if (!rawBaseUrl) {
    return customModels ? { customModels } : {};
  }

  const baseUrl = normalizeBaseUrl(rawBaseUrl);

  if (!isValidBaseUrl(baseUrl)) {
    throw new Error("A valid http(s) base URL is required.");
  }

  return customModels ? { baseUrl, customModels } : { baseUrl };
}

export function mergeModelsForConfig(
  providers: ProviderInstance[]
): ProviderModelOption[] {
  const models: ProviderModelOption[] = [];

  for (const instance of providers) {
    models.push(...getModelsForProviderInstance(instance));
  }

  return models;
}

export interface ResolvedProfileProviderSelection {
  instance: ProviderInstance;
  model: string;
}

export function decodeStoredModelSelection(
  value: string | null | undefined
): { providerId: string; modelId: string } | null {
  const trimmed = value?.trim();

  if (!trimmed) {
    return null;
  }

  const separator = trimmed.indexOf("::");

  if (separator <= 0) {
    return null;
  }

  return {
    modelId: trimmed.slice(separator + 2),
    providerId: trimmed.slice(0, separator),
  };
}

function extractStoredModelId(value: string | null | undefined): string | null {
  const trimmed = value?.trim();

  if (!trimmed) {
    return null;
  }

  return decodeStoredModelSelection(trimmed)?.modelId ?? trimmed;
}

/** Decode `providerId::modelId` and resolve the provider, or null if unset. */
export function resolveConfiguredModelInstance(
  userConfig: UserConfig | null | undefined,
  storedModel: string | null | undefined,
  errors: { invalid: string; missingProvider: string }
): { instance: ProviderInstance; modelId: string } | null {
  const trimmed = storedModel?.trim();

  if (!trimmed) {
    return null;
  }

  const decoded = decodeStoredModelSelection(trimmed);

  if (!decoded || decoded.providerId === "__unknown__") {
    throw new NakamaApiError(errors.invalid, 400);
  }

  const instance = userConfig?.providers.find(
    (entry) => entry.id === decoded.providerId
  );

  if (!instance) {
    throw new NakamaApiError(errors.missingProvider, 400);
  }

  return {
    instance,
    modelId:
      instance.type === "netra"
        ? resolveNetraModelId(decoded.modelId.trim())
        : decoded.modelId.trim(),
  };
}

export function resolveProfileProviderSelection(options: {
  providers: ProviderInstance[];
  defaultProviderId: string | null | undefined;
  profileModel: string | null | undefined;
}): ResolvedProfileProviderSelection | null {
  const { providers, defaultProviderId, profileModel } = options;

  const active = defaultProviderId
    ? providers.find((entry) => entry.id === defaultProviderId)
    : null;

  const fallbackInstance = active ?? providers[0] ?? null;

  if (!fallbackInstance) {
    return null;
  }

  const decoded = decodeStoredModelSelection(profileModel);

  if (decoded && decoded.providerId !== "__unknown__") {
    const explicit = providers.find((entry) => entry.id === decoded.providerId);

    if (explicit) {
      return {
        instance: explicit,
        model: resolveModel(
          explicit.type,
          decoded.modelId,
          explicit.customModels
        ),
      };
    }
  }

  const selectedModel = extractStoredModelId(profileModel);

  if (selectedModel) {
    const matchingProviders = providers.filter((instance) =>
      modelExistsOnInstance(instance, selectedModel)
    );

    const catalogProvider = getModelById(selectedModel)?.provider;

    const preferred =
      (catalogProvider === "openai" &&
      active?.type === "chatgpt" &&
      matchingProviders.some((instance) => instance.id === active.id)
        ? active
        : undefined) ??
      matchingProviders.find((instance) => instance.type === catalogProvider) ??
      (active && matchingProviders.some((instance) => instance.id === active.id)
        ? active
        : undefined) ??
      matchingProviders[0];

    if (preferred) {
      return {
        instance: preferred,
        model: resolveModel(
          preferred.type,
          selectedModel,
          preferred.customModels
        ),
      };
    }
  }

  return {
    instance: fallbackInstance,
    model: resolveDefaultModelForInstance(fallbackInstance),
  };
}

export async function createProviderForProfile(
  db: DatabaseAdapter,
  profileId: string,
  userConfig: UserConfig | null,
  options?: CreateProviderForInstanceOptions
): Promise<ProviderClient | null> {
  if (!userConfig) {
    return null;
  }

  const profile = await db.getProfile(profileId);

  if (!profile) {
    return null;
  }

  const selection = resolveProfileProviderSelection({
    defaultProviderId: userConfig.defaultProviderId,
    profileModel: profile.model,
    providers: userConfig.providers,
  });

  if (!selection) {
    return null;
  }

  return createProviderForInstance(
    selection.instance,
    selection.model,
    process.env,
    options
  );
}
