import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInMemoryDatabaseAdapter } from "@nakama/db";
import { setupTestConfigDir } from "../../test-config-dir";
import { createMinimalHonoApp } from "../test-app-helpers";
import { setupFreshInstallSession } from "../test-session-helpers";

setupTestConfigDir("nakama-github-repositories-test-");

const BASE = "http://localhost:4310";

const REPOSITORIES = [
  {
    clone_url: "https://github.com/acme/billing-api.git",
    description: "Billing service",
    full_name: "acme/billing-api",
    private: true,
    pushed_at: "2026-12-14T10:00:00Z",
  },
];

const saved = {
  desktop: process.env.NAKAMA_DESKTOP,
  fixPath: process.env.NAKAMA_DISABLE_FIX_PATH,
  path: process.env.PATH,
};

let binDir: string;

function restore(key: string, value: string | undefined) {
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
}

function fakeGh(script: string) {
  const file = path.join(binDir, "gh");

  writeFileSync(file, `#!/bin/sh\n${script}\n`);
  chmodSync(file, 0o755);
}

async function listRepositories() {
  const databaseAdapter = createInMemoryDatabaseAdapter();
  const { app } = createMinimalHonoApp({ databaseAdapter });

  const session = await setupFreshInstallSession(
    app,
    databaseAdapter,
    "admin@org.com"
  );

  return app.fetch(
    new Request(`${BASE}/v1/code/github/repositories`, {
      headers: session.headers({}, session.orgId!),
    })
  );
}

beforeEach(() => {
  binDir = mkdtempSync(path.join(tmpdir(), "nakama-fake-gh-"));
  process.env.NAKAMA_DESKTOP = "1";
  // Keep the real `gh` on this machine out of the lookup.
  process.env.NAKAMA_DISABLE_FIX_PATH = "1";
  process.env.PATH = binDir;
});

afterEach(() => {
  restore("NAKAMA_DESKTOP", saved.desktop);
  restore("NAKAMA_DISABLE_FIX_PATH", saved.fixPath);
  restore("PATH", saved.path);
  rmSync(binDir, { force: true, recursive: true });
});

describe("github repositories route", () => {
  // The fake gh is a shell script, which Windows cannot run.
  test.skipIf(process.platform === "win32")(
    "lists the repositories gh returns",
    async () => {
      fakeGh(`echo '${JSON.stringify(REPOSITORIES)}'`);

      const response = await listRepositories();

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        repositories: [
          {
            cloneUrl: "https://github.com/acme/billing-api.git",
            description: "Billing service",
            fullName: "acme/billing-api",
            isPrivate: true,
            pushedAt: "2026-12-14T10:00:00Z",
          },
        ],
        status: "ready",
      });
    }
  );

  // The fake gh is a shell script, which Windows cannot run.
  test.skipIf(process.platform === "win32")(
    "reports signed-out when gh has no login",
    async () => {
      fakeGh("exit 4");

      const response = await listRepositories();

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        repositories: [],
        status: "signed-out",
      });
    }
  );

  test("reports missing when gh is not installed", async () => {
    const response = await listRepositories();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      repositories: [],
      status: "missing",
    });
  });

  // The fake gh is a shell script, which Windows cannot run.
  test.skipIf(process.platform === "win32")(
    "answers 502 when gh fails for another reason",
    async () => {
      fakeGh("echo 'boom token=secret' >&2; exit 1");

      const response = await listRepositories();

      expect(response.status).toBe(502);
      expect(await response.text()).not.toContain("secret");
    }
  );

  test("is not served outside the desktop app", async () => {
    delete process.env.NAKAMA_DESKTOP;
    fakeGh(`echo '${JSON.stringify(REPOSITORIES)}'`);

    const response = await listRepositories();

    expect(response.status).toBe(404);
  });
});
