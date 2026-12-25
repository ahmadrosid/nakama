import { describe, expect, test } from "bun:test";
import { CLOUDFLARE_API_ROOT } from "./cloudflare-provider-config";
import type { ProviderModelOption } from "./contract";
import { promptForProviderConfig } from "./provider-setup-prompt";

function scriptedPrompt(answers: string[]) {
  const remaining = [...answers];

  return {
    getDefaultModel: () => "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    getModelById: () => undefined,
    getModelsForProvider: () => [],
    question: async () => remaining.shift() ?? "",
    writeLine: () => {},
  };
}

describe("promptForProviderConfig", () => {
  test("saves a discovered Netra model with its exact ID", async () => {
    const config = await promptForProviderConfig({
      ...scriptedPrompt(["netra", "test-key"]),
      discoverModels: async () => [
        {
          id: "deepseek/deepseek-v4.1-flash",
          name: "DeepSeek V4.1 Flash",
          provider: "netra",
          supportsThinking: true,
          supportsVision: false,
        },
      ],
    });

    expect(config.providers[0]?.type).toBe("netra");
    expect(config.providers[0]?.customModels).toEqual([
      {
        default: true,
        id: "deepseek/deepseek-v4.1-flash",
        supportsThinking: true,
        supportsVision: false,
      },
    ]);
  });
  test("accepts an exact Netra model ID when discovery fails", async () => {
    const config = await promptForProviderConfig({
      ...scriptedPrompt(["netra", "test-key", "deepseek/deepseek-v4.1-flash"]),
      discoverModels: async () => {
        throw new Error("offline");
      },
    });

    expect(config.providers[0]?.customModels?.[0]?.id).toBe(
      "deepseek/deepseek-v4.1-flash"
    );
  });

  test("saves a Cloudflare account ID as the instance base URL", async () => {
    const config = await promptForProviderConfig(
      scriptedPrompt(["cloudflare", "test-key", "abc123", ""])
    );

    expect(config.providers[0]?.type).toBe("cloudflare");
    expect(config.providers[0]?.apiKey).toBe("test-key");
    expect(config.providers[0]?.baseUrl).toBe(
      `${CLOUDFLARE_API_ROOT}/abc123/ai/v1`
    );
  });

  test("stores wireApi when the custom endpoint answers responses", async () => {
    const answers = [
      "openai_compatible",
      "Responses Only",
      "https://endpoint.test/v1",
      "",
      "responses",
      "demo-thinker",
    ];

    const config = await promptForProviderConfig(scriptedPrompt(answers));

    expect(config.providers[0]?.wireApi).toBe("responses");

    const chat = await promptForProviderConfig(
      scriptedPrompt(answers.map((a) => (a === "responses" ? "" : a)))
    );

    expect(chat.providers[0]?.wireApi).toBeUndefined();
  });

  test("accepts a pasted Workers AI URL for Cloudflare", async () => {
    const config = await promptForProviderConfig(
      scriptedPrompt([
        "cloudflare",
        "test-key",
        "https://api.cloudflare.com/client/v4/accounts/acct/ai/v1",
        "",
      ])
    );

    expect(config.providers[0]?.baseUrl).toBe(
      `${CLOUDFLARE_API_ROOT}/acct/ai/v1`
    );
  });

  describe("a model picked from the catalog", () => {
    const catalog: ProviderModelOption[] = [
      { default: true, id: "luna", name: "Luna", provider: "openai" },
      { id: "sol", name: "Sol", provider: "openai", supportsVision: true },
      { default: true, id: "plus", name: "Plus", provider: "qwen" },
      { id: "max", name: "Max", provider: "qwen" },
      { default: true, id: "plus", name: "Plus", provider: "qwen_cn" },
      { id: "max", name: "Max", provider: "qwen_cn" },
      { id: "maker/model", name: "Model", provider: "vercel_ai_gateway" },
    ];

    async function pick(provider: string, model: string) {
      const getModelsForProvider = (id: string) =>
        catalog.filter((entry) => entry.provider === id);

      const config = await promptForProviderConfig({
        ...scriptedPrompt([provider, "test-key", model]),
        getDefaultModel: (id) =>
          getModelsForProvider(id).find((entry) => entry.default)?.id ?? "luna",
        getModelById: (id) => catalog.find((entry) => entry.id === id),
        getModelsForProvider,
      });

      return config.providers[0];
    }

    test.each(["sol", "2"])("becomes the default (%s)", async (answer) => {
      expect((await pick("openai", answer))?.customModels).toEqual([
        { id: "luna", name: "Luna" },
        { default: true, id: "sol", name: "Sol", supportsVision: true },
      ]);
    });

    test("is kept when another provider has the same model ID", async () => {
      expect(await pick("qwen_cn", "max")).toMatchObject({
        customModels: [{ id: "plus" }, { default: true, id: "max" }],
        type: "qwen_cn",
      });
      expect(await pick("openrouter", "maker/model")).toMatchObject({
        customModels: [{ default: true, id: "maker/model" }],
        type: "openrouter",
      });
    });

    test("saves no list for an empty answer", async () => {
      const openai = await pick("openai", "");
      const openrouter = await pick("openrouter", "");

      expect(openai?.customModels).toBeUndefined();
      expect(openrouter?.customModels).toBeUndefined();
      expect(openrouter?.type).toBe("openrouter");
    });
  });
});
