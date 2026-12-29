import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  apiKeyEnvVarForProvider,
  defaultDiscoveryBaseUrl,
  parseProviderName,
  resolveProvider,
  USER_PROVIDER_NAMES,
} from "./provider-resolution";
import { promptForProviderConfig } from "./provider-setup-prompt";

describe("parseProviderName", () => {
  test("accepts known providers", () => {
    expect(parseProviderName("openai")).toBe("openai");
    expect(parseProviderName("chatgpt")).toBe("chatgpt");
    expect(parseProviderName("Anthropic")).toBe("anthropic");
    expect(parseProviderName(" GEMINI ")).toBe("gemini");
    expect(parseProviderName("openai_compatible")).toBe("openai_compatible");
    expect(parseProviderName("opencode_go")).toBe("opencode_go");
    expect(parseProviderName("command_code")).toBe("command_code");
    expect(parseProviderName("standardcompute")).toBe("standardcompute");
    expect(parseProviderName("api_route")).toBe("api_route");
    expect(parseProviderName("deepseek")).toBe("deepseek");
    expect(parseProviderName("netra")).toBe("netra");
    expect(parseProviderName("doubao")).toBe("doubao");
    expect(parseProviderName("mistral")).toBe("mistral");
    expect(parseProviderName("perplexity")).toBe("perplexity");
    expect(parseProviderName("cerebras")).toBe("cerebras");
    expect(parseProviderName("fireworks")).toBe("fireworks");
    expect(parseProviderName("minimax")).toBe("minimax");
    expect(parseProviderName("minimax_cn")).toBe("minimax_cn");
    expect(parseProviderName("zhipu")).toBe("zhipu");
    expect(parseProviderName("zhipu_cn")).toBe("zhipu_cn");
    expect(parseProviderName("moonshot")).toBe("moonshot");
    expect(parseProviderName("moonshot_cn")).toBe("moonshot_cn");
    expect(parseProviderName("xai")).toBe("xai");
    expect(parseProviderName("groq")).toBe("groq");
    expect(parseProviderName("together")).toBe("together");
    expect(parseProviderName("qwen")).toBe("qwen");
    expect(parseProviderName("qwen_cn")).toBe("qwen_cn");
    expect(parseProviderName("vercel_ai_gateway")).toBe("vercel_ai_gateway");
    expect(parseProviderName("xiaomi")).toBe("xiaomi");
    expect(parseProviderName("meta")).toBe("meta");
  });

  test("rejects unknown values", () => {
    expect(parseProviderName("azure")).toBeNull();
    expect(parseProviderName("")).toBeNull();
  });
});

test("CLI setup keeps an API Route model outside the local catalog", async () => {
  const answers = ["api_route", "test-key", "example/model"];

  const config = await promptForProviderConfig({
    getDefaultModel: () => "gpt-5.4",
    getModelById: (id) =>
      id === "gpt-5.4"
        ? { id, name: "GPT-5.4", provider: "openai" }
        : undefined,
    getModelsForProvider: () => [],
    question: async () => answers.shift()!,
    writeLine: () => {},
  });

  expect(config.providers[0]).toMatchObject({
    apiKey: "test-key",
    customModels: [{ default: true, id: "example/model" }],
    type: "api_route",
  });
});

test("CLI setup keeps the type of a discovery provider", async () => {
  // An empty model ID asks again; the provider and key are not asked twice.
  const answers = ["groq", "test-key", "", "not-listed", "llama-3.3"];

  const config = await promptForProviderConfig({
    discoverModels: async () => [
      { id: "llama-3.3", name: "Llama 3.3", provider: "groq" },
    ],
    getDefaultModel: () => "gpt-5.4",
    getModelById: (id) =>
      id === "gpt-5.4"
        ? { id, name: "GPT-5.4", provider: "openai" }
        : undefined,
    getModelsForProvider: () => [],
    question: async () => answers.shift()!,
    writeLine: () => {},
  });

  expect(answers).toEqual([]);
  expect(config.providers[0]).toMatchObject({
    apiKey: "test-key",
    customModels: [{ default: true, id: "llama-3.3" }],
    type: "groq",
  });
});

