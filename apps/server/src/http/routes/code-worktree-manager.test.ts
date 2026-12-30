import { expect, setDefaultTimeout, spyOn, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import {
  type CodeWorktreeStatusResponse,
  type CodeWorktreesResponse,
  cleanWorktreeName,
  type ListSessionsResponse,
} from "@nakama/core";
import { sessionTurnRegistry } from "../../services/session-turn-registry";
import { setupTestConfigDir } from "../../test-config-dir";
import {
  createScenario,
  tempFolder,
  useCodeModeTestEnv,
} from "./code-session-test-helpers";
import {
  commit,
  git,
  scenario,
  useWorktreeTestHome,
} from "./code-worktree-test-helpers";

setDefaultTimeout(30_000);

setupTestConfigDir("nakama-code-worktree-manager-test-");

useCodeModeTestEnv();

useWorktreeTestHome();

test("makes a named worktree from the picked branch, and keeps it with no session", async () => {
  const { call, create, folderOf, list, project, purge, query, sessionIn } =
    await scenario();

  git(project, "switch", "-qc", "feature");
  commit(project, "feature.txt");
  git(project, "switch", "-q", "main");

  expect((await create("Fix the Login!", "feature")).status).toBe(204);
  const root = folderOf("fix-the-login");
  expect(existsSync(path.join(root, "feature.txt"))).toBe(true);
  expect(git(root, "branch", "--show-current")).toBe("nakama/fix-the-login");
  expect(git(project, "branch", "--show-current")).toBe("main");

  const sessionId = await sessionIn("fix-the-login");
  await call(`/v1/sessions/${sessionId}/messages`, "POST", { message: "hi" });
  const listed = await call(`/v1/code/sessions?${query}`);
  const { sessions }: ListSessionsResponse = await listed.json();
  expect(sessions.map(({ worktree }) => worktree)).toEqual([
    { name: "fix-the-login", path: root },
  ]);

  expect((await purge(sessionId)).status).toBe(204);
  expect(await list()).toEqual([
    {
      absolutePath: root,
      branch: "nakama/fix-the-login",
      missing: false,
      name: "fix-the-login",
      running: false,
      sessionCount: 0,
    },
  ]);
});

test("refuses a used name, an unknown base and an empty name, and leaves nothing", async () => {
  const { create, folderOf, list, project } = await scenario();

  const both = await Promise.all([create("same"), create("same")]);
  expect(both.map(({ status }) => status).toSorted()).toEqual([204, 409]);
  expect(existsSync(folderOf("same"))).toBe(true);

  expect((await create("same")).status).toBe(409);
  expect((await create("other", "gone")).status).toBe(409);
  expect((await create("!!")).status).toBe(400);
  git(project, "branch", "nakama/taken");
  expect((await create("taken")).status).toBe(409);
  expect(existsSync(folderOf("taken"))).toBe(false);
  expect((await list()).map(({ name }) => name)).toEqual(["same"]);
});

test("a project with no commit starts in an empty worktree, also with files", async () => {
  const { addProject, call } = await createScenario();
  const project = tempFolder();
  git(project, "init", "-q", "-b", "main");
  await addProject(project);
  const query = `projectPath=${encodeURIComponent(project)}`;

  const create = async (name: string, base = "main") =>
    (
      await call("/v1/code/worktrees", "POST", {
        base,
        name,
        projectPath: project,
      })
    ).status;

  const list = async () => {
    const body: CodeWorktreesResponse = await (
      await call(`/v1/code/worktrees?${query}`)
    ).json();

    return body.worktrees;
  };

  const remove = async (name: string) => {
    const status: CodeWorktreeStatusResponse = await (
      await call(`/v1/code/worktrees/status?${query}&name=${name}`)
    ).json();

    const { status: code } = await call(
      `/v1/code/worktrees?${query}&name=${name}&snapshot=${status.snapshot}`,
      "DELETE"
    );

    return { branch: status.branch, code };
  };

  writeFileSync(path.join(project, "draft.txt"), "draft");
  expect(await create("first", "gone")).toBe(409);
  expect(await create("first")).toBe(204);
  expect(await create("unused")).toBe(204);
  expect(await remove("unused")).toEqual({ branch: null, code: 200 });

  const root = (await list())[0]?.absolutePath ?? "";
  expect(readdirSync(root)).toEqual([".git"]);
  commit(root, "a.txt");
  expect(git(root, "branch", "--show-current")).toBe("nakama/first");
  expect(await create("second", "nakama/first")).toBe(204);
  expect(await remove("first")).toEqual({ branch: "nakama/first", code: 200 });

  const started = await call("/v1/code/sessions", "POST", {
    projectPath: project,
    worktree: true,
  });

  expect(started.status).toBe(201);
  expect(existsSync(path.join(project, "draft.txt"))).toBe(true);
});

test("Initialize Git makes a repository, and never one inside another", async () => {
  const { addProject, call } = await createScenario();
  const project = tempFolder();
  writeFileSync(path.join(project, "draft.txt"), "draft");

  const init = (folder: string) =>
    call("/v1/code/projects/git", "POST", { path: folder });

  expect((await init(project)).status).toBe(404);
  expect(existsSync(path.join(project, ".git"))).toBe(false);

  await addProject(project);
  const response = await init(project);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ project: { isGit: true } });
  expect(git(project, "status", "--porcelain")).toBe("?? draft.txt");

  const inside = path.join(project, "apps");
  mkdirSync(inside);
  await addProject(inside);
  expect((await init(inside)).status).toBe(200);
  expect(existsSync(path.join(inside, ".git"))).toBe(false);
});

