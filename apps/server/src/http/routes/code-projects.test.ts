import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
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
import {
  loginUserSession,
  seedOrgAdmin,
  setupFreshInstallSession,
} from "../test-session-helpers";

setupTestConfigDir("nakama-code-projects-test-");

const BASE = "http://localhost:4310";

const saved = {
  desktop: process.env.NAKAMA_DESKTOP,
  home: process.env.HOME,
};

let homeDir: string;

function restore(key: string, value: string | undefined) {
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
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

async function startFromScratch() {
  const databaseAdapter = createInMemoryDatabaseAdapter();
  const { app } = createMinimalHonoApp({ databaseAdapter });

  const session = await setupFreshInstallSession(
    app,
    databaseAdapter,
    "admin@org.com"
  );

  return app.fetch(
    new Request(`${BASE}/v1/code/projects/scratch`, {
      headers: session.headers(
        { "X-CSRF-Token": session.csrfToken },
        session.orgId!
      ),
      method: "POST",
    })
  );
}

function todaysScratchName() {
  const today = new Date();
  const month = String(today.getMonth() + 1).padStart(2, "0");
  const day = String(today.getDate()).padStart(2, "0");

  return `scratch-${today.getFullYear()}-${month}-${day}`;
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

async function memberRequest(
  pathname: string,
  init: { body?: string; method: string }
) {
  const databaseAdapter = createInMemoryDatabaseAdapter();
  const { app } = createMinimalHonoApp({ databaseAdapter });

  await setupFreshInstallSession(app, databaseAdapter, "admin@org.com");

  const member = await seedOrgAdmin(databaseAdapter, {
    email: "member@org.com",
    orgId: "org_code_member",
    role: "member",
    userId: "user_code_member",
  });

  const session = await loginUserSession(
    app,
    member.email,
    member.password,
    member.orgId
  );

  return app.fetch(
    new Request(`${BASE}${pathname}`, {
      ...init,
      headers: session.headers(
        {
          "content-type": "application/json",
          "X-CSRF-Token": session.csrfToken,
        },
        member.orgId
      ),
    })
  );
}

beforeEach(() => {
  rmSync(path.join(getUserConfigDir(), "code-projects.json"), { force: true });
  // Real path, as the route resolves a picked folder: macOS tmp is a symlink.
  homeDir = realpathSync(mkdtempSync(path.join(tmpdir(), "nakama-fake-home-")));
  process.env.HOME = homeDir;
  process.env.NAKAMA_DESKTOP = "1";
});

afterEach(() => {
  restore("NAKAMA_DESKTOP", saved.desktop);
  restore("HOME", saved.home);
  rmSync(homeDir, { force: true, recursive: true });
});

describe("code projects route", () => {
  test("adds a local folder once", async () => {
    const folder = path.join(homeDir, "work", "padalang");

    mkdirSync(path.join(folder, ".git"), { recursive: true });
    writeFileSync(path.join(folder, ".git", "HEAD"), "ref: refs/heads/main\n");

    const project = {
      absolutePath: folder,
      branch: "main",
      isGit: true,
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

  test("lists the other projects when one folder cannot be read", async () => {
    const folder = path.join(homeDir, "work", "padalang");
    const file = path.join(homeDir, "notes.txt");

    mkdirSync(folder, { recursive: true });
    writeFileSync(file, "not a folder");
    writeFileSync(
      path.join(getUserConfigDir(), "code-projects.json"),
      JSON.stringify({
        projects: [
          // A path under a file: stat fails with ENOTDIR, not ENOENT.
          { name: "broken", path: path.join(file, "broken") },
          { name: "padalang", path: folder },
        ],
      })
    );

    expect(await listProjects()).toEqual({
      projects: [
        {
          absolutePath: folder,
          branch: null,
          isGit: false,
          name: "padalang",
          path: "~/work/padalang",
        },
      ],
    });
  });

  test("refuses a member who is not an admin", async () => {
    const folder = path.join(homeDir, "work", "padalang");

    mkdirSync(folder, { recursive: true });

    const response = await memberRequest("/v1/code/projects", {
      body: JSON.stringify({ path: folder }),
      method: "POST",
    });

    expect(response.status).toBe(403);
    expect(await listProjects()).toEqual({ projects: [] });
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

  test("refuses a member who is not an admin", async () => {
    const folder = path.join(homeDir, "work", "padalang");

    mkdirSync(folder, { recursive: true });
    expect((await addProject(folder)).status).toBe(200);

    const response = await memberRequest(
      `/v1/code/projects?path=${encodeURIComponent(folder)}`,
      { method: "DELETE" }
    );

    expect(response.status).toBe(403);
    expect((await listProjects()).projects).toHaveLength(1);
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

describe("scratch project route", () => {
  test("makes today's scratch folder in ~/code once", async () => {
    const name = todaysScratchName();

    const project = {
      absolutePath: path.join(homeDir, "code", name),
      branch: null,
      isGit: false,
      name,
      path: `~/code/${name}`,
    };

    const first = await startFromScratch();

    expect(first.status).toBe(201);
    expect(await first.json()).toEqual({ project });
    expect(existsSync(project.absolutePath)).toBe(true);

    writeFileSync(path.join(project.absolutePath, "notes.txt"), "keep");

    const again = await startFromScratch();

    expect(again.status).toBe(200);
    expect(await listProjects()).toEqual({ projects: [project] });
    expect(
      readFileSync(path.join(project.absolutePath, "notes.txt"), "utf8")
    ).toBe("keep");
  });

  test("refuses when a file holds the scratch name", async () => {
    mkdirSync(path.join(homeDir, "code"));
    writeFileSync(path.join(homeDir, "code", todaysScratchName()), "");

    const response = await startFromScratch();

    expect(response.status).toBe(409);
    expect(await listProjects()).toEqual({ projects: [] });
  });

  test("refuses a member who is not an admin", async () => {
    const response = await memberRequest("/v1/code/projects/scratch", {
      method: "POST",
    });

    expect(response.status).toBe(403);
    expect(existsSync(path.join(homeDir, "code"))).toBe(false);
  });

  test("is not served outside the desktop app", async () => {
    delete process.env.NAKAMA_DESKTOP;

    const response = await startFromScratch();

    expect(response.status).toBe(404);
    expect(existsSync(path.join(homeDir, "code"))).toBe(false);
  });
});
