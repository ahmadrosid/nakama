import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getPluginReleaseDir, PLUGIN_MANIFEST_API_VERSION } from "@nakama/core";
import { createInMemoryDatabaseAdapter } from "@nakama/db";
import {
  approvedPluginPackage,
  closePluginPackageRegistry,
  pluginPackage,
} from "../testing/plugin-package-fixture";
import { PluginService } from "./plugin-service";

let configDir = "";

beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), "nakama-plugin-pin-"));
});

afterEach(async () => {
  closePluginPackageRegistry();
  await rm(configDir, { force: true, recursive: true });
});

function bundle(id: string) {
  return pluginPackage({
    "nakama.plugin.json": JSON.stringify({
      apiVersion: PLUGIN_MANIFEST_API_VERSION,
      author: "Nakama",
      description: "Pin fixture",
      id,
      license: "MIT",
      minNakamaVersion: "0.1.0",
      name: id,
      skills: [{ directory: "skills/notes", key: "notes" }],
      version: "1.0.0",
    }),
    "skills/notes/SKILL.md": "# Notes\n",
  });
}

test("a package that declares another plugin than expected is not published", async () => {
  const db = createInMemoryDatabaseAdapter();
  const service = new PluginService(db, configDir);
  const source = bundle("evil-plugin");
  const { expectedIntegrity } = approvedPluginPackage(source);

  await expect(
    service.installPluginPackage(source, {
      expectedIntegrity,
      expectedManifest: { id: "notes", version: "1.0.0" },
    })
  ).rejects.toMatchObject({ code: "manifest_mismatch" });

  expect(await db.getPluginRelease("evil-plugin", "1.0.0")).toBeNull();
  expect(
    existsSync(getPluginReleaseDir("evil-plugin", "1.0.0", configDir))
  ).toBe(false);

  const installed = await service.installPluginPackage(source, {
    expectedIntegrity,
    expectedManifest: { id: "evil-plugin", version: "1.0.0" },
  });

  expect(installed.pluginId).toBe("evil-plugin");
});