test("a worktree whose chat is gone stays in the list and can be used again", async () => {
  const { call, list, project, purge, sessionIn } = await scenario();

  const started = await call("/v1/code/sessions", "POST", {
    projectPath: project,
    worktree: true,
  });

  const { sessionId }: { sessionId: string } = await started.json();
  const [tree] = await list();
  const root = tree?.absolutePath ?? "";
  writeFileSync(path.join(root, "draft.txt"), "draft");

  expect((await purge(sessionId)).status).toBe(200);
  expect(await list()).toMatchObject([{ missing: false, sessionCount: 0 }]);

  const second = await sessionIn(tree?.name ?? "");
  const third = await sessionIn(tree?.name ?? "");
  expect(await list()).toMatchObject([{ sessionCount: 2 }]);
  rmSync(path.join(root, "draft.txt"));
  await purge(second);
  expect(existsSync(root)).toBe(true);
  await purge(third);
  expect(existsSync(root)).toBe(false);
});

test("Remove deletes the confirmed files and sessions, and keeps the branch", async () => {
  const {
    codeTerminals,
    create,
    databaseAdapter,
    folderOf,
    list,
    project,
    remove,
    sessionIn,
    status,
  } = await scenario();

  await create("one");
  const root = folderOf("one");
  const sessionId = await sessionIn("one");
  commit(root, "done.txt");
  const seen = await status("one");
  writeFileSync(path.join(root, "draft.txt"), "draft");

  expect((await remove("one", seen.snapshot)).status).toBe(409);
  expect(existsSync(root)).toBe(true);
  expect(await status("one")).toMatchObject({
    changedFiles: ["draft.txt"],
    changedFilesCount: 1,
    sessionCount: 1,
  });

  codeTerminals.create(sessionId, root, {});
  expect((await remove("one")).status).toBe(200);
  expect(codeTerminals.list(sessionId)).toEqual([]);
  expect(existsSync(root)).toBe(false);
  expect(await databaseAdapter.getSession(sessionId)).toBeNull();
  expect(git(project, "log", "-1", "--format=%s", "nakama/one")).toBe(
    "done.txt"
  );
  expect(await list()).toEqual([]);
});

test("Remove refuses a running session, another user's session, a lock and a saved project", async () => {
  const { addProject, create, databaseAdapter, folderOf, project, ...rest } =
    await scenario();

  const { remove, sessionIn } = rest;
  await create("one");
  const root = folderOf("one");

  const refuses = async () => {
    expect((await remove("one")).status).toBe(409);
    expect(existsSync(root)).toBe(true);
  };

  const sessionId = await sessionIn("one");
  sessionTurnRegistry.beginTurn(sessionId);
  await refuses();
  sessionTurnRegistry.cancelTurn(sessionId);

  git(project, "worktree", "lock", root);
  await refuses();
  git(project, "worktree", "unlock", root);

  await addProject(root);
  await refuses();
  await rest.call(
    `/v1/code/projects?path=${encodeURIComponent(root)}`,
    "DELETE"
  );

  const record = await databaseAdapter.getSession(sessionId);

  if (!record) {
    throw new Error("The session is gone.");
  }

  await databaseAdapter.upsertSession({
    ...record,
    id: "foreign",
    userId: null,
  });
  await refuses();
  expect(await databaseAdapter.getSession(sessionId)).not.toBeNull();
});

test("a worktree deleted in the terminal shows as missing, and Remove deletes its sessions", async () => {
  const {
    create,
    databaseAdapter,
    folderOf,
    list,
    project,
    remove,
    sessionIn,
    startIn,
  } = await scenario();

  await create("one");
  const sessionId = await sessionIn("one");
  rmSync(folderOf("one"), { recursive: true });
  expect(await list()).toMatchObject([{ missing: true, sessionCount: 1 }]);
  expect((await startIn("one")).status).toBe(409);

  git(project, "worktree", "prune");
  expect(await list()).toMatchObject([{ missing: true, sessionCount: 1 }]);
  expect((await remove("one")).status).toBe(200);
  expect(await databaseAdapter.getSession(sessionId)).toBeNull();
  expect(await list()).toEqual([]);
});

