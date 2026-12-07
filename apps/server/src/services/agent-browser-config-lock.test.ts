import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadUserTimezone, saveUserTimezone } from "@nakama/core";
import { saveAgentBrowserConfig } from "./agent-browser-service";

let configDir = "";

let previousConfigDir: string | undefined;

beforeEach(async () => {
  previousConfigDir = process.env.NAKAMA_CONFIG_DIR;
  configDir = await mkdtemp(join(tmpdir(), "nakama-browser-config-lock-"));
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

test("a config save does not wait for a slow Kernel key save", async () => {
  const saving = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();

  const browserSave = saveAgentBrowserConfig(
    { apiKey: "kernel-key", provider: "kernel" },
    {
      delete: async () => undefined,
      save: async () => {
        saving.resolve();
        await release.promise;
      },
    }
  );

  await saving.promise;
  await saveUserTimezone("Asia/Jakarta");
  expect(await loadUserTimezone()).toBe("Asia/Jakarta");

  release.resolve();
  await browserSave;
});
