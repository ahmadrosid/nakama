import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import type {
  CodeWorktreeStatusResponse,
  CodeWorktreesResponse,
  RemoveCodeWorktreeResponse,
} from "@nakama/core";
import { setupTestConfigDir } from "../../test-config-dir";
import { tempFolder, useCodeModeTestEnv } from "./code-session-test-helpers";
import {
  commit,
  git,
  scenario,
  useWorktreeTestHome,
} from "./code-worktree-test-helpers";

setDefaultTimeout(30_000);

setupTestConfigDir("nakama-code-worktree-owners-test-");

useCodeModeTestEnv();

useWorktreeTestHome();

/** A second project next to the first, with its own worktree calls. */
async function secondProject(
  { addProject, call }: Awaited<ReturnType<typeof scenario>>,
  folder: string
) {
  await addProject(folder);
  const query = `projectPath=${encodeURIComponent(folder)}`;

  const names = async () => {
    const response = await call(`/v1/code/worktrees?${query}`);
    const { worktrees }: CodeWorktreesResponse = await response.json();

    return worktrees.map(({ name }) => name);
  };

  const remove = async (name: string) => {
    const status = await call(
      `/v1/code/worktrees/status?${query}&name=${name}`
    );

    const { snapshot }: Partial<CodeWorktreeStatusResponse> =
      await status.json();

    return call(
      `/v1/code/worktrees?${query}&name=${name}&snapshot=${snapshot}`,
      "DELETE"
    );
  };

  const start = async (worktree: true | { name: string }) => {
    const response = await call("/v1/code/sessions", "POST", {
      projectPath: folder,
      worktree,
    });

    expect(response.status).toBe(201);
    const { sessionId }: { sessionId: string } = await response.json();

    return sessionId;
  };

  const create = (name: string) =>
    call("/v1/code/worktrees", "POST", {
      base: "main",
      name,
      projectPath: folder,
    });

  return { create, names, remove, start };
}

test("Remove never deletes the chats of another repository with the same folder name", async () => {
  const first = await scenario();

  const { create, databaseAdapter, folderOf, project, remove, sessionIn } =
    first;

  const twin = path.join(tempFolder(), path.basename(project));
  git(project, "clone", "-q", project, twin);
  const second = await secondProject(first, twin);

  await second.create("foo");
  const old = await second.start({ name: "foo" });
  git(twin, "worktree", "remove", folderOf("foo"));

  await create("foo");
  const current = await sessionIn("foo");

  expect((await second.remove("foo")).status).toBe(409);
  expect((await remove("foo")).status).toBe(409);
  expect(existsSync(folderOf("foo"))).toBe(true);
  expect(await databaseAdapter.getSession(current)).not.toBeNull();

  git(project, "worktree", "remove", folderOf("foo"));
  const removed = await second.remove("foo");
  expect(removed.status).toBe(200);
  const body: RemoveCodeWorktreeResponse = await removed.json();
  expect(body).toEqual({ sessionIds: [old] });
  expect(await databaseAdapter.getSession(old)).toBeNull();
  expect(await databaseAdapter.getSession(current)).not.toBeNull();
});

test("a project does not list or remove the worktrees of another one in its repository", async () => {
  const first = await scenario("packages/app");
  const { list, project, remove, repo } = first;
  commit(repo, "packages/app-web/a.txt");
  commit(repo, "libs/app/a.txt");
  const web = await secondProject(first, path.join(repo, "packages/app-web"));
  const twin = await secondProject(first, path.join(repo, "libs/app"));

  await web.create("foo");
  await web.start(true);
  await twin.create("bar");

  expect(await list()).toEqual([]);
  expect(await twin.names()).toEqual(["bar"]);
  expect(await web.names()).toHaveLength(2);
  expect((await remove("web-foo", "x")).status).toBe(404);
  expect((await remove("bar", "x")).status).toBe(404);
  expect(await web.names()).toHaveLength(2);

  // Worktrees from before the owner marker.
  const records = path.join(repo, ".git", "worktrees");

  for (const id of readdirSync(records)) {
    rmSync(path.join(records, id, "nakama-project"));
  }

  expect(await list()).toEqual([]);
  expect((await web.names()).some((name) => /^[0-9a-f]{8}$/.test(name))).toBe(
    true
  );
  expect(existsSync(project)).toBe(true);
});
