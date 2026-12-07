import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createProviderInstanceId,
  getUserConfigPath,
  loadUserConfig,
  saveUserConfig,
  withUserConfigSaveLock,
} from "@nakama/core";
import {
  ensureMfaEncryptionKey,
  loadMfaPolicy,
  updateMfaPolicy,
} from "./mfa-config";

describe("mfa config", () => {
  let configDir = "";
  const previousConfigDir = process.env.NAKAMA_CONFIG_DIR;

  afterEach(async () => {
    if (configDir) {
      await rm(configDir, { force: true, recursive: true });
      configDir = "";
    }

    if (previousConfigDir === undefined) {
      delete process.env.NAKAMA_CONFIG_DIR;
    } else {
      process.env.NAKAMA_CONFIG_DIR = previousConfigDir;
    }
  });

  async function useTempConfigDir() {
    configDir = await mkdtemp(join(tmpdir(), "nakama-mfa-config-"));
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

    return { config, first, second };
  }

  test("keeps a provider that is saved during an MFA policy update", async () => {
    const { config, first, second } = await useTempConfigDir();

    await Promise.all([
      updateMfaPolicy({ enabled: true }),
      saveUserConfig({ ...config, providers: [first, second] }),
    ]);

    const loaded = await loadUserConfig();
    expect(loaded!.providers.map((provider) => provider.id)).toEqual([
      first.id,
      second.id,
    ]);
    expect((await loadMfaPolicy()).enabled).toBe(true);
  });

  test("keeps a provider that is saved during the MFA key creation", async () => {
    const { config, first, second } = await useTempConfigDir();

    const [key] = await Promise.all([
      ensureMfaEncryptionKey(),
      saveUserConfig({ ...config, providers: [first, second] }),
    ]);

    const loaded = await loadUserConfig();
    expect(loaded!.providers.map((provider) => provider.id)).toEqual([
      first.id,
      second.id,
    ]);
    const rawConfig = await readFile(getUserConfigPath(), "utf8");
    expect(rawConfig).toContain(`mfa_encryption_key=${key}`);
  });

  test("returns a saved MFA key while a config save is in progress", async () => {
    await useTempConfigDir();
    const key = await ensureMfaEncryptionKey();

    await expect(
      withUserConfigSaveLock(() => ensureMfaEncryptionKey())
    ).resolves.toBe(key);
  });
});
