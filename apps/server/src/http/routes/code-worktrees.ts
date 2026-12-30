import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import {
  chmod,
  constants,
  copyFile,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { NakamaApiError } from "@nakama/core";
import {
  branchHead,
  currentBranch,
  REMOVE_WORKTREE,
  WORKTREES_DIR_NAME,
  withFolderLock,
  worktreePrefix,
} from "../../services/code-folders";
import { git, repoHasHead } from "../../services/code-git";
import { homeDir, PROJECTS_DIR_NAME, shownPath } from "./code-projects";

// Covers the fetch and the checkout, and ends before the server drops an idle
// connection.
const WORKTREE_TIMEOUT_MS = 180_000;

const MAX_ENV_FILES = 20;

const MAX_ENV_FILE_BYTES = 1024 * 1024;

/** The commit a new worktree starts from: the latest default branch. */
async function worktreeBase(top: string, signal: AbortSignal) {
  const hasHead = await repoHasHead(top);
  const remotes = await git(top, ["remote"], false, { signal });

  if (!remotes.split(/\r?\n/).includes("origin")) {
    return hasHead ? "HEAD" : null;
  }

  const network = {
    failure:
      "Could not get the latest code from origin. Check your connection and Git login, or turn off Worktree.",
    signal,
  };

  // Asked each time: the local copy of origin's HEAD can be missing or old.
  const head = await git(
    top,
    ["ls-remote", "--symref", "origin", "HEAD"],
    false,
    network
  );

  if (!(hasHead || head.trim())) {
    return null;
  }

  const branch = /^ref: refs\/heads\/(\S+)\s+HEAD$/m.exec(head)?.[1];

  if (!branch) {
    throw new NakamaApiError("origin has no default branch.", 409);
  }

  const tracking = `refs/remotes/origin/${branch}`;

  await git(
    top,
    ["fetch", "--no-tags", "origin", `+refs/heads/${branch}:${tracking}`],
    false,
    network
  );

  return tracking;
}

/** Copies the project's `.env` files that Git ignores, in both folders. */
async function copyEnvFiles(from: string, to: string, signal: AbortSignal) {
  const entries = await readdir(from, { withFileTypes: true });

  // isFile is false for a symlink, which could point anywhere.
  const names = entries
    .filter((entry) => entry.isFile() && entry.name.startsWith(".env"))
    .map((entry) => entry.name)
    .slice(0, MAX_ENV_FILES);

  if (names.length === 0) {
    return;
  }

  const ignoredIn = async (folder: string) =>
    (
      await git(
        folder,
        // check-ignore refuses the literal mode that `git` sets.
        ["--no-literal-pathspecs", "check-ignore", "--", ...names],
        true,
        { signal }
      )
    ).split(/\r?\n/);

  const ignored = await ignoredIn(from);
  // The default branch can have other ignore rules. A file it does not ignore
  // could be committed there, so it is left out.
  const ignoredThere = await ignoredIn(to);

  for (const name of names) {
    const source = path.join(from, name);
    const { mode, size } = await stat(source);

    if (
      size > MAX_ENV_FILE_BYTES ||
      !ignored.includes(name) ||
      !ignoredThere.includes(name)
    ) {
      continue;
    }

    const target = path.join(to, name);
    await copyFile(source, target, constants.COPYFILE_EXCL);
    await chmod(target, mode);
  }
}

export function worktreesHome() {
  return path.join(homeDir(), PROJECTS_DIR_NAME, WORKTREES_DIR_NAME);
}

const KEEP_MARKER = "nakama-keep";

/** Holds the path of the project that the worktree is for. */
const OWNER_MARKER = "nakama-project";

async function markerFile(folder: string, marker: string) {
  const file = await git(folder, [
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    marker,
  ]);

  return file.trimEnd();
}

/**
 * The project of each worktree, by folder. It reads Git's own records, so it
 * also knows a worktree whose folder is gone. One from before the marker is
 * not in the map.
 */
export async function worktreeOwners(project: string) {
  const common = await git(project, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);

  const records = path.join(common.trimEnd(), "worktrees");
  const owners = new Map<string, string>();

  for (const id of existsSync(records) ? await readdir(records) : []) {
    const record = path.join(records, id);
    const marker = path.join(record, OWNER_MARKER);

    if (existsSync(marker)) {
      const gitFile = await readFile(path.join(record, "gitdir"), "utf8");

      owners.set(
        path.dirname(path.resolve(record, gitFile.trimEnd())),
        await readFile(marker, "utf8")
      );
    }
  }

  return owners;
}

async function requireFreeName(project: string, name: string, folder: string) {
  if (await branchHead(project, "nakama")) {
    throw new NakamaApiError("Rename the branch nakama first.", 409);
  }

  if (existsSync(folder) || (await branchHead(project, `nakama/${name}`))) {
    throw new NakamaApiError("This name is already used.", 409);
  }
}

interface NamedWorktree {
  base: string;
  name: string;
}

export async function createNamedWorktree(
  project: string,
  named: NamedWorktree,
  signal: AbortSignal
) {
  const folder = path.join(
    worktreesHome(),
    `${worktreePrefix(project)}${named.name}`
  );

  return withFolderLock(folder, async () => {
    await requireFreeName(project, named.name, folder);

    if (
      !(await branchHead(project, named.base)) &&
      ((await repoHasHead(project)) ||
        named.base !== (await currentBranch(project)))
    ) {
      throw new NakamaApiError("This base branch is gone.", 409);
    }

    const created = await createWorktree(project, signal, named);

    try {
      await writeFile(await markerFile(created.root, KEEP_MARKER), "");
    } catch (error) {
      await created.discard();
      throw error;
    }

    return created;
  });
}

/** Makes a worktree on a new branch. A failure leaves neither behind. */
export async function createWorktree(
  project: string,
  requestSignal: AbortSignal,
  named?: NamedWorktree
) {
  const signal = AbortSignal.any([
    requestSignal,
    AbortSignal.timeout(WORKTREE_TIMEOUT_MS),
  ]);

  // Empty at the repository's root, else the project's folder in it.
  const prefix = (
    await git(project, ["rev-parse", "--show-prefix"], false, { signal })
  ).trim();

  const base =
    named && (await branchHead(project, named.base))
      ? `refs/heads/${named.base}`
      : await worktreeBase(project, signal);

  const id = named?.name ?? randomBytes(4).toString("hex");
  const branch = `nakama/${id}`;
  const parent = worktreesHome();

  await mkdir(parent, { recursive: true });

  const folder = path.join(
    await realpath(parent),
    `${worktreePrefix(project)}${id}`
  );

  const discard = async () => {
    try {
      await rm(folder, { force: true, recursive: true });
      // Drops Git's record of the folder that is now gone.
      await git(project, ["worktree", "remove", "--force", folder]).catch(
        () => undefined
      );

      if (await git(project, ["branch", "--list", branch])) {
        await git(project, ["branch", "-D", branch]);
      }
    } catch (error) {
      // The caller reports the first failure, which is the one to fix.
      console.error("[code-sessions] cannot discard a worktree", error);
    }
  };

  try {
    await git(
      project,
      base
        ? ["worktree", "add", "--no-track", "-b", branch, folder, base]
        : ["worktree", "add", "--orphan", "-b", branch, folder],
      false,
      { failure: "Git could not make a worktree for this project.", signal }
    );

    await writeFile(await markerFile(folder, OWNER_MARKER), project);

    const root = path.resolve(folder, prefix);

    if (!base) {
      await mkdir(root, { recursive: true });
    }

    if (!(await stat(root).catch(() => null))?.isDirectory()) {
      throw new NakamaApiError(
        "This project's folder is not on the default branch.",
        409
      );
    }

    await copyEnvFiles(project, root, signal);
    signal.throwIfAborted();

    return { discard, root };
  } catch (error) {
    await discard();
    throw error;
  }
}

/**
 * Removes a deleted chat's worktree, and never its branch. Answers with the
 * folder when it stays because it holds work that is not committed.
 */
export async function removeSessionWorktree({
  isInUse,
  project,
  root,
}: {
  /** Asked with the folder locked, so no chat can start in it after. */
  isInUse: () => Promise<boolean>;
  project: string;
  root: string;
}): Promise<string | null> {
  const parent = await realpath(worktreesHome()).catch(() => null);

  const real = await realpath(root).catch(() => null);

  // Only a folder that Nakama made is removed.
  if (!(parent && real?.startsWith(`${parent}${path.sep}`))) {
    return null;
  }

  const [name = ""] = path.relative(parent, real).split(path.sep);
  const folder = path.join(parent, name);

  try {
    return await withFolderLock(folder, async () => {
      if (
        (await isInUse()) ||
        existsSync(await markerFile(folder, KEEP_MARKER))
      ) {
        return null;
      }

      // Commits on no branch would be lost with the worktree.
      if (!(await git(folder, ["symbolic-ref", "-q", "HEAD"], true)).trim()) {
        return shownPath(folder);
      }

      // With no --force, Git refuses when a file is changed or untracked.
      // It also deletes ignored files, such as a large node_modules.
      await git(project, [...REMOVE_WORKTREE, folder], false, {
        signal: AbortSignal.timeout(WORKTREE_TIMEOUT_MS),
      });

      return null;
    });
  } catch (error) {
    // The chat is already deleted: say where its folder is.
    console.error("[code-sessions] worktree kept", error);

    return shownPath(folder);
  }
}
