import {
  findCustomModel,
  type ProviderInstance,
  type ProviderName,
} from "@nakama/core";
import { DISCOVERY_MODEL_PROVIDERS } from "@nakama/core/discovery-providers";
import {
  getModelById,
  getModelsForProvider,
  IMAGE_GENERATION_MODEL_ID,
} from "./models";

export interface ModelPricing {
  /**
   * USD per 1M input tokens served from the provider's prompt cache. Falls back
   * to the full input rate when a model does not publish one.
   */
  cachedInputPerMillionUsd?: number;
  /** USD per 1M input tokens */
  inputPerMillionUsd: number;
  /** USD per 1M output tokens */
  outputPerMillionUsd: number;
}

const DEFAULT_PRICING: ModelPricing = {
  inputPerMillionUsd: 1,
  outputPerMillionUsd: 3,
};

/**
 * Token-shaped pricing bridge for Images API models.
 * gpt-image-2: text input $5/MTok, image output $30/MTok (OpenAI list pricing).
 * Image-input rates are unused for v1 generate-only calls.
 */
const IMAGE_GENERATION_PRICING = new Map<string, ModelPricing>([
  [
    IMAGE_GENERATION_MODEL_ID,
    {
      inputPerMillionUsd: 5,
      outputPerMillionUsd: 30,
    },
  ],
]);

export interface PricingContext {
  provider?: ProviderName | null;
  providerInstance?: ProviderInstance | null;
}

function getCustomModelPricing(
  modelId: string,
  context: PricingContext
): ModelPricing | null {
  const entry = findCustomModel(
    context.providerInstance?.customModels,
    modelId
  );

  if (
    entry?.inputPerMillionUsd !== undefined &&
    entry.outputPerMillionUsd !== undefined
  ) {
    const pricing: ModelPricing = {
      inputPerMillionUsd: entry.inputPerMillionUsd,
      outputPerMillionUsd: entry.outputPerMillionUsd,
    };

    if (entry.cachedInputPerMillionUsd !== undefined) {
      pricing.cachedInputPerMillionUsd = entry.cachedInputPerMillionUsd;
    }

    return pricing;
  }

  return null;
}

/**
 * Providers whose rates only ever come from what the user typed in. Discovery
 * providers belong here by construction: their catalogs are fetched from the
 * platform at runtime, so there is never a bundled entry to price against and
 * DEFAULT_PRICING would be a guess presented as a rate.
 */
const USER_PRICED_PROVIDERS = new Set<ProviderName>([
  ...DISCOVERY_MODEL_PROVIDERS,
  "cerebras",
  "fireworks",
  "ollama",
  "openrouter",
  "netra",
]);

function isUserPriced(context: PricingContext): boolean {
  const provider = context.provider ?? context.providerInstance?.type ?? null;

  // A saved Cloudflare or OpenCode Go list replaces the catalog and carries
  // the rates the endpoint published; without one, the built-in catalog prices
  // apply.
  if (provider === "cloudflare" || provider === "opencode_go") {
    return Boolean(context.providerInstance?.customModels?.length);
  }

  return provider !== null && USER_PRICED_PROVIDERS.has(provider);
}

/**
 * Rates somebody actually published for this model: the image table, the
 * catalog entry, or what the user typed for a custom model. Null when the only
 * number available would be DEFAULT_PRICING, so a caller that shows money to a
 * user can tell a real rate from a house guess.
 */
export function getExplicitModelPricing(
  modelId: string,
  context: PricingContext = {}
): ModelPricing | null {
  const imagePricing = IMAGE_GENERATION_PRICING.get(modelId) ?? null;
  const provider = context.provider ?? context.providerInstance?.type;

  if (isUserPriced(context)) {
    const custom = getCustomModelPricing(modelId, context);

    // A saved Cloudflare or OpenCode Go entry without rates falls through to
    // the catalog, so a built-in id keeps its published price.
    if (custom || (provider !== "cloudflare" && provider !== "opencode_go")) {
      // A gateway serving gpt-image-2 under that exact id bills its own rates,
      // not OpenAI's list price.
      return custom ?? imagePricing;
    }
  }

  if (imagePricing) {
    return imagePricing;
  }

  const catalog = provider
    ? getModelsForProvider(provider).find((model) => model.id === modelId)
    : getModelById(modelId);

  if (
    catalog?.inputPerMillionUsd != null &&
    catalog.outputPerMillionUsd != null
  ) {
    return {
      inputPerMillionUsd: catalog.inputPerMillionUsd,
      outputPerMillionUsd: catalog.outputPerMillionUsd,
    };
  }

  return null;
}

export function getModelPricing(
  modelId: string,
  context: PricingContext = {}
): ModelPricing | null {
  const explicit = getExplicitModelPricing(modelId, context);

  if (explicit) {
    return explicit;
  }

  return isUserPriced(context) ? null : DEFAULT_PRICING;
}

export function estimateUsageCostUsd(
  modelId: string,
  inputTokens: number,
  outputTokens: number,
  context: PricingContext = {},
  cachedInputTokens = 0
): number {
  const pricing = getModelPricing(modelId, context);

  if (!pricing) {
    return 0;
  }

  // A provider reporting more cached than total input would otherwise price
  // the remainder negatively.
  const cached = Math.min(Math.max(cachedInputTokens, 0), inputTokens);
  const fresh = inputTokens - cached;

  const cachedRate =
    pricing.cachedInputPerMillionUsd ?? pricing.inputPerMillionUsd;

  const inputCost = (fresh / 1_000_000) * pricing.inputPerMillionUsd;
  const cachedCost = (cached / 1_000_000) * cachedRate;
  const outputCost = (outputTokens / 1_000_000) * pricing.outputPerMillionUsd;

  return inputCost + cachedCost + outputCost;
}

export function hasCatalogPricing(
  modelId: string,
  context: PricingContext = {}
): boolean {
  return getModelPricing(modelId, context) !== null;
}

export function isCostEstimated(
  provider: ProviderName | null,
  modelId: string | null,
  providerInstance: ProviderInstance | null | undefined
): boolean {
  if (!(provider && modelId)) {
    return false;
  }

  return hasCatalogPricing(modelId, { provider, providerInstance });
}