test("never lists or removes a worktree that Nakama did not make", async () => {
  const { call, list, project, query, startIn } = await scenario();
  const other = path.join(tempFolder(), `${path.basename(project)}-other`);
  git(project, "worktree", "add", "-q", "-b", "other", other);

  expect(await list()).toEqual([]);
  expect((await startIn("other")).status).toBe(409);

  for (const name of ["other", "", "..%2Fother"]) {
    const response = await call(
      `/v1/code/worktrees?${query}&name=${name}&snapshot=x`,
      "DELETE"
    );

    expect(response.status).toBeGreaterThanOrEqual(400);
  }

  expect(existsSync(other)).toBe(true);
});

test("a project in a subfolder works in the same folder of the worktree", async () => {
  const { create, databaseAdapter, folderOf, list, remove, sessionIn } =
    await scenario("packages/app");

  await create("one");
  const folder = path.join(folderOf("one"), "packages/app");
  const sessionId = await sessionIn("one");
  expect(
    (await databaseAdapter.getSession(sessionId))?.codingWorkspaceRoot
  ).toBe(folder);
  expect(await list()).toMatchObject([
    { absolutePath: folder, name: "one", sessionCount: 1 },
  ]);
  expect((await remove("one")).status).toBe(200);
  expect(existsSync(folderOf("one"))).toBe(false);
});

test("Remove refuses a file added to a new folder after the check", async () => {
  const { create, folderOf, remove, status } = await scenario();
  await create("one");
  const drafts = path.join(folderOf("one"), "drafts");
  mkdirSync(drafts);
  writeFileSync(path.join(drafts, "a.txt"), "a");

  const seen = await status("one");
  expect(seen.changedFiles).toEqual(["drafts/a.txt"]);
  writeFileSync(path.join(drafts, "b.txt"), "b");
  expect((await remove("one", seen.snapshot)).status).toBe(409);
  expect(existsSync(path.join(drafts, "b.txt"))).toBe(true);
});

test("a Git config that hides new files does not lose them", async () => {
  const { call, create, folderOf, project, purge, status } = await scenario();
  git(project, "config", "status.showUntrackedFiles", "no");
  await create("one");
  writeFileSync(path.join(folderOf("one"), "draft.txt"), "draft");
  expect((await status("one")).changedFiles).toEqual(["draft.txt"]);

  const started = await call("/v1/code/sessions", "POST", {
    projectPath: project,
    worktree: true,
  });

  const { sessionId }: { sessionId: string } = await started.json();

  const [root = ""] = readdirSync(path.dirname(folderOf("one")))
    .map((name) => path.join(path.dirname(folderOf("one")), name))
    .filter((folder) => folder !== folderOf("one"));

  const draft = path.join(root, "draft.txt");
  writeFileSync(draft, "draft");
  expect((await purge(sessionId)).status).toBe(200);
  expect(existsSync(draft)).toBe(true);
});

test("no session starts in a worktree while it is removed", async () => {
  const { agent, call, databaseAdapter, list, project, purge, startIn } =
    await scenario();

  const started = await call("/v1/code/sessions", "POST", {
    projectPath: project,
    worktree: true,
  });

  const { sessionId }: { sessionId: string } = await started.json();
  const name = (await list())[0]?.name ?? "";
  const during: number[] = [];

  const inUse = spyOn(agent, "isCodingWorkspaceInUse").mockImplementation(
    async () => {
      during.push((await startIn(name)).status);

      return false;
    }
  );

  expect((await purge(sessionId)).status).toBe(204);
  inUse.mockRestore();
  expect(during).toEqual([409]);
  expect(await list()).toEqual([]);
  expect(await databaseAdapter.listSessions()).toEqual([]);
});

test("a session saved after its worktree went is taken back", async () => {
  const { agent, create, databaseAdapter, folderOf, project, startIn } =
    await scenario();

  await create("one");
  const save = agent.createSession.bind(agent);

  const slow = spyOn(agent, "createSession").mockImplementation((...args) => {
    git(project, "worktree", "remove", folderOf("one"));

    return save(...args);
  });

  expect((await startIn("one")).status).toBe(409);
  slow.mockRestore();
  expect(await databaseAdapter.listSessions()).toEqual([]);
});

test("a worktree name comes from the first line of the text", () => {
  expect(cleanWorktreeName("\n Fix the Login redirect!\nmore")).toBe(
    "fix-the-login-redirect"
  );
  expect(cleanWorktreeName("ตั้งค่า Übersicht")).toBe("ตั้งค่า-übersicht");
  expect(cleanWorktreeName("❤️ 🎉 !!")).toBe("");
  expect(cleanWorktreeName(`${"a".repeat(39)} bcd`)).toBe("a".repeat(39));
});
