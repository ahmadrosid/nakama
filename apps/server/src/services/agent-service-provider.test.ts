import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type {
  ChatCompletionResult,
  ProviderClient,
  ProviderInstance,
} from "@nakama/core";
import { NETRA_AGENT_MODEL_ID } from "@nakama/core/discovery-providers";
import {
  createInMemoryDatabaseAdapter,
  mergeWorkspaceSettings,
} from "@nakama/db";
import { clearChatgptRefreshes } from "../providers/chatgpt/oauth";
import { asTestFetch, stubDnsLookup } from "../providers/test-helpers";
import { setupTestConfigDir } from "../test-config-dir";
import { AgentService } from "./agent-service";
import { createDefaultProfile } from "./agent-service-test-fixtures";
import { LlmUsageTracker } from "./llm-usage-tracker";
import { ManagedSecrets } from "./managed-secrets";

const ORG_ID = "org_test";

interface AgentServiceHarnessAccess {
  createHarness(options: {
    orgId: string;
    provider: ProviderClient;
    providerInstance: ProviderInstance;
    modelId: string;
    thinking: { enabled: boolean; effort: "medium" };
  }): { provider: ProviderClient };
}

function privateServiceAccess<T>(service: AgentService): T {
  // SAFETY: Tests use named interfaces for private service members.
  return Object.create(service) as T;
}

test("rejects a Netra provider when the model endpoint rejects its API key", async () => {
  const configDir = await mkdtemp(path.join(tmpdir(), "nakama-netra-secret-"));
  process.env.NAKAMA_CONFIG_DIR = configDir;

  using fetchMock = spyOn(globalThis, "fetch").mockImplementation(
    asTestFetch(async () => new Response("invalid key", { status: 401 }))
  );

  try {
    const db = createInMemoryDatabaseAdapter();

    const service = new AgentService(
      null,
      null,
      db,
      undefined,
      new ManagedSecrets(db, Buffer.alloc(32, 1).toString("base64"))
    );

    const created = await service.createProvider({
      model: NETRA_AGENT_MODEL_ID,
      type: "netra",
    });

    await expect(
      service.setProviderSecret(created.provider.id, "invalid-key")
    ).rejects.toMatchObject({ status: 400 });
    expect(fetchMock).toHaveBeenCalled();
  } finally {
    delete process.env.NAKAMA_CONFIG_DIR;
    await rm(configDir, { force: true, recursive: true });
  }
});

test("discovers the supported Netra model without a custom base URL", async () => {
  using _dns = stubDnsLookup();

  using fetchMock = spyOn(globalThis, "fetch").mockImplementation(
    asTestFetch(async () =>
      Response.json({ data: [{ id: NETRA_AGENT_MODEL_ID }] })
    )
  );

  const service = new AgentService(null, null, createInMemoryDatabaseAdapter());

  const result = await service.discoverModels({
    apiKey: "test-key",
    provider: "netra",
  });

  expect(result.provider).toBe("netra");
  expect(result.models.map((model) => model.id)).toEqual([
    NETRA_AGENT_MODEL_ID,
  ]);
  expect(fetchMock).toHaveBeenCalled();
});

