import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { getUserConfigDir } from "@nakama/core";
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
  home: process.env.HOME,
  path: process.env.PATH,
};

let binDir: string;

let homeDir: string;

function restore(key: string, value: string | undefined) {
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
}

function fakeBin(name: string, script: string) {
  const file = path.join(binDir, name);

  writeFileSync(file, `#!/bin/sh\n${script}\n`);
  chmodSync(file, 0o755);
}

function fakeGh(script: string) {
  fakeBin("gh", script);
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

async function cloneRepository(url: string) {
  const databaseAdapter = createInMemoryDatabaseAdapter();
  const { app } = createMinimalHonoApp({ databaseAdapter });

  const session = await setupFreshInstallSession(
    app,
    databaseAdapter,
    "admin@org.com"
  );

  return app.fetch(
    new Request(`${BASE}/v1/code/github/clone`, {
      body: JSON.stringify({ url }),
      headers: session.headers(
        {
          "content-type": "application/json",
          "X-CSRF-Token": session.csrfToken,
        },
        session.orgId!
      ),
      method: "POST",
    })
  );
}

async function listProjects() {
  const databaseAdapter = createInMemoryDatabaseAdapter();
  const { app } = createMinimalHonoApp({ databaseAdapter });

  const session = await setupFreshInstallSession(
    app,
    databaseAdapter,
    "admin@org.com"
  );

  const response = await app.fetch(
    new Request(`${BASE}/v1/code/projects`, {
      headers: session.headers({}, session.orgId!),
    })
  );

  expect(response.status).toBe(200);

  return response.json();
}

async function addProject(folder: string) {
  const databaseAdapter = createInMemoryDatabaseAdapter();
  const { app } = createMinimalHonoApp({ databaseAdapter });

  const session = await setupFreshInstallSession(
    app,
    databaseAdapter,
    "admin@org.com"
  );

  return app.fetch(
    new Request(`${BASE}/v1/code/projects`, {
      body: JSON.stringify({ path: folder }),
      headers: session.headers(
        {
          "content-type": "application/json",
          "X-CSRF-Token": session.csrfToken,
        },
        session.orgId!
      ),
      method: "POST",
    })
  );
}

async function removeProject(folder: string) {
  const databaseAdapter = createInMemoryDatabaseAdapter();
  const { app } = createMinimalHonoApp({ databaseAdapter });

  const session = await setupFreshInstallSession(
    app,
    databaseAdapter,
    "admin@org.com"
  );

  return app.fetch(
    new Request(`${BASE}/v1/code/projects?path=${encodeURIComponent(folder)}`, {
      headers: session.headers(
        { "X-CSRF-Token": session.csrfToken },
        session.orgId!
      ),
      method: "DELETE",
    })
  );
}

beforeEach(() => {
  rmSync(path.join(getUserConfigDir(), "code-projects.json"), { force: true });
  binDir = mkdtempSync(path.join(tmpdir(), "nakama-fake-gh-"));
  // Real path, as the route resolves a picked folder: macOS tmp is a symlink.
  homeDir = realpathSync(mkdtempSync(path.join(tmpdir(), "nakama-fake-home-")));
  process.env.HOME = homeDir;
  process.env.NAKAMA_DESKTOP = "1";
  // Keep the real `gh` on this machine out of the lookup.
  process.env.NAKAMA_DISABLE_FIX_PATH = "1";
  process.env.PATH = binDir;
});

afterEach(() => {
  restore("NAKAMA_DESKTOP", saved.desktop);
  restore("NAKAMA_DISABLE_FIX_PATH", saved.fixPath);
  restore("HOME", saved.home);
  restore("PATH", saved.path);
  rmSync(binDir, { force: true, recursive: true });
  rmSync(homeDir, { force: true, recursive: true });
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

describe("github clone route", () => {
  // The fake git is a shell script, which Windows cannot run.
  test.skipIf(process.platform === "win32")(
    "clones a GitHub repository into ~/code",
    async () => {
      // `git clone -- <url> <target>`: check out main, note the URL.
      fakeBin(
        "git",
        '/bin/mkdir "$4/.git"; echo "ref: refs/heads/main" > "$4/.git/HEAD"; echo "$3" > "$4/cloned-from"'
      );

      const response = await cloneRepository(
        "https://github.com/acme/billing-api.git"
      );

      const project = {
        absolutePath: path.join(homeDir, "code", "billing-api"),
        branch: "main",
        name: "billing-api",
        path: "~/code/billing-api",
      };

      expect(response.status).toBe(201);
      expect(await response.json()).toEqual({ project });
      expect(await listProjects()).toEqual({ projects: [project] });
      expect(
        readFileSync(
          path.join(homeDir, "code", "billing-api", "cloned-from"),
          "utf8"
        ).trim()
      ).toBe("https://github.com/acme/billing-api.git");
    }
  );

  test("refuses a URL that is not GitHub", async () => {
    fakeBin("git", "exit 0");

    const response = await cloneRepository("file:///etc/billing-api.git");

    expect(response.status).toBe(400);
    expect(existsSync(path.join(homeDir, "code"))).toBe(false);
  });

  test("keeps a folder that already exists", async () => {
    const target = path.join(homeDir, "code", "billing-api");

    mkdirSync(target, { recursive: true });
    writeFileSync(path.join(target, "notes.txt"), "keep");
    fakeBin("git", "exit 0");

    const response = await cloneRepository(
      "git@github.com:acme/billing-api.git"
    );

    expect(response.status).toBe(409);
    expect(readFileSync(path.join(target, "notes.txt"), "utf8")).toBe("keep");
    expect(await listProjects()).toEqual({ projects: [] });
  });

  test("adds a folder that already holds the same repository", async () => {
    const target = path.join(homeDir, "code", "billing-api");

    mkdirSync(path.join(target, ".git"), { recursive: true });
    writeFileSync(path.join(target, ".git", "HEAD"), "ref: refs/heads/dev\n");
    writeFileSync(
      path.join(target, ".git", "config"),
      '[remote "origin"]\n\turl = git@github.com:Acme/billing-api.git\n'
    );

    const response = await cloneRepository(
      "https://github.com/acme/billing-api"
    );

    const project = {
      absolutePath: target,
      branch: "dev",
      name: "billing-api",
      path: "~/code/billing-api",
    };

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ project });
    expect(await listProjects()).toEqual({ projects: [project] });
  });

  // The fake git is a shell script, which Windows cannot run.
  test.skipIf(process.platform === "win32")(
    "removes the folder when git fails",
    async () => {
      fakeBin(
        "git",
        'touch "$4/partial"; echo "fatal: token=secret" >&2; exit 128'
      );

      const response = await cloneRepository(
        "https://github.com/acme/billing-api"
      );

      expect(response.status).toBe(502);
      expect(await response.text()).not.toContain("secret");
      expect(existsSync(path.join(homeDir, "code", "billing-api"))).toBe(false);
      expect(await listProjects()).toEqual({ projects: [] });
    }
  );

  test("is not served outside the desktop app", async () => {
    delete process.env.NAKAMA_DESKTOP;
    fakeBin("git", "exit 0");

    const response = await cloneRepository(
      "https://github.com/acme/billing-api.git"
    );

    expect(response.status).toBe(404);
    expect(existsSync(path.join(homeDir, "code"))).toBe(false);
  });
});

describe("code projects route", () => {
  test("adds a local folder once", async () => {
    const folder = path.join(homeDir, "work", "padalang");

    mkdirSync(path.join(folder, ".git"), { recursive: true });
    writeFileSync(path.join(folder, ".git", "HEAD"), "ref: refs/heads/main\n");

    const project = {
      absolutePath: folder,
      branch: "main",
      name: "padalang",
      path: "~/work/padalang",
    };

    const first = await addProject(folder);

    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ project });

    const again = await addProject(folder);

    expect(again.status).toBe(200);
    expect(await listProjects()).toEqual({ projects: [project] });
  });

  test("refuses a relative path", async () => {
    const response = await addProject("work/padalang");

    expect(response.status).toBe(400);
    expect(await listProjects()).toEqual({ projects: [] });
  });

  test("refuses a folder that does not exist", async () => {
    const response = await addProject(path.join(homeDir, "gone"));

    expect(response.status).toBe(404);
    expect(await listProjects()).toEqual({ projects: [] });
  });

  test("refuses a file", async () => {
    const file = path.join(homeDir, "notes.txt");

    writeFileSync(file, "notes");

    const response = await addProject(file);

    expect(response.status).toBe(400);
    expect(await listProjects()).toEqual({ projects: [] });
  });

  test("is not served outside the desktop app", async () => {
    delete process.env.NAKAMA_DESKTOP;

    const response = await addProject(homeDir);

    expect(response.status).toBe(404);
  });
});

describe("code project removal", () => {
  test("takes a project off the list and keeps its folder", async () => {
    const folder = path.join(homeDir, "work", "padalang");

    mkdirSync(folder, { recursive: true });
    expect((await addProject(folder)).status).toBe(200);

    const response = await removeProject(folder);

    expect(response.status).toBe(204);
    expect(await listProjects()).toEqual({ projects: [] });
    expect(existsSync(folder)).toBe(true);
  });

  test("answers 404 for a folder that is not in the list", async () => {
    const response = await removeProject(path.join(homeDir, "work", "gone"));

    expect(response.status).toBe(404);
  });

  test("is not served outside the desktop app", async () => {
    delete process.env.NAKAMA_DESKTOP;

    const response = await removeProject(homeDir);

    expect(response.status).toBe(404);
  });
});
