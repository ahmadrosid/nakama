import {
  afterEach,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import type { ListSessionsResponse } from "@nakama/core";
import { setupTestConfigDir } from "../../test-config-dir";
import {
  createScenario,
  restore,
  tempFolder,
  tempRepo,
  useCodeModeTestEnv,
} from "./code-session-test-helpers";

// Each test starts many Git processes, which are slow on Windows.
setDefaultTimeout(20_000);

setupTestConfigDir("nakama-code-worktrees-test-");

useCodeModeTestEnv();

const savedHome = process.env.HOME;

let worktrees = "";

beforeEach(() => {
  const home = tempFolder();
  process.env.HOME = home;
  worktrees = path.join(home, "code", ".nakama-worktrees");
});

afterEach(() => restore("HOME", savedHome));

function git(cwd: string, ...args: string[]) {
  return execFileSync(
    "git",
    ["-c", "user.email=t@t", "-c", "user.name=t", ...args],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }
  ).trim();
}

/** Git on Windows can check a file out with CRLF line ends. */
function readText(file: string) {
  return readFileSync(file, "utf8").replaceAll("\r\n", "\n");
}

function commitFile(repo: string, file: string, content: string) {
  mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  writeFileSync(path.join(repo, file), content);
  git(repo, "add", file);
  git(repo, "commit", "-qm", file);
}

/** A project whose origin has one commit the project does not have yet. */
function repoBehindOrigin() {
  const origin = tempRepo();
  const project = path.join(tempFolder(), "my app");
  git(origin, "clone", "-q", origin, project);
  commitFile(origin, "new.txt", "from origin");

  return { origin, project };
}

function leftovers(project: string) {
  return {
    branches: git(project, "branch", "--list", "nakama/*"),
    folders: existsSync(worktrees) ? readdirSync(worktrees) : [],
    records: git(project, "worktree", "list").split("\n").length,
  };
}

const NOTHING_LEFT = { branches: "", folders: [], records: 1 };

async function scenario(project: string) {
  const base = await createScenario();
  await base.addProject(project);

  const start = (folder = project) =>
    base.call("/v1/code/sessions", "POST", {
      projectPath: folder,
      worktree: true,
    });

  const startSession = async () => {
    const response = await start();
    expect(response.status).toBe(201);

    // SAFETY: the route returns CreateCodeSessionResponse.
    const { sessionId } = (await response.json()) as { sessionId: string };
    const record = await base.databaseAdapter.getSession(sessionId);

    return { root: record?.codingWorkspaceRoot ?? "", sessionId };
  };

  const list = async () => {
    const response = await base.call(
      `/v1/code/sessions?projectPath=${encodeURIComponent(project)}`
    );

    // SAFETY: the route returns ListSessionsResponse.
    return ((await response.json()) as ListSessionsResponse).sessions.map(
      ({ id }) => id
    );
  };

  const remove = (sessionId: string) =>
    base.call(`/v1/sessions/${sessionId}?purge=true`, "DELETE");

  return { ...base, list, remove, start, startSession };
}