describe("discoverModelsForProvider", () => {
  setupTestConfigDir("nakama-discovery-provider-");

  test("uses the provider default base URL for discovery providers", async () => {
    using _dns = stubDnsLookup();
    let seenUrl = "";

    using fetchMock = spyOn(globalThis, "fetch").mockImplementation(
      asTestFetch((input, init?) => {
        seenUrl = new Request(input, init).url;

        return Promise.resolve(
          Response.json({
            data: [
              {
                created: 1,
                id: "claude-sonnet-4-6",
                name: "Claude Sonnet 4.6",
                object: "model",
                owned_by: "command-code",
              },
              {
                created: 1,
                id: "deepseek/deepseek-v4.1-flash",
                name: "DeepSeek V4.1 Flash",
                object: "model",
                owned_by: "command-code",
              },
            ],
            object: "list",
          })
        );
      })
    );

    const service = new AgentService(
      null,
      null,
      createInMemoryDatabaseAdapter()
    );

    const created = await service.createProvider({
      model: "claude-sonnet-4-6",
      type: "command_code",
    });

    const result = await service.discoverModelsForProvider(created.provider.id);

    expect(seenUrl).toBe("https://api.commandcode.ai/provider/v1/models");
    expect(result.customModels).toEqual([
      expect.objectContaining({
        id: "claude-sonnet-4-6",
        supportsVision: true,
      }),
      expect.objectContaining({
        id: "deepseek/deepseek-v4.1-flash",
        supportsVision: false,
      }),
    ]);
    expect(fetchMock).toHaveBeenCalled();
  });
});

