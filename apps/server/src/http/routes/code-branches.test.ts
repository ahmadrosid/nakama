import {
  afterEach,
  beforeEach,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type {
  CodeBranchCommitsResponse,
  CodeBranchesResponse,
  CodeSessionFolderResponse,
} from "@nakama/core";
import { withFolderLock } from "../../services/code-folders";
import { sessionTurnRegistry } from "../../services/session-turn-registry";
import { setupTestConfigDir } from "../../test-config-dir";
import {
  createScenario,
  restore,
  tempFolder,
  tempRepo,
  useCodeModeTestEnv,
} from "./code-session-test-helpers";

setDefaultTimeout(20_000);

setupTestConfigDir("nakama-code-branches-test-");

useCodeModeTestEnv();

const savedHome = process.env.HOME;

beforeEach(() => {
  process.env.HOME = tempFolder();
});

afterEach(() => restore("HOME", savedHome));

function git(cwd: string, ...args: string[]) {
  return execFileSync(
    "git",
    ["-c", "user.email=t@t", "-c", "user.name=t", ...args],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }
  ).trim();
}

function commit(cwd: string, file: string) {
  writeFileSync(path.join(cwd, file), file);
  git(cwd, "add", file);
  git(cwd, "commit", "-qm", `add ${file}`);
}

const branchOf = (cwd: string) => git(cwd, "branch", "--show-current");

async function scenario() {
  const project = tempRepo();
  git(project, "branch", "-M", "main");
  git(project, "switch", "-qc", "feature");
  commit(project, "feature.txt");
  git(project, "switch", "-q", "main");

  const base = await createScenario();
  await base.addProject(project);
  const query = `projectPath=${encodeURIComponent(project)}`;

  const list = async (extra = "") => {
    const response = await base.call(`/v1/code/branches?${query}${extra}`);
    expect(response.status).toBe(200);

    const body: CodeBranchesResponse = await response.json();

    return body;
  };

  const create = (name: string, folder = project) =>
    base.call("/v1/code/branches", "POST", { name, projectPath: folder });

  const switchTo = (name: string, folder = project) =>
    base.call("/v1/code/branches/switch", "POST", {
      name,
      projectPath: folder,
    });

  const remove = (name: string, head: string) =>
    base.call(`/v1/code/branches?${query}&name=${name}&head=${head}`, "DELETE");

  return { ...base, create, list, project, query, remove, switchTo };
}

test("lists the current branch first, with the commits not in main", async () => {
  const { call, list, query } = await scenario();
  const all = await list();

  expect(all).toMatchObject({
    changedFilesCount: 0,
    current: "main",
    main: "main",
    running: false,
  });
  expect(
    all.branches.map(({ commitsNotInMain, name }) => [name, commitsNotInMain])
  ).toEqual([
    ["main", 0],
    ["feature", 1],
  ]);
  expect((await list("&q=FEAT")).branches.map(({ name }) => name)).toEqual([
    "feature",
  ]);

  const commits = await call(`/v1/code/branches/commits?${query}&name=feature`);

  const body: CodeBranchCommitsResponse = await commits.json();
  expect(body).toEqual({ titles: ["add feature.txt"] });
});

test("switches, and creates a branch that keeps the changed files", async () => {
  const { create, list, project, switchTo } = await scenario();

  expect((await switchTo("feature")).status).toBe(204);
  expect(branchOf(project)).toBe("feature");

  writeFileSync(path.join(project, "draft.txt"), "draft");
  expect((await create("fix/title")).status).toBe(204);
  expect(branchOf(project)).toBe("fix/title");
  expect(readFileSync(path.join(project, "draft.txt"), "utf8")).toBe("draft");
  expect((await list()).changedFiles).toEqual(["draft.txt"]);

  for (const name of ["feature", "-x", "HEAD", "a..b", "@{-1}", "fix"]) {
    expect((await create(name)).status).toBe(409);
  }

  expect(branchOf(project)).toBe("fix/title");
});