describe("code session worktrees", () => {
  test("starts from origin's latest commit and leaves the project as it is", async () => {
    const { project } = repoBehindOrigin();
    writeFileSync(path.join(project, "f.txt"), "not committed");
    const branch = git(project, "branch", "--show-current");
    const head = git(project, "rev-parse", "HEAD");
    const { call, list, startSession } = await scenario(project);

    const first = await startSession();
    const second = await startSession();

    expect(first.root.startsWith(worktrees)).toBe(true);
    expect(second.root).not.toBe(first.root);
    expect(readFileSync(path.join(first.root, "new.txt"), "utf8")).toBe(
      "from origin"
    );
    expect(readText(path.join(first.root, "f.txt"))).toBe("a\nb\n");
    expect(git(first.root, "branch", "--show-current")).toStartWith("nakama/");

    expect(git(project, "branch", "--show-current")).toBe(branch);
    expect(git(project, "rev-parse", "HEAD")).toBe(head);
    expect(readFileSync(path.join(project, "f.txt"), "utf8")).toBe(
      "not committed"
    );

    // A chat shows in the list from its first message.
    for (const { sessionId } of [first, second]) {
      await call(`/v1/sessions/${sessionId}/messages`, "POST", {
        message: "hi",
      });
    }

    expect((await list()).sort()).toEqual(
      [first.sessionId, second.sessionId].sort()
    );
  });

  test("the agent, its sub-agent, a branch and the changes use the worktree", async () => {
    const { project } = repoBehindOrigin();

    const { call, callToolNext, databaseAdapter, startSession } =
      await scenario(project);

    const { root, sessionId } = await startSession();

    callToolNext({
      arguments: { content: "agent", path: "f.txt" },
      id: "call-1",
      name: "write_file",
    });

    expect(
      (
        await call(`/v1/sessions/${sessionId}/messages`, "POST", {
          message: "write",
        })
      ).status
    ).toBe(200);
    expect(readFileSync(path.join(root, "f.txt"), "utf8").trim()).toBe("agent");
    expect(readText(path.join(project, "f.txt"))).toBe("a\nb\n");

    const changes = await call(`/v1/code/sessions/${sessionId}/changes`);
    const body = await changes.text();
    expect(body).toContain("f.txt");
    expect(body).toContain("nakama/");

    callToolNext({
      arguments: { task: "check" },
      id: "call-2",
      name: "sub_agent",
    });
    await call(`/v1/sessions/${sessionId}/messages`, "POST", {
      message: "delegate",
    });

    await call(`/v1/sessions/${sessionId}/branch`, "POST", {
      messageIndex: 0,
    });

    const related = await databaseAdapter.listChildSessions(sessionId);
    expect(related).toHaveLength(2);

    for (const session of related) {
      expect(session.codingWorkspaceRoot).toBe(root);
      expect(session.codingProjectRoot).toBe(project);
    }
  });

  test("copies only the env files that Git ignores in both folders", async () => {
    const { origin, project } = repoBehindOrigin();
    commitFile(origin, ".gitignore", ".env\n.env.local\n.env.link\n");
    commitFile(origin, ".env.example", "tracked");
    git(project, "pull", "-q");
    writeFileSync(path.join(project, ".env"), "KEY=1", { mode: 0o600 });
    writeFileSync(path.join(project, ".env.local"), "KEY=2");
    writeFileSync(path.join(project, ".env.example"), "changed here");
    writeFileSync(path.join(project, ".env.untracked"), "KEY=3");
    symlinkSync("/etc/hosts", path.join(project, ".env.link"));
    // No longer ignored on the branch the worktree starts from.
    commitFile(origin, ".gitignore", ".env\n");

    const { root } = await (await scenario(project)).startSession();

    expect(readFileSync(path.join(root, ".env"), "utf8")).toBe("KEY=1");
    expect(readFileSync(path.join(root, ".env.example"), "utf8")).toBe(
      "tracked"
    );
    expect(
      readdirSync(root).filter((name) => name.startsWith(".env"))
    ).toHaveLength(2);
    expect(git(root, "status", "--porcelain")).toBe("");
  });

  test("a project inside a repository works in the same folder of the worktree", async () => {
    const { origin, project } = repoBehindOrigin();
    commitFile(origin, "apps/web/a.txt", "a");
    git(project, "pull", "-q");
    commitFile(project, "apps/local/b.txt", "only here");

    const { addProject, databaseAdapter, start, startSession } = await scenario(
      path.join(project, "apps/web")
    );

    const { root, sessionId } = await startSession();
    expect(root).toEndWith(path.join("apps", "web"));
    expect(existsSync(path.join(root, "a.txt"))).toBe(true);
    await databaseAdapter.deleteSession(sessionId);
    const before = leftovers(project);

    const local = path.join(project, "apps/local");
    await addProject(local);
    expect((await start(local)).status).toBe(409);
    expect(leftovers(project)).toEqual(before);
  });

  test("a repository with no origin starts from its own commit", async () => {
    const project = tempRepo();
    const { root } = await (await scenario(project)).startSession();

    expect(git(root, "rev-parse", "HEAD")).toBe(
      git(project, "rev-parse", "HEAD")
    );
  });

  test("a failure makes no session, folder or branch", async () => {
    const { origin, project } = repoBehindOrigin();
    const { addProject, databaseAdapter, start } = await scenario(project);
    rmSync(origin, { force: true, recursive: true });

    expect((await start()).status).toBe(409);
    expect(leftovers(project)).toEqual(NOTHING_LEFT);
    expect(await databaseAdapter.listSessions()).toEqual([]);

    const plain = tempFolder();
    await addProject(plain);
    expect((await start(plain)).status).toBe(409);

    git(plain, "init", "-q");
    expect((await start(plain)).status).toBe(409);
  });

  test("a chat that cannot start takes its worktree away", async () => {
    const project = tempRepo();
    const { call } = await scenario(project);

    const response = await call("/v1/code/sessions", "POST", {
      model: "no-such-provider::model",
      projectPath: project,
      worktree: true,
    });

    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(leftovers(project)).toEqual(NOTHING_LEFT);
  });

  test("deleting the chat removes a clean worktree and keeps its branch", async () => {
    const project = tempRepo();
    const { remove, startSession } = await scenario(project);
    const { root, sessionId } = await startSession();
    const branch = git(root, "branch", "--show-current");
    commitFile(root, "done.txt", "done");

    expect((await remove(sessionId)).status).toBe(204);
    expect(existsSync(root)).toBe(false);
    expect(git(project, "show", `${branch}:done.txt`)).toBe("done");
    expect(git(project, "worktree", "list").split("\n")).toHaveLength(1);
  });

  test("deleting the chat keeps a worktree with unsaved work", async () => {
    const project = tempRepo();
    const { databaseAdapter, remove, startSession } = await scenario(project);
    const dirty = await startSession();
    writeFileSync(path.join(dirty.root, "draft.txt"), "draft");
    const detached = await startSession();
    git(detached.root, "checkout", "-q", "--detach");
    commitFile(detached.root, "lost.txt", "on no branch");

    for (const { root, sessionId } of [dirty, detached]) {
      const response = await remove(sessionId);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        keptWorktree: `~/code/.nakama-worktrees/${path.basename(root)}`,
      });
      expect(existsSync(root)).toBe(true);
    }

    expect(await databaseAdapter.listSessions()).toEqual([]);
  });

  test("a worktree stays while a branch of the chat uses it", async () => {
    const project = tempRepo();

    const { call, databaseAdapter, remove, startSession } =
      await scenario(project);

    const { root, sessionId } = await startSession();
    await call(`/v1/sessions/${sessionId}/messages`, "POST", { message: "hi" });
    await call(`/v1/sessions/${sessionId}/branch`, "POST", { messageIndex: 0 });
    const [branch] = await databaseAdapter.listChildSessions(sessionId);

    expect((await remove(sessionId)).status).toBe(204);
    expect(existsSync(root)).toBe(true);
    expect((await remove(branch?.id ?? "")).status).toBe(204);
    expect(existsSync(root)).toBe(false);
  });

  test("a chat in the project itself never removes the project", async () => {
    const project = tempRepo();
    const { createCodeSession, remove } = await scenario(project);

    expect((await remove(await createCodeSession(project))).status).toBe(204);
    expect(existsSync(path.join(project, "f.txt"))).toBe(true);
  });

  test("the chat stops when its project is removed or its worktree is gone", async () => {
    const project = tempRepo();
    const { addProject, call, startSession } = await scenario(project);
    const { root, sessionId } = await startSession();
    const changes = `/v1/code/sessions/${sessionId}/changes`;

    const send = () =>
      call(`/v1/sessions/${sessionId}/messages`, "POST", { message: "hi" });

    await call(
      `/v1/code/projects?path=${encodeURIComponent(project)}`,
      "DELETE"
    );
    expect((await call(changes)).status).toBe(409);
    expect((await send()).status).toBe(409);

    await addProject(project);
    expect((await call(changes)).status).toBe(200);

    rmSync(root, { force: true, recursive: true });
    expect((await call(changes)).status).toBe(409);
    expect((await send()).status).toBe(409);
  });

  test("removing another project keeps the worktree chat's job", async () => {
    const project = tempRepo();
    const other = tempFolder();

    const { addProject, call, callToolNext, codeTerminals, startSession } =
      await scenario(project);

    await addProject(other);
    const { sessionId } = await startSession();

    callToolNext({
      arguments: { background: true, command: "sleep 30" },
      id: "call-1",
      name: "bash",
    });
    await call(`/v1/sessions/${sessionId}/messages`, "POST", {
      message: "run",
    });

    // SAFETY: the route returns SessionJobsResponse.
    const jobs = async () =>
      (await (await call(`/v1/sessions/${sessionId}/jobs`)).json()) as {
        jobs: object[];
      };

    expect((await jobs()).jobs).toHaveLength(1);
    await call(`/v1/code/projects?path=${encodeURIComponent(other)}`, "DELETE");
    expect((await jobs()).jobs).toHaveLength(1);

    await call(
      `/v1/code/projects?path=${encodeURIComponent(project)}`,
      "DELETE"
    );
    expect((await jobs()).jobs).toHaveLength(0);
    codeTerminals.closeSession(sessionId);
  });
});
