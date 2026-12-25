import type { ProviderName } from "./contract";

/** Display name of each built-in provider type. */
export const BUILTIN_PROVIDER_LABELS: Record<
  Exclude<ProviderName, "openai_compatible">,
  string
> = {
  anthropic: "Anthropic",
  api_route: "API Route",
  cerebras: "Cerebras",
  chatgpt: "ChatGPT (Plus/Pro)",
  cheaper_inference: "Cheaper Inference",
  cloudflare: "Cloudflare Worker AI",
  command_code: "Command Code",
  deepseek: "DeepSeek",
  doubao: "Doubao (Volcengine)",
  fireworks: "Fireworks",
  gemini: "Gemini",
  groq: "Groq",
  meta: "Meta Model API",
  minimax: "MiniMax",
  minimax_cn: "MiniMax (CN)",
  mistral: "Mistral",
  moonshot: "Moonshot Kimi",
  moonshot_cn: "Moonshot Kimi (CN)",
  nakama_cloud: "Nakama Cloud",
  netra: "Netra Runtime",
  ollama: "Ollama",
  openai: "OpenAI",
  opencode_go: "OpenCode Go",
  openrouter: "OpenRouter",
  perplexity: "Perplexity Sonar",
  qwen: "Qwen (DashScope)",
  qwen_cn: "Qwen (DashScope CN)",
  standardcompute: "Standard Compute",
  together: "Together AI",
  vercel_ai_gateway: "Vercel AI Gateway",
  xai: "xAI Grok",
  xai_oauth: "Grok (SuperGrok / Premium+)",
  xiaomi: "Xiaomi MiMo",
  zhipu: "GLM (Z.ai)",
  zhipu_cn: "GLM (CN)",
};

export function formatConfiguredProviderLabel(
  provider: ProviderName | null | undefined,
  displayName?: string | null
): string {
  if (!provider) {
    return "Provider";
  }

  if (provider === "openai_compatible") {
    const trimmed = displayName?.trim();

    return trimmed || "Custom provider";
  }

  return BUILTIN_PROVIDER_LABELS[provider];
}
