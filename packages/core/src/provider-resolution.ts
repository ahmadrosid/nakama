import { readEnvValue } from "./config";
import type { ProviderName } from "./contract";
import { isNakamaCloudBaseUrl } from "./discovery-providers";

export type UserProviderName = ProviderName;

export const USER_PROVIDER_NAMES: readonly UserProviderName[] = [
  "openai",
  "anthropic",
  "openrouter",
  "gemini",
  "deepseek",
  "netra",
  "doubao",
  "mistral",
  "perplexity",
  "cerebras",
  "fireworks",
  "ollama",
  "openai_compatible",
  "opencode_go",
  "command_code",
  "cloudflare",
  "chatgpt",
  "xai_oauth",
  "minimax",
  "minimax_cn",
  "moonshot",
  "moonshot_cn",
  "zhipu",
  "zhipu_cn",
  "xai",
  "groq",
  "cheaper_inference",
  "standardcompute",
  "api_route",
  "together",
  "xiaomi",
  "meta",
  "qwen",
  "qwen_cn",
  "vercel_ai_gateway",
] as const;

export {
  defaultDiscoveryBaseUrl,
  isDiscoveryModelProvider,
} from "./discovery-providers";

export function parseProviderName(
  value: string | undefined
): UserProviderName | null {
  const normalized = value?.trim().toLowerCase();

  if (
    normalized === "openai" ||
    normalized === "anthropic" ||
    normalized === "openrouter" ||
    normalized === "gemini" ||
    normalized === "deepseek" ||
    normalized === "netra" ||
    normalized === "doubao" ||
    normalized === "mistral" ||
    normalized === "perplexity" ||
    normalized === "cerebras" ||
    normalized === "fireworks" ||
    normalized === "ollama" ||
    normalized === "openai_compatible" ||
    normalized === "opencode_go" ||
    normalized === "command_code" ||
    normalized === "cloudflare" ||
    normalized === "chatgpt" ||
    normalized === "xai_oauth" ||
    normalized === "minimax" ||
    normalized === "minimax_cn" ||
    normalized === "moonshot" ||
    normalized === "moonshot_cn" ||
    normalized === "zhipu" ||
    normalized === "zhipu_cn" ||
    normalized === "xai" ||
    normalized === "groq" ||
    normalized === "cheaper_inference" ||
    normalized === "standardcompute" ||
    normalized === "api_route" ||
    normalized === "together" ||
    normalized === "xiaomi" ||
    normalized === "meta" ||
    normalized === "qwen" ||
    normalized === "qwen_cn" ||
    normalized === "vercel_ai_gateway" ||
    normalized === "nakama_cloud"
  ) {
    return normalized;
  }

  return null;
}

export function apiKeyEnvVarForProvider(
  provider: UserProviderName,
  baseUrl?: string | null
): string | null {
  // NETRA_API_KEY is a Netra key: it must not replace a token pack's own key.
  if (provider === "netra" && isNakamaCloudBaseUrl(baseUrl)) {
    return null;
  }

  switch (provider) {
    case "openai":
      return "OPENAI_API_KEY";
    case "anthropic":
      return "ANTHROPIC_API_KEY";
    case "gemini":
      return "GEMINI_API_KEY";
    case "deepseek":
      return "DEEPSEEK_API_KEY";
    case "netra":
      return "NETRA_API_KEY";
    case "doubao":
      return "DOUBAO_API_KEY";
    case "mistral":
      return "MISTRAL_API_KEY";
    case "perplexity":
      return "PERPLEXITY_API_KEY";
    case "cerebras":
      return "CEREBRAS_API_KEY";
    case "fireworks":
      return "FIREWORKS_API_KEY";
    case "ollama":
      return "OLLAMA_API_KEY";
    case "openrouter":
      return "OPENROUTER_API_KEY";
    case "openai_compatible":
      return "OPENAI_COMPATIBLE_API_KEY";
    case "opencode_go":
      return "OPENCODE_GO_API_KEY";
    case "command_code":
      return "CMD_API_KEY";
    case "cloudflare":
      return "CLOUDFLARE_API_KEY";
    case "xai_oauth":
    case "chatgpt":
    // Signs in with the computer's device key, not an API key.
    case "nakama_cloud":
      return null;
    case "minimax":
      return "MINIMAX_API_KEY";
    case "minimax_cn":
      return "MINIMAX_CN_API_KEY";
    case "moonshot":
      return "MOONSHOT_API_KEY";
    case "moonshot_cn":
      return "MOONSHOT_CN_API_KEY";
    case "zhipu":
      return "ZHIPU_API_KEY";
    case "zhipu_cn":
      return "ZHIPU_CN_API_KEY";
    case "xai":
      return "XAI_API_KEY";
    case "groq":
      return "GROQ_API_KEY";
    case "cheaper_inference":
      return "CHEAPER_INFERENCE_API_KEY";
    case "standardcompute":
      return "STANDARDCOMPUTE_API_KEY";
    case "api_route":
      return "API_ROUTE_API_KEY";
    case "together":
      return "TOGETHER_API_KEY";
    case "xiaomi":
      return "XIAOMI_API_KEY";
    case "meta":
      return "META_API_KEY";
    case "qwen":
      return "QWEN_API_KEY";
    case "qwen_cn":
      return "QWEN_CN_API_KEY";
    case "vercel_ai_gateway":
      return "VERCEL_AI_GATEWAY_API_KEY";
  }
}

export interface ResolveProviderOptions {
  configuredProvider?: string | undefined;
  env?: Record<string, string | undefined>;
}

export function resolveProvider(
  options: ResolveProviderOptions = {}
): UserProviderName | null {
  const env = options.env ?? process.env;

  const explicitEnvProvider = parseProviderName(
    readEnvValue(env, "NAKAMA_PROVIDER")
  );

  if (explicitEnvProvider) {
    return explicitEnvProvider;
  }

  const explicitConfiguredProvider = parseProviderName(
    options.configuredProvider
  );

  if (explicitConfiguredProvider) {
    return explicitConfiguredProvider;
  }

  const providersWithEnvKeys = USER_PROVIDER_NAMES.filter((provider) => {
    const envVar = apiKeyEnvVarForProvider(provider);

    return envVar && readEnvValue(env, envVar);
  });

  const [onlyProvider] = providersWithEnvKeys;

  if (providersWithEnvKeys.length === 1 && onlyProvider) {
    return onlyProvider;
  }

  return null;
}