test("refuses a switch that could lose or disturb work", async () => {
  const { call, createCodeSession, project, switchTo } = await scenario();

  const refuses = async (name = "feature") => {
    const head = git(project, "rev-parse", "HEAD");
    expect((await switchTo(name)).status).toBe(409);
    expect(git(project, "rev-parse", "HEAD")).toBe(head);
  };

  const draft = path.join(project, "draft.txt");
  writeFileSync(draft, "draft");
  await refuses();
  git(project, "clean", "-fq");

  const sessionId = await createCodeSession(project);
  sessionTurnRegistry.beginTurn(sessionId);
  await refuses();
  sessionTurnRegistry.cancelTurn(sessionId);

  writeFileSync(path.join(project, ".git", "MERGE_HEAD"), "");
  await refuses();
  execFileSync("rm", [path.join(project, ".git", "MERGE_HEAD")]);

  git(project, "switch", "-q", "--detach");
  commit(project, "loose.txt");
  await refuses();
  git(project, "switch", "-q", "main");

  const other = path.join(tempFolder(), "other");
  git(project, "worktree", "add", "-q", other, "feature");
  await refuses();
  await refuses("gone");

  const empty = tempFolder();
  git(empty, "init", "-q");
  expect(
    (await call("/v1/code/projects", "POST", { path: empty })).status
  ).toBe(200);
  expect((await switchTo("main", empty)).status).toBe(409);
});

test("a message and a switch in one folder cannot overlap", async () => {
  const { agent, call, createCodeSession, project } = await scenario();
  const sessionId = await createCodeSession(project);

  const send = () =>
    call(`/v1/sessions/${sessionId}/messages`, "POST", { message: "hi" });

  await withFolderLock(project, async () => {
    expect((await send()).status).toBe(409);
  });
  expect(sessionTurnRegistry.isActive(sessionId)).toBe(false);
  expect((await send()).status).toBe(200);
  expect(await agent.isFolderRunning(project)).toBe(false);
});

test("a project below the repository's root shares its lock and its turns", async () => {
  const { addProject, createCodeSession, project, switchTo } = await scenario();
  const sub = path.join(project, "packages");
  mkdirSync(sub);
  commit(project, "packages/a.txt");
  await addProject(sub);
  const sessionId = await createCodeSession(sub);
  sessionTurnRegistry.beginTurn(sessionId);

  expect((await switchTo("feature")).status).toBe(409);
  sessionTurnRegistry.cancelTurn(sessionId);
  expect((await switchTo("feature")).status).toBe(204);
});

test("a switch that would delete the project's folder is refused", async () => {
  const { addProject, call, project, switchTo } = await scenario();
  const sub = path.join(project, "packages");
  mkdirSync(sub);
  commit(project, "packages/a.txt");
  git(project, "branch", "with-folder");
  await addProject(sub);

  expect((await switchTo("feature", sub)).status).toBe(409);

  const created = await call("/v1/code/branches", "POST", {
    base: "feature",
    name: "new",
    projectPath: sub,
  });

  expect(created.status).toBe(409);
  expect(branchOf(project)).toBe("main");
  expect(existsSync(path.join(sub, "a.txt"))).toBe(true);
  expect((await switchTo("with-folder", sub)).status).toBe(204);

  // Ignored by Git, so a switch leaves it.
  const ignored = path.join(project, "local");
  mkdirSync(ignored);
  writeFileSync(path.join(project, ".git", "info", "exclude"), "local\n");
  await addProject(ignored);
  expect((await switchTo("feature", ignored)).status).toBe(204);
  expect(existsSync(ignored)).toBe(true);
});

test("a worktree session switches its own folder only", async () => {
  const { call, project } = await scenario();

  const started = await call("/v1/code/sessions", "POST", {
    projectPath: project,
    worktree: true,
  });

  const { sessionId }: { sessionId: string } = await started.json();

  const folder = async () => {
    const response = await call(`/v1/code/sessions/${sessionId}/folder`);

    const body: CodeSessionFolderResponse = await response.json();

    return body;
  };

  const before = await folder();
  expect(before.project).toBe(path.basename(project));
  expect(before.branch).toBe(`nakama/${before.worktree}`);

  const response = await call("/v1/code/branches/switch", "POST", {
    name: "feature",
    sessionId,
  });

  expect(response.status).toBe(204);
  expect((await folder()).branch).toBe("feature");
  expect(branchOf(project)).toBe("main");
});

