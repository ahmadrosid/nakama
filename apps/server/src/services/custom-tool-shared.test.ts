import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createProviderInstanceId,
  loadUserConfig,
  saveUserConfig,
} from "@nakama/core";
import { loadToolEnv, saveToolEnv } from "./custom-tool-shared";

describe("custom tool shared", () => {
  let configDir = "";

  afterEach(async () => {
    if (configDir) {
      await rm(configDir, { force: true, recursive: true });
      configDir = "";
    }

    delete process.env.NAKAMA_CONFIG_DIR;
  });

  test("keeps a provider that is saved during a tool env save", async () => {
    configDir = await mkdtemp(join(tmpdir(), "nakama-tool-env-save-race-"));
    process.env.NAKAMA_CONFIG_DIR = configDir;

    const first = {
      apiKey: "",
      createdAt: "2026-06-07T10:00:00.000Z",
      id: createProviderInstanceId(),
      label: "First",
      type: "groq" as const,
    };

    const second = {
      ...first,
      id: createProviderInstanceId(),
      label: "Second",
    };

    const config = { defaultProviderId: first.id, providers: [first] };

    await saveUserConfig(config);

    await Promise.all([
      saveToolEnv("org_a", "tool_env", [{ name: "API_KEY", secret: true }], {
        API_KEY: "secret-weather-key",
      }),
      saveUserConfig({ ...config, providers: [first, second] }),
    ]);

    const loaded = await loadUserConfig();
    expect(loaded!.providers.map((provider) => provider.id)).toEqual([
      first.id,
      second.id,
    ]);
    expect(await loadToolEnv("org_a", "tool_env")).toEqual({
      API_KEY: "secret-weather-key",
    });
  });
});