describe("AgentService usage pricing context", () => {
  setupTestConfigDir("nakama-usage-context-");

  test("retains each harness's rates when another provider completes during a stream", async () => {
    const db = createInMemoryDatabaseAdapter();
    const tracker = new LlmUsageTracker(db);

    const service = new AgentService(null, null, db, tracker);

    // SAFETY: The test builds the harness with the options shown below.
    const createHarness =
      privateServiceAccess<AgentServiceHarnessAccess>(
        service
      ).createHarness.bind(service);

    const result: ChatCompletionResult = {
      assistantMessage: { content: "ok", role: "assistant" },
      content: "ok",
      toolCalls: [],
      usage: {
        inputTokens: 100_000,
        outputTokens: 20_000,
        totalTokens: 120_000,
      },
    };

    const stream = Promise.withResolvers<ChatCompletionResult>();

    const provider: ProviderClient = {
      generateChat: () => Promise.resolve(result),
      generateText: () => Promise.resolve({ content: "unused" }),
      name: "openai",
      streamChat: () => stream.promise,
    };

    const options = {
      modelId: "gpt-5.5",
      orgId: ORG_ID,
      provider,
      providerInstance: {
        apiKey: "test",
        createdAt: "2026-01-01T00:00:00.000Z",
        id: "api",
        label: "API",
        type: "openai" as const,
      },
      thinking: { effort: "medium" as const, enabled: false },
    };

    const api = createHarness.call(service, options).provider;

    const input = {
      messages: [{ content: "hi", role: "user" as const }],
      system: "s",
    };

    const pending = api.streamChat(input, { onChunk: () => undefined });

    const subscription = createHarness.call(service, {
      ...options,
      providerInstance: {
        ...options.providerInstance,
        id: "subscription",
        type: "chatgpt",
      },
    }).provider;

    expect((await subscription.generateChat(input)).usage?.costUsd).toBe(0);
    stream.resolve(result);
    expect((await pending).usage?.costUsd).toBeCloseTo(1.1);
    // Cached harnesses keep their own rates after another harness is built.
    expect((await api.generateChat(input)).usage?.costUsd).toBeCloseTo(1.1);
    expect((await tracker.getStats(ORG_ID)).estimatedCostUsd).toBeCloseTo(2.2);
    expect((await tracker.getStats(ORG_ID)).requestCount).toBe(3);
  });

  test("prices OpenAI image parsing independently of a DeepSeek primary", async () => {
    const db = createInMemoryDatabaseAdapter();

    const profile = {
      ...createDefaultProfile(),
      model: "primary::deepseek-v4-flash",
    };

    await db.upsertProfile(profile);
    const tracker = new LlmUsageTracker(db);

    const service = new AgentService(
      {
        defaultProviderId: "primary",
        providers: [
          {
            apiKey: "test",
            createdAt: profile.createdAt,
            id: "primary",
            label: "Primary",
            type: "deepseek",
          },
          {
            apiKey: "test",
            createdAt: profile.createdAt,
            id: "vision",
            label: "Vision",
            type: "openai",
          },
        ],
        visionModel: "vision::gpt-4o-mini",
      },
      null,
      db,
      tracker
    );

    using fetchMock = spyOn(globalThis, "fetch").mockImplementation(
      asTestFetch(async (...args: Parameters<typeof fetch>) => {
        const init = args[1];
        const body = JSON.parse(String(init?.body));

        if (body.model === "gpt-4o-mini") {
          return Response.json({
            choices: [{ message: { content: "A small image." } }],
            usage: { completion_tokens: 20_000, prompt_tokens: 100_000 },
          });
        }

        expect(body.model).toBe("deepseek-v4-flash");

        return Response.json({
          choices: [{ message: { content: "ok" } }],
          usage: { completion_tokens: 20_000, prompt_tokens: 100_000 },
        });
      })
    );

    const id = await service.createSession(ORG_ID, "web", profile.id);
    const session = await service.sessions.get(id, ORG_ID);
    await session!.send({
      images: [{ data: "aGVsbG8=", mediaType: "image/png" }],
      message: "Describe the image",
    });
    const byModel = await tracker.getStatsByModel(ORG_ID);
    expect(
      byModel.find((row) => row.modelId === "gpt-4o-mini")?.estimatedCostUsd
    ).toBeCloseTo(0.027, 6);
    expect(
      byModel.find((row) => row.modelId === "deepseek-v4-flash")
        ?.estimatedCostUsd
    ).toBeCloseTo(0.054, 6);
    expect((await tracker.getStats(ORG_ID)).estimatedCostUsd).toBeCloseTo(
      0.081,
      6
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("AgentService model list", () => {
  setupTestConfigDir("nakama-chatgpt-plan-");

  test("reports the plan of a connected ChatGPT account", async () => {
    const claims = Buffer.from(
      JSON.stringify({
        "https://api.openai.com/auth": { chatgpt_plan_type: "free" },
      })
    ).toString("base64url");

    const service = new AgentService(
      {
        defaultProviderId: "chatgpt",
        providers: [
          {
            apiKey: "",
            chatgptAccessToken: `h.${claims}.s`,
            chatgptAccountId: "acct_1",
            chatgptRefreshToken: "refresh",
            chatgptTokenExpiresAt: "2099-01-01T00:00:00.000Z",
            createdAt: "2026-01-01T00:00:00.000Z",
            id: "chatgpt",
            label: "ChatGPT",
            type: "chatgpt",
          },
        ],
      },
      null,
      createInMemoryDatabaseAdapter()
    );

    const { providers } = await service.getModels();

    expect(providers).toMatchObject([
      { chatgptPlanType: "free", id: "chatgpt" },
    ]);
  });
});

describe("ChatGPT model discovery", () => {
  setupTestConfigDir("nakama-chatgpt-discovery-");
  afterEach(clearChatgptRefreshes);

  test("a discovery that starts while another saves new tokens uses them", async () => {
    const claims = Buffer.from(
      JSON.stringify({
        "https://api.openai.com/auth": { chatgpt_account_id: "acct_1" },
      })
    ).toString("base64url");

    const spent = new Set<string>();
    let refreshRequests = 0;

    using _fetch = spyOn(globalThis, "fetch").mockImplementation(
      asTestFetch((input, init?) => {
        if (!String(input).includes("/oauth/token")) {
          return Promise.resolve(
            Response.json({
              models: [{ display_name: "GPT-6.1 Sol", slug: "gpt-6.1-sol" }],
            })
          );
        }

        refreshRequests++;

        const token = new URLSearchParams(String(init?.body)).get(
          "refresh_token"
        );

        // A refresh token works once.
        if (!token || spent.has(token)) {
          return Promise.resolve(new Response(null, { status: 400 }));
        }

        spent.add(token);

        return Promise.resolve(
          Response.json({
            access_token: `h.${claims}.s`,
            expires_in: 3600,
            refresh_token: "replacement",
          })
        );
      })
    );

    const service = new AgentService(
      {
        defaultProviderId: "chatgpt",
        providers: [
          {
            apiKey: "",
            chatgptAccessToken: `h.${claims}.s`,
            chatgptAccountId: "acct_1",
            chatgptRefreshToken: "refresh",
            chatgptTokenExpiresAt: "2000-01-01T00:00:00.000Z",
            createdAt: "2026-01-01T00:00:00.000Z",
            id: "chatgpt",
            label: "ChatGPT",
            type: "chatgpt",
          },
        ],
      },
      null,
      createInMemoryDatabaseAdapter()
    );

    const save = service.persistChatgptOAuth.bind(service);
    const saveStarted = Promise.withResolvers<void>();
    const finishSave = Promise.withResolvers<void>();

    using _save = spyOn(service, "persistChatgptOAuth").mockImplementation(
      async (providerId, oauth) => {
        saveStarted.resolve();
        await finishSave.promise;
        await save(providerId, oauth);
      }
    );

    const first = service.discoverModelsForProvider("chatgpt");
    await saveStarted.promise;
    // The saved config still holds the spent refresh token.
    const second = service.discoverModelsForProvider("chatgpt");
    finishSave.resolve();

    const results = await Promise.allSettled([first, second]);

    expect(results.map((result) => result.status)).toEqual([
      "fulfilled",
      "fulfilled",
    ]);
    expect(refreshRequests).toBe(1);
  });
});

describe("AgentService vision settings", () => {
  setupTestConfigDir("nakama-vision-settings-");

  test.each(["primary", "vision"] as const)(
    "handles missing %s credentials without a provider call",
    async (missing) => {
      const originalDeepseekKey = process.env.DEEPSEEK_API_KEY;
      const originalOpenaiKey = process.env.OPENAI_API_KEY;
      delete process.env.DEEPSEEK_API_KEY;
      delete process.env.OPENAI_API_KEY;

      using fetchMock = spyOn(globalThis, "fetch").mockImplementation(
        asTestFetch(async () => {
          throw new Error("Unexpected provider call");
        })
      );

      try {
        const db = createInMemoryDatabaseAdapter();

        const profile = {
          ...createDefaultProfile(),
          model: "primary::deepseek-v4-flash",
        };

        await db.upsertProfile(profile);
        const tracker = new LlmUsageTracker(db);

        const service = new AgentService(
          {
            defaultProviderId: "primary",
            providers: [
              {
                apiKey: missing === "primary" ? "" : "test",
                createdAt: profile.createdAt,
                id: "primary",
                label: "Primary",
                type: "deepseek",
              },
              {
                apiKey: "",
                createdAt: profile.createdAt,
                id: "vision",
                label: "Vision",
                type: "openai",
              },
            ],
            visionModel: "vision::gpt-4o-mini",
          },
          null,
          db,
          tracker
        );

        const id = await service.createSession(ORG_ID, "web", profile.id);
        const session = await service.sessions.get(id, ORG_ID);
        expect(session).not.toBeNull();

        if (missing === "primary") {
          await session!.send("Hello");
          expect(session!.getHistory().map((message) => message.role)).toEqual([
            "user",
            "assistant",
          ]);
        } else {
          await expect(
            session!.send({
              images: [{ data: "aGVsbG8=", mediaType: "image/png" }],
              message: "Describe",
            })
          ).rejects.toMatchObject({ status: 400 });
          expect(session!.getHistory()).toEqual([]);
        }

        expect(fetchMock).not.toHaveBeenCalled();
        expect((await tracker.getStats(ORG_ID)).requestCount).toBe(0);
      } finally {
        if (originalDeepseekKey === undefined) {
          delete process.env.DEEPSEEK_API_KEY;
        } else {
          process.env.DEEPSEEK_API_KEY = originalDeepseekKey;
        }

        if (originalOpenaiKey === undefined) {
          delete process.env.OPENAI_API_KEY;
        } else {
          process.env.OPENAI_API_KEY = originalOpenaiKey;
        }
      }
    }
  );

  test("persists vision model in the database", async () => {
    const db = createInMemoryDatabaseAdapter();

    const service = new AgentService(
      {
        defaultProviderId: "p-openai-1",
        providers: [
          {
            apiKey: "test-key",
            createdAt: new Date().toISOString(),
            id: "p-openai-1",
            label: "OpenAI",
            type: "openai",
          },
        ],
      },
      null,
      db
    );

    const saved = await service.setVisionSettings({
      model: "p-openai-1::gpt-4o-mini",
    });

    expect(saved).toEqual({ vision: { model: "p-openai-1::gpt-4o-mini" } });
    expect(await db.getWorkspaceSettings()).toMatchObject({
      transcriptionModel: null,
      visionModel: "p-openai-1::gpt-4o-mini",
    });
    expect(await service.getVisionSettings()).toEqual({
      vision: { model: "p-openai-1::gpt-4o-mini" },
    });
  });

  test("reads the settings again after one failed load", async () => {
    const db = createInMemoryDatabaseAdapter();
    const service = new AgentService(null, null, db);
    const read = db.getWorkspaceSettings.bind(db);
    let failures = 1;

    db.getWorkspaceSettings = async () => {
      if (failures > 0) {
        failures -= 1;
        throw new Error("database is locked");
      }

      return read();
    };

    await expect(service.getVisionSettings()).rejects.toThrow();
    expect(await service.getVisionSettings()).toEqual({
      vision: { model: null },
    });
  });
});

describe("AgentService transcription settings", () => {
  test("persists transcription model in the database", async () => {
    const db = createInMemoryDatabaseAdapter();

    const service = new AgentService(
      {
        defaultProviderId: "p-openai-1",
        providers: [
          {
            apiKey: "test-key",
            createdAt: new Date().toISOString(),
            id: "p-openai-1",
            label: "OpenAI",
            type: "openai",
          },
        ],
      },
      null,
      db
    );

    const saved = await service.setTranscriptionSettings({
      model: "p-openai-1::whisper-1",
    });

    expect(saved).toEqual({
      transcription: { model: "p-openai-1::whisper-1" },
    });
    expect(await db.getWorkspaceSettings()).toMatchObject({
      transcriptionModel: "p-openai-1::whisper-1",
    });
    expect(await service.getTranscriptionSettings()).toEqual({
      transcription: { model: "p-openai-1::whisper-1" },
    });
  });

  test.each([
    {
      field: "visionModel",
      model: "p-openai-1::gpt-4o-mini",
      save: (service: AgentService) =>
        service.setVisionSettings({ model: "p-openai-1::gpt-4o-mini" }),
    },
    {
      field: "transcriptionModel",
      model: "p-openai-1::whisper-1",
      save: (service: AgentService) =>
        service.setTranscriptionSettings({ model: "p-openai-1::whisper-1" }),
    },
  ] as const)(
    "does not reset audit retention when $field is saved",
    async ({ field, model, save }) => {
      const db = createInMemoryDatabaseAdapter();
      await db.upsertWorkspaceSettings(
        mergeWorkspaceSettings(null, {
          auditRetentionDays: 30,
          id: "workspace-settings",
          imageModel: null,
          transcriptionModel: null,
          updatedAt: new Date().toISOString(),
          visionModel: null,
        })
      );

      const service = new AgentService(
        {
          defaultProviderId: "p-openai-1",
          providers: [
            {
              apiKey: "test-key",
              createdAt: new Date().toISOString(),
              id: "p-openai-1",
              label: "OpenAI",
              type: "openai",
            },
          ],
        },
        null,
        db
      );

      await save(service);

      expect(await db.getWorkspaceSettings()).toMatchObject({
        auditRetentionDays: 30,
        [field]: model,
      });
    }
  );
});
