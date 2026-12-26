import { describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadUserConfig } from "@nakama/core";
import {
  NAKAMA_CLOUD_BASE_URL,
  NETRA_AGENT_MODEL_ID,
} from "@nakama/core/discovery-providers";
import { createInMemoryDatabaseAdapter } from "@nakama/db";
import { getModelsForProviderInstance } from "../providers/compatible-models";
import { asTestFetch, stubDnsLookup } from "../providers/test-helpers";
import { AgentService } from "./agent-service";
import { ManagedSecrets } from "./managed-secrets";
import {
  buildProviderInstanceFromCreateRequest,
  modelExistsOnInstance,
  resolveProfileProviderSelection,
} from "./provider-instance-helpers";

describe("Netra provider setup", () => {
  test("keeps the exact selected model and its saved organization rates", () => {
    const instance = buildProviderInstanceFromCreateRequest(
      {
        apiKey: "netra-key",
        customModels: [
          {
            cachedInputPerMillionUsd: 0.01,
            default: true,
            id: "deepseek/deepseek-v4.1-flash",
            inputPerMillionUsd: 0.1,
            outputPerMillionUsd: 0.25,
            supportsThinking: true,
          },
        ],
        type: "netra",
      },
      []
    );

    expect(instance.customModels?.[0]?.id).toBe("deepseek/deepseek-v4.1-flash");
    expect(getModelsForProviderInstance(instance)[0]?.provider).toBe("netra");
    expect(
      modelExistsOnInstance(instance, "deepseek/deepseek-v4.1-flash")
    ).toBe(true);
    expect(instance.customModels?.[0]?.cachedInputPerMillionUsd).toBe(0.01);
  });

  test("keeps models added by hand next to V4.1 Flash", () => {
    const instance = buildProviderInstanceFromCreateRequest(
      {
        apiKey: "netra-key",
        customModels: [
          { default: true, id: "deepseek/deepseek-v4.1-flash" },
          { id: "qwen/qwen3-coder" },
          { id: "deepseek/deepseek-v4-flash-0731" },
        ],
        type: "netra",
      },
      []
    );

    expect(
      getModelsForProviderInstance(instance).map((model) => model.id)
    ).toEqual(["deepseek/deepseek-v4.1-flash", "qwen/qwen3-coder"]);
    expect(modelExistsOnInstance(instance, "qwen/qwen3-coder")).toBe(true);
    expect(modelExistsOnInstance(instance, "other/model")).toBe(false);
    expect(
      resolveProfileProviderSelection({
        defaultProviderId: instance.id,
        profileModel: `${instance.id}::qwen/qwen3-coder`,
        providers: [instance],
      })?.model
    ).toBe("qwen/qwen3-coder");
  });

  test("rejects the unsupported Responses API", () => {
    expect(() =>
      buildProviderInstanceFromCreateRequest(
        {
          apiKey: "netra-key",
          model: "deepseek/deepseek-v4.1-flash",
          type: "netra",
          wireApi: "responses",
        },
        []
      )
    ).toThrow();
  });
});

test("saved Netra profile selections retain their provider and migrate the model", () => {
  const instance = buildProviderInstanceFromCreateRequest(
    {
      apiKey: "test-key",
      customModels: [{ default: true, id: "deepseek/deepseek-v4-flash-0731" }],
      type: "netra",
    },
    []
  );

  for (const profileModel of [
    "deepseek/deepseek-v4-flash-0731",
    `${instance.id}::deepseek/deepseek-v4-flash-0731`,
  ]) {
    const resolved = resolveProfileProviderSelection({
      defaultProviderId: instance.id,
      profileModel,
      providers: [instance],
    });

    expect(resolved?.instance.id).toBe(instance.id);
    expect(resolved?.model).toBe("deepseek/deepseek-v4.1-flash");
  }

  expect(instance.customModels?.[0]?.id).toBe(
    "deepseek/deepseek-v4-flash-0731"
  );
});

test("a Nakama Tokens pack keeps its own key and never reaches Netra", async () => {
  const configDir = await mkdtemp(path.join(tmpdir(), "nakama-pack-secret-"));
  const previousConfigDir = process.env.NAKAMA_CONFIG_DIR;
  const previousKey = process.env.NETRA_API_KEY;
  process.env.NAKAMA_CONFIG_DIR = configDir;
  process.env.NETRA_API_KEY = "netra-env-key";
  using _dns = stubDnsLookup();
  const hosts = new Set<string>();

  using _fetch = spyOn(globalThis, "fetch").mockImplementation(
    asTestFetch(async (input) => {
      hosts.add(
        new URL(input instanceof Request ? input.url : String(input)).host
      );

      return Response.json({ data: [{ id: NETRA_AGENT_MODEL_ID }] });
    })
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

    const { provider } = await service.createProvider({
      baseUrl: NAKAMA_CLOUD_BASE_URL,
      label: "Nakama Tokens",
      model: NETRA_AGENT_MODEL_ID,
      type: "netra",
    });

    // The first character was not copied: refused before any request.
    await expect(
      service.setProviderSecret(provider.id, "k_code_pack-key")
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.discoverModels({
        apiKey: "k_code_pack-key",
        baseUrl: NAKAMA_CLOUD_BASE_URL,
        provider: "netra",
      })
    ).rejects.toMatchObject({ status: 400 });
    expect(hosts.size).toBe(0);

    await service.setProviderSecret(provider.id, "nk_code_pack-key");
    await service.discoverModels({ providerId: provider.id });

    const [listed] = (await service.listProviders()).providers;
    expect(listed?.secretSource).toBe("settings");
    expect([...hosts]).toEqual([new URL(NAKAMA_CLOUD_BASE_URL).host]);

    // The marker is on disk, so a restart keeps the pack apart from Netra.
    const saved = await loadUserConfig();
    expect(saved?.providers[0]?.baseUrl).toBe(NAKAMA_CLOUD_BASE_URL);
  } finally {
    if (previousConfigDir === undefined) {
      delete process.env.NAKAMA_CONFIG_DIR;
    } else {
      process.env.NAKAMA_CONFIG_DIR = previousConfigDir;
    }

    if (previousKey === undefined) {
      delete process.env.NETRA_API_KEY;
    } else {
      process.env.NETRA_API_KEY = previousKey;
    }

    await rm(configDir, { force: true, recursive: true });
  }
});