test("CLI setup keeps discovered OpenCode Go model metadata", async () => {
  const answers = ["opencode_go", "oc-test", "opencode-go/deepseek-v4.1-flash"];

  const config = await promptForProviderConfig({
    discoverModels: async () => [
      {
        contextWindow: 1_000_000,
        id: "opencode-go/deepseek-v4.1-flash",
        inputPerMillionUsd: 0.15,
        maxOutputTokens: 384_000,
        name: "DeepSeek V4.1 Flash",
        outputPerMillionUsd: 0.6,
        provider: "opencode_go",
        supportsThinking: true,
        supportsVision: true,
      },
    ],
    getDefaultModel: () => "gpt-5.4",
    getModelById: () => undefined,
    getModelsForProvider: () => [],
    question: async () => answers.shift()!,
    writeLine: () => {},
  });

  expect(config.providers[0]).toMatchObject({
    apiKey: "oc-test",
    customModels: [
      {
        contextWindow: 1_000_000,
        default: true,
        id: "opencode-go/deepseek-v4.1-flash",
        inputPerMillionUsd: 0.15,
        maxOutputTokens: 384_000,
        outputPerMillionUsd: 0.6,
        supportsThinking: true,
        supportsVision: true,
      },
    ],
    type: "opencode_go",
  });
});

describe("resolveProvider", () => {
  test("each registered API key selects its provider when it is the only key", () => {
    for (const provider of USER_PROVIDER_NAMES) {
      const envVar = apiKeyEnvVarForProvider(provider);

      if (envVar) {
        expect(resolveProvider({ env: { [envVar]: "test-key" } })).toBe(
          provider
        );
      }
    }
  });

  test("selects API Route when only API_ROUTE_API_KEY is set", () => {
    expect(resolveProvider({ env: { API_ROUTE_API_KEY: "test-key" } })).toBe(
      "api_route"
    );
  });

  test("prefers NAKAMA_PROVIDER over env keys", () => {
    const provider = resolveProvider({
      env: {
        GEMINI_API_KEY: "test-key",
        NAKAMA_PROVIDER: "gemini",
        OPENAI_API_KEY: "sk-test",
      },
    });

    expect(provider).toBe("gemini");
  });

  test("uses configured provider from user config", () => {
    const provider = resolveProvider({
      configuredProvider: "openrouter",
      env: {},
    });

    expect(provider).toBe("openrouter");
  });

  test("uses an API key mounted through a companion file variable", () => {
    const directory = mkdtempSync(join(tmpdir(), "nakama-provider-key-"));
    const keyPath = join(directory, "gemini");
    writeFileSync(keyPath, "mounted-secret\n");

    try {
      expect(
        resolveProvider({
          env: { GEMINI_API_KEY_FILE: keyPath },
        })
      ).toBe("gemini");
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  });

  test("prefers a direct API key over its companion file", () => {
    expect(
      resolveProvider({
        env: {
          GEMINI_API_KEY: "direct-secret",
          GEMINI_API_KEY_FILE: "/missing/secret",
        },
      })
    ).toBe("gemini");
  });

  test("fails when a configured API key file cannot be read", () => {
    expect(() =>
      resolveProvider({
        env: { GEMINI_API_KEY_FILE: "/missing/secret" },
      })
    ).toThrow();
  });

  test("returns null when multiple env API keys are set", () => {
    const provider = resolveProvider({
      env: {
        OPENAI_API_KEY: "sk-test",
        OPENROUTER_API_KEY: "sk-or-test",
      },
    });

    expect(provider).toBeNull();
  });

  test("returns null when provider is not configured", () => {
    expect(resolveProvider({ env: {} })).toBeNull();
  });
});

describe("defaultDiscoveryBaseUrl", () => {
  test("routes each region-split family to its platform URL", () => {
    expect(defaultDiscoveryBaseUrl("minimax")).toBe(
      "https://api.minimax.io/v1"
    );
    expect(defaultDiscoveryBaseUrl("minimax_cn")).toBe(
      "https://api.minimaxi.com/v1"
    );
    expect(defaultDiscoveryBaseUrl("zhipu")).toBe(
      "https://api.z.ai/api/paas/v4"
    );
    expect(defaultDiscoveryBaseUrl("zhipu_cn")).toBe(
      "https://open.bigmodel.cn/api/paas/v4"
    );
    expect(defaultDiscoveryBaseUrl("moonshot")).toBe(
      "https://api.moonshot.ai/v1"
    );
    expect(defaultDiscoveryBaseUrl("moonshot_cn")).toBe(
      "https://api.moonshot.cn/v1"
    );
    expect(defaultDiscoveryBaseUrl("groq")).toBe(
      "https://api.groq.com/openai/v1"
    );
    expect(defaultDiscoveryBaseUrl("command_code")).toBe(
      "https://api.commandcode.ai/provider/v1"
    );
    expect(defaultDiscoveryBaseUrl("standardcompute")).toBe(
      "https://api.stdcmpt.com/v1"
    );
    expect(defaultDiscoveryBaseUrl("api_route")).toBe(
      "https://global.api-route.com/v1"
    );
  });

  test("returns null when the family has no fixed default", () => {
    expect(defaultDiscoveryBaseUrl("openai_compatible")).toBeNull();
    expect(defaultDiscoveryBaseUrl("deepseek")).toBeNull();
  });
});
