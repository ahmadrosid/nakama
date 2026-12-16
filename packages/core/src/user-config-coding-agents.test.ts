import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  defaultCodingAgentModelEfforts,
  defaultCodingAgentModelIds,
  getUserConfigPath,
  latestCodingAgentModelIds,
  loadCodingAgentProviders,
  loadUserConfig,
  saveCodingAgentProvider,
  saveUserConfig,
} from "./user-config";

describe("coding agent providers", () => {
  let configDir = "";
  let previousConfigDir: string | undefined;

  beforeEach(async () => {
    previousConfigDir = process.env.NAKAMA_CONFIG_DIR;
    configDir = await mkdtemp(join(tmpdir(), "nakama-coding-agents-"));
    process.env.NAKAMA_CONFIG_DIR = configDir;
  });

  afterEach(async () => {
    if (previousConfigDir === undefined) {
      delete process.env.NAKAMA_CONFIG_DIR;
    } else {
      process.env.NAKAMA_CONFIG_DIR = previousConfigDir;
    }

    await rm(configDir, { force: true, recursive: true });
  });

  test("a provider save keeps the coding agents, and a remove drops one", async () => {
    const claude = {
      agent: "claude" as const,
      createdAt: "2026-12-16T00:00:00.000Z",
      // The admin's order, not the agent's.
      enabledModelIds: ["sonnet", "opus"],
      modelEfforts: { opus: "max", sonnet: "low" },
      models: [
        { efforts: [], id: "opus", name: "Opus" },
        {
          efforts: [
            { id: "low", name: "Low" },
            { id: "high", name: "High" },
          ],
          id: "sonnet",
          name: "Sonnet",
        },
      ],
    };

    await saveCodingAgentProvider("claude", claude);
    await saveCodingAgentProvider("codex", {
      agent: "codex",
      createdAt: "2026-12-16T00:00:00.000Z",
      enabledModelIds: ["gpt-5-codex"],
      modelEfforts: {},
      models: [{ efforts: [], id: "gpt-5-codex", name: "GPT-5 Codex" }],
    });
    await saveUserConfig({
      defaultProviderId: "openai",
      providers: [
        {
          apiKey: "",
          createdAt: new Date().toISOString(),
          id: "openai",
          label: "OpenAI",
          type: "openai",
        },
      ],
    });
    await saveCodingAgentProvider("codex", null);

    // Opus offers no effort, so its saved "max" is dropped.
    expect(await loadCodingAgentProviders()).toEqual([
      { ...claude, modelEfforts: { sonnet: "low" } },
    ]);
    expect(
      (await loadUserConfig())?.providers.map((entry) => entry.id)
    ).toEqual(["openai"]);
  });

  test("skips a section with an unknown agent or broken models", async () => {
    await writeFile(
      getUserConfigPath(),
      [
        "[coding_agent.cursor]",
        'models_json = [{"id":"a","name":"A"}]',
        "[coding_agent.claude]",
        "models_json = not json",
      ].join("\n")
    );

    expect(await loadCodingAgentProviders()).toEqual([]);
  });

  test("a section saved with no on list shows the newest models", async () => {
    await writeFile(
      getUserConfigPath(),
      [
        "[coding_agent.claude]",
        'models_json = [{"id":"opus-4-8","name":"Opus 4.8"},{"id":"opus-5","name":"Opus 5"}]',
      ].join("\n")
    );

    expect((await loadCodingAgentProviders())[0]?.enabledModelIds).toEqual([
      "opus-5",
    ]);
  });
});

describe("latestCodingAgentModelIds", () => {
  test("keeps the newest model of each family and models with no version", () => {
    expect(
      latestCodingAgentModelIds([
        { id: "default", name: "Default (recommended)" },
        { id: "fable-5", name: "Fable 5" },
        { id: "fable-5-1", name: "Fable 5.1" },
        { id: "haiku-4-5", name: "Haiku 4.5" },
        { id: "sonnet-5", name: "Sonnet 5" },
        { id: "opus-5", name: "Opus 5" },
        { id: "opus-4-8", name: "Opus 4.8" },
        { id: "sonnet-4-6", name: "Sonnet 4.6" },
      ])
    ).toEqual(["default", "fable-5-1", "haiku-4-5", "sonnet-5", "opus-5"]);
  });
});

describe("defaultCodingAgentModelEfforts", () => {
  test("starts each model on High when it offers High", () => {
    expect(
      defaultCodingAgentModelEfforts([
        {
          efforts: [
            { id: "low", name: "Low" },
            { id: "high", name: "High" },
          ],
          id: "sonnet",
          name: "Sonnet",
        },
        { efforts: [{ id: "low", name: "Low" }], id: "haiku", name: "Haiku" },
        { efforts: [], id: "qwen", name: "Qwen3 Coder" },
      ])
    ).toEqual({ sonnet: "high" });
  });
});

describe("defaultCodingAgentModelIds", () => {
  test("keeps the newest of each family when there are a few", () => {
    expect(
      defaultCodingAgentModelIds(
        [
          { id: "opus-5", name: "Opus 5" },
          { id: "opus-4-8", name: "Opus 4.8" },
        ],
        "opus-4-8"
      )
    ).toEqual(["opus-5"]);
  });

  test("starts only the agent's own model when names do not group", () => {
    // Each name is its own family, as with OpenCode.
    const models = [..."abcdefghij"].map((letter) => ({
      id: `provider-${letter}/model`,
      name: `Provider ${letter.toUpperCase()}/Model`,
    }));

    expect(defaultCodingAgentModelIds(models, "provider-g/model")).toEqual([
      "provider-g/model",
    ]);
  });
});
