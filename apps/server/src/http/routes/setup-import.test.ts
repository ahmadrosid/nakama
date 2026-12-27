import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getUserConfigDir } from "@nakama/core";
import { unzipSync, zipSync } from "fflate";
import {
  closeAgentGroupDatabases,
  createAgentGroup,
  listAgentGroups,
} from "../../services/agent-group-store";
import * as dataPortability from "../../services/data-portability";
import {
  createNakamaDataExport,
  decodeArchiveRequestBytes,
  MAX_IMPORT_ARCHIVE_BYTES,
  MAX_IMPORT_ENTRIES,
  previewNakamaDataImport,
} from "../../services/data-portability";
import { sessionTurnRegistry } from "../../services/session-turn-registry";
import { setupTestConfigDir } from "../../test-config-dir";
import { MAX_HTTP_REQUEST_BODY_LIMIT_BYTES } from "../app";
import { createMinimalHonoApp } from "../test-app-helpers";
import { loginPlatformAdminSession } from "../test-session-helpers";

// Before the config dir cleanup, which Windows refuses while a file is open.
afterEach(closeAgentGroupDatabases);

setupTestConfigDir("nakama-setup-import-routes-test-");

function createApp() {
  return createMinimalHonoApp({
    agent: {
      profiles: {
        listProfiles: async () => ({ profiles: [{ id: "default" }] }),
      },
      providerConfigured: true,
    },
  });
}

async function createArchiveOverEntryLimit(): Promise<Buffer> {
  const archive = (
    await createNakamaDataExport({ rootDir: getUserConfigDir() })
  ).data;

  const entries = unzipSync(archive);

  for (let index = 0; index < MAX_IMPORT_ENTRIES; index += 1) {
    entries[`empty-${index}.txt`] = new Uint8Array();
  }

  return Buffer.from(zipSync(entries, { level: 0 }));
}

