import { existsSync } from "node:fs";
import { realpath } from "node:fs/promises";
import path from "node:path";
import { NakamaApiError } from "@nakama/core";
import { git } from "./code-git";

// Outside the config folder, which the bash tool refuses to touch.
export const WORKTREES_DIR_NAME = ".nakama-worktrees";

export function worktreePrefix(project: string): string {
  return `${path.basename(project).replace(/[^\w.-]+/g, "-")}-`;
}

export function worktreeName(root: string, project: string): string {
  const parts = root.split(path.sep);
  const folder = parts[parts.lastIndexOf(WORKTREES_DIR_NAME) + 1] ?? "";
  const prefix = worktreePrefix(project);

  return folder.startsWith(prefix) ? folder.slice(prefix.length) : folder;
}

export async function gitRoot(folder: string): Promise<string> {
  const root = await git(folder, ["rev-parse", "--show-toplevel"]);

  return realpath(path.normalize(root.trimEnd()));
}

export async function branchHead(root: string, name: string) {
  return (
    await git(
      root,
      ["rev-parse", "--verify", "-q", `refs/heads/${name}^{commit}`],
      true
    )
  ).trim();
}

export async function currentBranch(root: string) {
  return (
    (await git(root, ["symbolic-ref", "--short", "-q", "HEAD"], true)).trim() ||
    null
  );
}

export async function changedFiles(root: string) {
  const status = await git(root, [
    "status",
    "--porcelain",
    "-z",
    "--no-renames",
  ]);

  return status
    .split("\0")
    .filter(Boolean)
    .map((record) => record.slice(3));
}

export async function commitsOnNoBranch(root: string): Promise<number> {
  const count = await git(root, [
    "rev-list",
    "--count",
    "HEAD",
    "--not",
    "--branches",
    "--remotes",
    "--tags",
  ]);

  return Number(count);
}

const lockedRoots = new Set<string>();

export async function assertFolderFree(folder: string): Promise<void> {
  if (lockedRoots.size === 0) {
    return;
  }

  const real = existsSync(folder) ? await realpath(folder) : folder;

  for (const root of lockedRoots) {
    if (real === root || real.startsWith(`${root}${path.sep}`)) {
      throw new NakamaApiError(
        "This folder is busy. Try again in a moment.",
        409
      );
    }
  }
}

export async function withFolderLock<T>(
  root: string,
  run: () => Promise<T>
): Promise<T> {
  await assertFolderFree(root);

  if (lockedRoots.has(root)) {
    throw new NakamaApiError(
      "This folder is busy. Try again in a moment.",
      409
    );
  }

  lockedRoots.add(root);

  try {
    return await run();
  } finally {
    lockedRoots.delete(root);
  }
}