test("a named worktree is a target of its own", async () => {
  const { call, create, project, query } = await scenario();

  const made = await call("/v1/code/worktrees", "POST", {
    base: "main",
    name: "login",
    projectPath: project,
  });

  expect(made.status).toBe(204);

  const read = async (worktree: string) =>
    call(`/v1/code/branches?${query}&worktree=${worktree}`);

  const body: CodeBranchesResponse = await (await read("login")).json();
  expect(body.current).toBe("nakama/login");
  expect((await read("gone")).status).toBe(409);

  const switched = await call("/v1/code/branches/switch", "POST", {
    name: "feature",
    projectPath: project,
    worktree: "login",
  });

  expect(switched.status).toBe(204);

  const after: CodeBranchesResponse = await (await read("login")).json();
  expect(after.current).toBe("feature");
  expect(branchOf(project)).toBe("main");
  expect((await create("from-main")).status).toBe(204);
});

test("a new branch starts from the base, and only without changed files", async () => {
  const { call, project } = await scenario();

  const create = async (name: string, base: string) =>
    (
      await call("/v1/code/branches", "POST", {
        base,
        name,
        projectPath: project,
      })
    ).status;

  expect(await create("one", "feature")).toBe(204);
  expect(branchOf(project)).toBe("one");
  expect(git(project, "rev-parse", "one")).toBe(
    git(project, "rev-parse", "feature")
  );

  writeFileSync(path.join(project, "draft.txt"), "draft");
  expect(await create("two", "main")).toBe(409);
  expect(await create("two", "gone")).toBe(409);
  expect(branchOf(project)).toBe("one");
  expect(await create("two", "one")).toBe(204);
  expect(branchOf(project)).toBe("two");
});

test("deletes only a branch that is not main, not open and not changed", async () => {
  const { list, project, remove } = await scenario();

  const headOf = async (name: string) =>
    (await list()).branches.find((branch) => branch.name === name)?.head ?? "";

  const old = await headOf("feature");
  expect((await remove("main", await headOf("main"))).status).toBe(409);

  const other = path.join(tempFolder(), "other");
  git(project, "worktree", "add", "-q", other, "feature");
  expect((await remove("feature", old)).status).toBe(409);
  commit(other, "more.txt");
  git(project, "worktree", "remove", other);
  expect(existsSync(other)).toBe(false);

  expect((await remove("feature", old)).status).toBe(409);
  expect((await remove("feature", await headOf("feature"))).status).toBe(204);
  expect(await headOf("feature")).toBe("");
});

test("with no main branch and a detached HEAD, no branch is deleted", async () => {
  const { list, project, remove } = await scenario();
  git(project, "branch", "-M", "main", "develop");
  git(project, "switch", "-q", "--detach");

  const head = async (name: string) => {
    const { branches, main } = await list();

    return { head: branches.find((item) => item.name === name)?.head, main };
  };

  for (const name of ["feature", "develop"]) {
    const { head: seen = "", main } = await head(name);
    expect(main).toBeNull();
    expect((await remove(name, seen)).status).toBe(409);
    expect((await head(name)).head).toBe(seen);
  }

  git(project, "switch", "-q", "develop");
  const { head: seen = "" } = await head("feature");
  expect((await remove("feature", seen)).status).toBe(204);
});

test("a folder without Git still names its project", async () => {
  const { addProject, call, createCodeSession } = await scenario();
  const plain = tempFolder();
  await addProject(plain);
  const sessionId = await createCodeSession(plain);
  const response = await call(`/v1/code/sessions/${sessionId}/folder`);

  const body: CodeSessionFolderResponse = await response.json();
  expect(body).toEqual({
    branch: null,
    isGit: false,
    project: path.basename(plain),
    worktree: null,
  });
});
