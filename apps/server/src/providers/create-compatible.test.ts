import { afterEach, describe, expect, test } from "bun:test";
import type { ProviderInstance } from "@nakama/core";
import { createProviderForInstance } from "./create";
import {
  asTestFetch,
  serveChatCompletions,
  streamFromChunks,
} from "./test-helpers";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("compatible provider routing", () => {
  test("allows Netra V4.1, a model added by hand and retired selections", () => {
    const instance: ProviderInstance = {
      apiKey: "test-key",
      createdAt: "2026-10-05T00:00:00.000Z",
      customModels: [
        { id: "deepseek/deepseek-v4.1-flash" },
        { id: "hand-added-model" },
      ],
      id: "netra-1",
      label: "Netra Runtime",
      type: "netra",
    };

    for (const model of [
      "deepseek/deepseek-v4.1-flash",
      "deepseek/deepseek-v4-flash-0731",
    ]) {
      expect(createProviderForInstance(instance, model)?.name).toBe("netra");
    }
  });

  test.each([
    ["nk_code_test", "https://api.withnakama.com/v1"],
    ["sk_live_test", "https://api.netraruntime.com/v1"],
  ])("sends a %s key only to its own service", async (apiKey, baseUrl) => {
    const urls = new Set<string>();
    globalThis.fetch = asTestFetch(async (url) => {
      urls.add(String(url));

      return String(url).endsWith("/models")
        ? Response.json({ data: [{ id: "deepseek/deepseek-v4.1-flash" }] })
        : Response.json({ choices: [{ message: { content: "ok" } }] });
    });

    const client = createProviderForInstance(
      {
        apiKey,
        createdAt: "2026-12-26T00:00:00.000Z",
        customModels: [{ id: "deepseek/deepseek-v4.1-flash" }],
        id: "netra-1",
        label: "Nakama Tokens",
        type: "netra",
      },
      "deepseek/deepseek-v4.1-flash"
    );

    await client?.generateChat({
      messages: [{ content: "hi", role: "user" }],
      system: "",
    });

    expect([...urls].sort()).toEqual([
      `${baseUrl}/chat/completions`,
      `${baseUrl}/models`,
    ]);
  });

  test.each([
    ["key-reported", undefined, 131_072, 32_000],
    ["key-reported-small", undefined, 8192, 8192],
    ["key-saved-large", 131_072, 131_072, 131_072],
    ["key-saved", 4096, 131_072, 4096],
    ["key-unknown", undefined, null, 32_000],
  ])(
    "Netra asks for an output limit (%s)",
    async (apiKey, limit, reported, sent) => {
      let maxTokens: unknown;
      globalThis.fetch = asTestFetch(async (url, init) => {
        if (String(url).endsWith("/models")) {
          return Response.json({
            data: [
              {
                id: "deepseek/deepseek-v4.1-flash",
                top_provider: { max_completion_tokens: reported },
              },
            ],
          });
        }

        maxTokens = JSON.parse(String(init?.body)).max_tokens;

        return new Response(
          streamFromChunks([
            'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n',
            "data: [DONE]\n\n",
          ]),
          { headers: { "Content-Type": "text/event-stream" } }
        );
      });

      const client = createProviderForInstance(
        {
          apiKey,
          createdAt: "2026-10-05T00:00:00.000Z",
          customModels: [
            { id: "deepseek/deepseek-v4.1-flash", maxOutputTokens: limit },
          ],
          id: "netra-1",
          label: "Netra Runtime",
          type: "netra",
        },
        "deepseek/deepseek-v4.1-flash"
      );

      await client!.streamChat(
        { messages: [{ content: "Hi", role: "user" }], system: "" },
        { onChunk: () => {} }
      );
      expect(maxTokens).toBe(sent);
    }
  );

  test("routes xiaomi instances to the configured base URL with auth", async () => {
    const { mock, seen } = serveChatCompletions();

    try {
      const instance: ProviderInstance = {
        apiKey: "test-key",
        baseUrl: `http://127.0.0.1:${mock.port}/v1`,
        createdAt: new Date().toISOString(),
        id: "inst_xiaomi",
        label: "Xiaomi MiMo",
        type: "xiaomi",
      };

      const client = createProviderForInstance(instance, "mimo-v2.5-pro");

      expect(client).not.toBeNull();
      expect(client?.name).toBe("xiaomi");

      const result = await client!.generateChat({
        messages: [{ content: "ping", role: "user" }],
        providerOptions: { thinking: { effort: "high", enabled: true } },
        system: "",
      });

      expect(result.content).toBe("ok");
      expect(seen.path).toBe("/v1/chat/completions");
      expect(seen.auth).toBe("Bearer test-key");
      expect(seen.body.model).toBe("mimo-v2.5-pro");
      expect(seen.body.thinking).toEqual({ type: "enabled" });

      await client!.generateChat({
        messages: [{ content: "ping", role: "user" }],
        system: "",
      });
      expect(seen.body.thinking).toEqual({ type: "disabled" });
    } finally {
      mock.stop(true);
    }
  });
});
