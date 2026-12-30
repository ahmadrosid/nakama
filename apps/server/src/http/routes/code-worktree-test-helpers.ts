import { afterEach, beforeEach, expect } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type {
  CodeWorktreeStatusResponse,
  CodeWorktreesResponse,
} from "@nakama/core";
import {
  createScenario,
  restore,
  tempFolder,
  tempRepo,
} from "./code-session-test-helpers";

const savedHome = process.env.HOME;

let home = "";

/** Puts the worktrees of each test in a home folder of its own. */
export function useWorktreeTestHome() {
  beforeEach(() => {
    home = tempFolder();
    process.env.HOME = home;
  });

  afterEach(() => restore("HOME", savedHome));
}

export function git(cwd: string, ...args: string[]) {
  return execFileSync(
    "git",
    ["-c", "user.email=t@t", "-c", "user.name=t", ...args],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }
  ).trim();
}

export function commit(cwd: string, file: string) {
  mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
  writeFileSync(path.join(cwd, file), file);
  git(cwd, "add", file);
  git(cwd, "commit", "-qm", file);
}

export async function scenario(subfolder = "") {
  const repo = tempRepo();
  git(repo, "branch", "-M", "main");

  if (subfolder) {
    commit(repo, `${subfolder}/a.txt`);
  }

  const project = path.join(repo, subfolder);
  const base = await createScenario();
  await base.addProject(project);
  const query = `projectPath=${encodeURIComponent(project)}`;

  const folderOf = (name: string) =>
    path.join(
      home,
      "code",
      ".nakama-worktrees",
      `${path.basename(project)}-${name}`
    );

  const create = (name: string, from = "main") =>
    base.call("/v1/code/worktrees", "POST", {
      base: from,
      name,
      projectPath: project,
    });

  const list = async () => {
    const response = await base.call(`/v1/code/worktrees?${query}`);
    expect(response.status).toBe(200);
    const body: CodeWorktreesResponse = await response.json();

    return body.worktrees;
  };

  const status = async (name: string) => {
    const response = await base.call(
      `/v1/code/worktrees/status?${query}&name=${name}`
    );

    expect(response.status).toBe(200);
    const body: CodeWorktreeStatusResponse = await response.json();

    return body;
  };

  const remove = async (name: string, snapshot?: string) =>
    base.call(
      `/v1/code/worktrees?${query}&name=${name}&snapshot=${snapshot ?? (await status(name)).snapshot}`,
      "DELETE"
    );

  const startIn = (name: string, folder = project) =>
    base.call("/v1/code/sessions", "POST", {
      projectPath: folder,
      worktree: { name },
    });

  const sessionIn = async (name: string) => {
    const response = await startIn(name);
    expect(response.status).toBe(201);
    const { sessionId }: { sessionId: string } = await response.json();

    return sessionId;
  };

  const purge = (sessionId: string) =>
    base.call(`/v1/sessions/${sessionId}?purge=true`, "DELETE");

  return {
    ...base,
    create,
    folderOf,
    list,
    project,
    purge,
    query,
    remove,
    repo,
    sessionIn,
    startIn,
    status,
  };
}
