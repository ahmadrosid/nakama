import { describe, expect, spyOn, test } from "bun:test";
import { createInMemoryDatabaseAdapter } from "@nakama/db";
import { asTestFetch, stubDnsLookup } from "../providers/test-helpers";
import { setupTestConfigDir } from "../test-config-dir";
import { AgentService } from "./agent-service";

describe("OpenCode Go model discovery", () => {
  setupTestConfigDir("nakama-opencode-go-discovery-");

  test("discovers OpenCode Go chat models with prefixed ids", async () => {
    using _dns = stubDnsLookup();
    const seen: Array<{ auth: string | null; url: string }> = [];

    using fetchMock = spyOn(globalThis, "fetch").mockImplementation(
      asTestFetch((input, init?) => {
        const request = new Request(input, init);

        seen.push({
          auth: request.headers.get("authorization"),
          url: request.url,
        });

        return Promise.resolve(
          Response.json({
            data: [
              {
                capabilities: { reasoning: { supported: true } },
                cost: {
                  text: {
                    input: { cache: { read: 0.003 }, price: 0.15 },
                    output: { price: 0.6 },
                  },
                },
                id: "deepseek-v4.1-flash",
                limit: { context: 1_000_000, output: 384_000 },
                modalities: { input: ["text", "image/png"] },
                name: "DeepSeek V4.1 Flash",
                type: "chat",
              },
              {
                id: "grok-4.7",
                name: "Grok 4.7",
                type: "chat",
              },
              {
                id: "text-embedding-3-small",
                name: "Embedding",
                type: "embedding",
              },
            ],
          })
        );
      })
    );

    const service = new AgentService(
      null,
      null,
      createInMemoryDatabaseAdapter()
    );

    const direct = await service.discoverModels({
      apiKey: "oc-test",
      provider: "opencode_go",
    });

    expect(direct.provider).toBe("opencode_go");
    expect(direct.customModels?.map((model) => model.id)).toEqual([
      "opencode-go/deepseek-v4.1-flash",
      "opencode-go/grok-4.7",
    ]);
    expect(direct.customModels?.[0]).toMatchObject({
      contextWindow: 1_000_000,
      inputPerMillionUsd: 0.15,
      maxOutputTokens: 384_000,
      outputPerMillionUsd: 0.6,
      supportsThinking: true,
      supportsVision: true,
    });
    expect(direct.models.map((model) => model.id)).toEqual([
      "opencode-go/deepseek-v4.1-flash",
      "opencode-go/grok-4.7",
    ]);

    const created = await service.createProvider({
      model: "opencode-go/deepseek-v4.1-flash",
      type: "opencode_go",
    });

    const saved = await service.discoverModelsForProvider(created.provider.id, {
      apiKey: "oc-test",
    });

    expect(saved.customModels?.map((model) => model.id)).toEqual([
      "opencode-go/deepseek-v4.1-flash",
      "opencode-go/grok-4.7",
    ]);
    expect(seen).toEqual([
      {
        auth: "Bearer oc-test",
        url: "https://opencode.ai/inference/go/v1/models",
      },
      {
        auth: "Bearer oc-test",
        url: "https://opencode.ai/inference/go/v1/models",
      },
    ]);
    expect(fetchMock).toHaveBeenCalled();
  });
});