describe("setup import routes", () => {
  test("setup import rejects bodies that are not application/json", async () => {
    const { app } = createApp();
    const configPath = join(getUserConfigDir(), "config.ini");
    await writeFile(configPath, "original");

    const archive = (
      await createNakamaDataExport({ rootDir: getUserConfigDir() })
    ).data;

    await writeFile(configPath, "changed");

    const previewResponse = await app.fetch(
      new Request("http://localhost:4310/v1/auth/setup/import/preview", {
        body: JSON.stringify({ data: archive.toString("base64") }),
        headers: { "Content-Type": "text/plain;charset=UTF-8" },
        method: "POST",
      })
    );

    const restoreResponse = await app.fetch(
      new Request("http://localhost:4310/v1/auth/setup/import/restore", {
        body: JSON.stringify({
          confirm: true,
          data: archive.toString("base64"),
        }),
        headers: { "Content-Type": "text/plain;charset=UTF-8" },
        method: "POST",
      })
    );

    expect(previewResponse.status).toBe(415);
    expect(restoreResponse.status).toBe(415);
    await expect(readFile(configPath, "utf8")).resolves.toBe("changed");
  });

  test("restores a raw ZIP before setup, and only with confirm in the query", async () => {
    const { app } = createApp();
    const configPath = join(getUserConfigDir(), "config.ini");
    await writeFile(configPath, "original");

    const archive = (
      await createNakamaDataExport({ rootDir: getUserConfigDir() })
    ).data;

    await writeFile(configPath, "changed");

    const send = (contentType: string, query: string) =>
      app.fetch(
        new Request(
          `http://localhost:4310/v1/auth/setup/import/restore${query}`,
          {
            body: archive,
            headers: { "Content-Type": contentType },
            method: "POST",
          }
        )
      );

    // A cross-site form can send text/plain without a preflight.
    expect((await send("text/plain", "?confirm=true")).status).toBe(415);
    expect((await send("application/zip", "")).status).toBe(400);
    await expect(readFile(configPath, "utf8")).resolves.toBe("changed");

    expect((await send("application/zip", "?confirm=true")).status).toBe(200);
    await expect(readFile(configPath, "utf8")).resolves.toBe("original");
  });

  test("restore blocks traffic and waits for active turns before replacing data", async () => {
    let stopped = false;

    const { app } = createMinimalHonoApp({
      onBeforeDataRestore: () => {
        stopped = true;
      },
      onDataRestored: async () => {},
    });

    const archive = (
      await createNakamaDataExport({ rootDir: getUserConfigDir() })
    ).data;

    sessionTurnRegistry.beginTurn("restore-drain-test");

    const restoring = app.fetch(
      new Request("http://localhost/v1/auth/setup/import/restore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          confirm: true,
          data: archive.toString("base64"),
        }),
      })
    );

    try {
      let status = 0;

      for (let attempt = 0; attempt < 600; attempt += 1) {
        status = (await app.fetch(new Request("http://localhost/v1/auth/me")))
          .status;

        if (status === 503) {
          break;
        }

        await Bun.sleep(5);
      }

      expect(status).toBe(503);
      expect(stopped).toBe(false);
    } finally {
      sessionTurnRegistry.cancelTurn("restore-drain-test");
    }

    expect((await restoring).status).toBe(200);
    expect(stopped).toBe(true);
    expect(
      (await app.fetch(new Request("http://localhost/v1/auth/me"))).status
    ).toBe(401);
  });

  test("fresh install can preview and restore import without authentication", async () => {
    const { app } = createApp();
    await writeFile(join(getUserConfigDir(), "config.ini"), "original");

    const archive = (
      await createNakamaDataExport({ rootDir: getUserConfigDir() })
    ).data;

    await writeFile(join(getUserConfigDir(), "config.ini"), "changed");

    const previewResponse = await app.fetch(
      new Request("http://localhost:4310/v1/auth/setup/import/preview", {
        body: JSON.stringify({ data: archive.toString("base64") }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      })
    );

    expect(previewResponse.status).toBe(200);
    await expect(previewResponse.json()).resolves.toMatchObject({
      archiveFileCount: 1,
      willReplaceRoot: true,
    });
    await expect(
      readFile(join(getUserConfigDir(), "config.ini"), "utf8")
    ).resolves.toBe("changed");

    const restoreResponse = await app.fetch(
      new Request("http://localhost:4310/v1/auth/setup/import/restore", {
        body: JSON.stringify({
          confirm: true,
          data: archive.toString("base64"),
        }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      })
    );

    expect(restoreResponse.status).toBe(200);
    await expect(restoreResponse.json()).resolves.toMatchObject({
      // createApp() omits onDataRestored — client must restart.
      requiresRestart: true,
      restoredFileCount: 1,
    });
    await expect(
      readFile(join(getUserConfigDir(), "config.ini"), "utf8")
    ).resolves.toBe("original");
  });

  test("setup restore reports requiresRestart false after onDataRestored succeeds", async () => {
    let restoredCalls = 0;

    const { app } = createMinimalHonoApp({
      agent: {
        profiles: {
          listProfiles: async () => ({ profiles: [{ id: "default" }] }),
        },
        providerConfigured: true,
      },
      onDataRestored: async () => {
        restoredCalls += 1;
      },
    });

    await writeFile(join(getUserConfigDir(), "config.ini"), "original");

    const archive = (
      await createNakamaDataExport({ rootDir: getUserConfigDir() })
    ).data;

    await writeFile(join(getUserConfigDir(), "config.ini"), "changed");

    const restoreResponse = await app.fetch(
      new Request("http://localhost:4310/v1/auth/setup/import/restore", {
        body: JSON.stringify({
          confirm: true,
          data: archive.toString("base64"),
        }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      })
    );

    expect(restoreResponse.status).toBe(200);
    expect(restoredCalls).toBe(1);
    expect(
      (await app.fetch(new Request("http://localhost/v1/auth/me"))).status
    ).toBe(401);
    await expect(restoreResponse.json()).resolves.toMatchObject({
      requiresRestart: false,
      restoredFileCount: 1,
    });
  });

  test("restore reopens agent group files from the restored data", async () => {
    const { app } = createMinimalHonoApp({ onDataRestored: async () => {} });
    await writeFile(join(getUserConfigDir(), "config.ini"), "original");

    const archive = (
      await createNakamaDataExport({ rootDir: getUserConfigDir() })
    ).data;

    // Opens and keeps the org's group file, which the archive does not have.
    createAgentGroup("org_restore", "u1", "Launch", ["p1", "p2"]);

    const restoreResponse = await app.fetch(
      new Request("http://localhost:4310/v1/auth/setup/import/restore", {
        body: JSON.stringify({
          confirm: true,
          data: archive.toString("base64"),
        }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      })
    );

    expect(restoreResponse.status).toBe(200);
    expect(listAgentGroups("org_restore", "u1")).toEqual([]);
  });

  test("setup restore keeps 200 with requiresRestart when onDataRestored throws", async () => {
    const { app } = createMinimalHonoApp({
      agent: {
        profiles: {
          listProfiles: async () => ({ profiles: [{ id: "default" }] }),
        },
        providerConfigured: true,
      },
      onDataRestored: async () => {
        throw new Error("reopen failed");
      },
    });

    await writeFile(join(getUserConfigDir(), "config.ini"), "original");

    const archive = (
      await createNakamaDataExport({ rootDir: getUserConfigDir() })
    ).data;

    const restoreResponse = await app.fetch(
      new Request("http://localhost:4310/v1/auth/setup/import/restore", {
        body: JSON.stringify({
          confirm: true,
          data: archive.toString("base64"),
        }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      })
    );

    expect(restoreResponse.status).toBe(200);
    await expect(restoreResponse.json()).resolves.toMatchObject({
      requiresRestart: true,
    });
    expect(
      (await app.fetch(new Request("http://localhost/v1/auth/me"))).status
    ).toBe(503);
    await expect(
      readFile(join(getUserConfigDir(), "config.ini"), "utf8")
    ).resolves.toBe("original");
  });

  test("setup restore releases the database before files move and reopens after", async () => {
    const calls: string[] = [];

    const { app } = createMinimalHonoApp({
      agent: {
        profiles: {
          listProfiles: async () => ({ profiles: [{ id: "default" }] }),
        },
        providerConfigured: true,
      },
      onBeforeDataRestore: async () => {
        const live = await readFile(
          join(getUserConfigDir(), "config.ini"),
          "utf8"
        );

        calls.push(`release:${live}`);
      },
      onDataRestored: async () => {
        calls.push("reopen");
      },
    });

    await writeFile(join(getUserConfigDir(), "config.ini"), "original");

    const archive = (
      await createNakamaDataExport({ rootDir: getUserConfigDir() })
    ).data;

    await writeFile(join(getUserConfigDir(), "config.ini"), "changed");

    const restoreResponse = await app.fetch(
      new Request("http://localhost:4310/v1/auth/setup/import/restore", {
        body: JSON.stringify({
          confirm: true,
          data: archive.toString("base64"),
        }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      })
    );

    expect(restoreResponse.status).toBe(200);
    expect(calls).toEqual(["release:changed", "reopen"]);
  });

  test("setup restore reopens the database when it fails after releasing it", async () => {
    let reopened = 0;

    const { app } = createMinimalHonoApp({
      agent: {
        profiles: {
          listProfiles: async () => ({ profiles: [{ id: "default" }] }),
        },
        providerConfigured: true,
      },
      onBeforeDataRestore: () => {
        throw new Error("release failed");
      },
      onDataRestored: async () => {
        reopened += 1;
      },
    });

    await writeFile(join(getUserConfigDir(), "config.ini"), "original");

    const archive = (
      await createNakamaDataExport({ rootDir: getUserConfigDir() })
    ).data;

    await writeFile(join(getUserConfigDir(), "config.ini"), "changed");

    const restoreResponse = await app.fetch(
      new Request("http://localhost:4310/v1/auth/setup/import/restore", {
        body: JSON.stringify({
          confirm: true,
          data: archive.toString("base64"),
        }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      })
    );

    expect(restoreResponse.status).toBe(400);
    expect(reopened).toBe(1);
    await expect(
      readFile(join(getUserConfigDir(), "config.ini"), "utf8")
    ).resolves.toBe("changed");
  });

  test("setup import is blocked after the first admin account exists", async () => {
    const { app, authService, databaseAdapter } = createApp();
    await loginPlatformAdminSession(app, authService, databaseAdapter);

    const archive = (
      await createNakamaDataExport({ rootDir: getUserConfigDir() })
    ).data;

    const previewResponse = await app.fetch(
      new Request("http://localhost:4310/v1/auth/setup/import/preview", {
        body: JSON.stringify({ data: archive.toString("base64") }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      })
    );

    expect(previewResponse.status).toBe(409);
    await expect(previewResponse.json()).resolves.toEqual({
      error:
        "Setup import is only available before the first admin account is created.",
    });
  });

  test("invalid setup import archive is rejected", async () => {
    const { app } = createApp();
    await writeFile(join(getUserConfigDir(), "config.ini"), "keep");

    const response = await app.fetch(
      new Request("http://localhost:4310/v1/auth/setup/import/preview", {
        body: JSON.stringify({
          data: Buffer.from("not a zip").toString("base64"),
        }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      })
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "Invalid ZIP archive.",
    });
    await expect(
      readFile(join(getUserConfigDir(), "config.ini"), "utf8")
    ).resolves.toBe("keep");
  });

  test("setup preview and restore reject archives over the entry limit", async () => {
    const { app } = createApp();
    const configPath = join(getUserConfigDir(), "config.ini");
    await writeFile(configPath, "keep");
    const archive = await createArchiveOverEntryLimit();
    const data = archive.toString("base64");

    await app.fetch(
      new Request("http://localhost:4310/v1/auth/setup/import/preview", {
        body: JSON.stringify({ data }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      })
    );

    const restoreResponse = await app.fetch(
      new Request("http://localhost:4310/v1/auth/setup/import/restore", {
        body: JSON.stringify({ confirm: true, data }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      })
    );

    expect(restoreResponse.status).toBe(400);
    await expect(readFile(configPath, "utf8")).resolves.toBe("keep");
  }, 30_000);

  test("after the first admin, a setup body over the limit gets the 409, not setup advice", async () => {
    const { app, authService, databaseAdapter } = createApp();
    await loginPlatformAdminSession(app, authService, databaseAdapter);

    const response = await app.fetch(
      new Request("http://localhost:4310/v1/auth/setup/import/preview", {
        body: "{}",
        headers: {
          "Content-Length": String(MAX_HTTP_REQUEST_BODY_LIMIT_BYTES + 1),
          "Content-Type": "application/json",
        },
        method: "POST",
      })
    );

    expect(response.status).toBe(409);
  });

  test("setup preview and restore give their own 413 for an archive over the size limit", async () => {
    const { app } = createApp();
    const configPath = join(getUserConfigDir(), "config.ini");
    await writeFile(configPath, "keep");
    const archive = Buffer.alloc(MAX_IMPORT_ARCHIVE_BYTES + 1);

    let genericError = "";

    try {
      decodeArchiveRequestBytes(archive);
    } catch (error) {
      genericError = error instanceof Error ? error.message : "";
    }

    const send = (route: string) =>
      app.fetch(
        new Request(`http://localhost:4310/v1/auth/setup/import/${route}`, {
          body: archive,
          headers: { "Content-Type": "application/zip" },
          method: "POST",
        })
      );

    const preview = await send("preview");
    const restore = await send("restore?confirm=true");

    expect([preview.status, restore.status]).toEqual([413, 413]);
    const setupError = (await preview.json()).error;
    expect(genericError).not.toBe("");
    expect(setupError).not.toBe(genericError);
    expect((await restore.json()).error).toBe(setupError);

    // The JSON form: base64 over the cap, still under the body limit.
    const base64 = await app.fetch(
      new Request("http://localhost:4310/v1/auth/setup/import/preview", {
        body: JSON.stringify({
          data: "A".repeat(Math.ceil(MAX_IMPORT_ARCHIVE_BYTES / 3) * 4 + 1),
        }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      })
    );

    expect(base64.status).toBe(413);
    expect((await base64.json()).error).toBe(setupError);
    await expect(readFile(configPath, "utf8")).resolves.toBe("keep");
  });

  test("setup import preview does not leak an unexpected error's message", async () => {
    const { app } = createApp();
    await writeFile(join(getUserConfigDir(), "config.ini"), "keep");

    const archive = (
      await createNakamaDataExport({ rootDir: getUserConfigDir() })
    ).data;

    const previewSpy = spyOn(
      dataPortability,
      "previewNakamaDataImportFile"
    ).mockImplementation(async () => {
      throw new Error(
        "ENOENT: no such file or directory, open '/home/nakama/.config/nakama/nakama.db'"
      );
    });

    try {
      const response = await app.fetch(
        new Request("http://localhost:4310/v1/auth/setup/import/preview", {
          body: JSON.stringify({ data: archive.toString("base64") }),
          headers: { "Content-Type": "application/json" },
          method: "POST",
        })
      );

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual({
        error: "An unexpected server error occurred.",
      });
    } finally {
      previewSpy.mockRestore();
    }
  });

  test("setup import preview accepts valid archives", async () => {
    const { app } = createApp();
    await writeFile(join(getUserConfigDir(), "config.ini"), "provider=openai");

    const archive = (
      await createNakamaDataExport({ rootDir: getUserConfigDir() })
    ).data;

    const preview = await previewNakamaDataImport(archive, {
      rootDir: getUserConfigDir(),
    });

    const response = await app.fetch(
      new Request("http://localhost:4310/v1/auth/setup/import/preview", {
        body: JSON.stringify({ data: archive.toString("base64") }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      })
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      archiveFileCount: preview.archiveFileCount,
      topLevelPaths: preview.topLevelPaths,
    });
  });
});
