import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  getUserConfigPath,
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
      models: [{ id: "sonnet", name: "Sonnet" }],
    };

    await saveCodingAgentProvider("claude", claude);
    await saveCodingAgentProvider("codex", {
      agent: "codex",
      createdAt: "2026-12-16T00:00:00.000Z",
      models: [{ id: "gpt-5-codex", name: "GPT-5 Codex" }],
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

    expect(await loadCodingAgentProviders()).toEqual([claude]);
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
});
