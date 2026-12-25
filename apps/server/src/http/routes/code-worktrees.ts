import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmod,
  constants,
  copyFile,
  mkdir,
  readdir,
  realpath,
  rm,
  stat,
} from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { NakamaApiError } from "@nakama/core";
import { homeDir, PROJECTS_DIR_NAME, shownPath } from "./code-projects";
import { gitEnv } from "./github-repositories";

const execFileAsync = promisify(execFile);

const GIT_TIMEOUT_MS = 10_000;

const GIT_MAX_OUTPUT_BYTES = 1024 * 1024;

// Covers the fetch and the checkout, and ends before the server drops an idle
// connection.
const WORKTREE_TIMEOUT_MS = 180_000;

// Outside the config folder, which the bash tool refuses to touch.
const WORKTREES_DIR_NAME = ".nakama-worktrees";

const MAX_ENV_FILES = 20;

const MAX_ENV_FILE_BYTES = 1024 * 1024;

/** Runs git in the project. Exit code 1 is a result only when `allowExitOne`. */
export async function git(
  cwd: string,
  args: string[],
  allowExitOne = false,
  { failure, signal }: { failure?: string; signal?: AbortSignal } = {}
): Promise<string> {
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["-c", "core.quotePath=false", ...args],
      {
        cwd,
        env: { ...gitEnv(), GIT_LITERAL_PATHSPECS: "1" },
        maxBuffer: GIT_MAX_OUTPUT_BYTES,
        signal,
        // A signal brings its own deadline.
        timeout: signal ? 0 : GIT_TIMEOUT_MS,
        windowsHide: true,
      }
    );

    return stdout;
  } catch (error) {
    // SAFETY: execFile errors carry the exit code (or errno name) and output.
    const { code, killed, stderr, stdout } = error as {
      code?: number | string;
      killed?: boolean;
      stderr?: string;
      stdout?: string;
    };

    if (allowExitOne && code === 1 && stdout !== undefined) {
      return stdout;
    }

    if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
      throw new NakamaApiError("This change is too large to show.", 413);
    }

    if (killed || signal?.aborted) {
      throw new NakamaApiError("Git took too long to answer.", 504);
    }

    if (code === "ENOENT") {
      throw new NakamaApiError("Git is not installed on this computer.", 409);
    }

    // Raw git text can hold host paths: log it, answer with fixed copy.
    console.error("[code-sessions] git failed", { args, code, stderr });

    throw new NakamaApiError(
      /not a git repository/i.test(stderr ?? "")
        ? "This project is not a Git repository."
        : /dubious ownership/i.test(stderr ?? "")
          ? "Git does not trust this folder's owner."
          : (failure ?? "Git could not read this project."),
      409
    );
  }
}

export async function repoHasHead(root: string): Promise<boolean> {
  return (
    (await git(root, ["rev-parse", "--verify", "-q", "HEAD"], true)).trim() !==
    ""
  );
}

/** The commit a new worktree starts from: the latest default branch. */
async function worktreeBase(top: string, signal: AbortSignal) {
  const remotes = await git(top, ["remote"], false, { signal });

  if (!remotes.split(/\r?\n/).includes("origin")) {
    return "HEAD";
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

/** Makes a worktree on a new branch. A failure leaves neither behind. */
export async function createWorktree(
  project: string,
  requestSignal: AbortSignal
) {
  const signal = AbortSignal.any([
    requestSignal,
    AbortSignal.timeout(WORKTREE_TIMEOUT_MS),
  ]);

  // Empty at the repository's root, else the project's folder in it.
  const prefix = (
    await git(project, ["rev-parse", "--show-prefix"], false, { signal })
  ).trim();

  if (!(await repoHasHead(project))) {
    throw new NakamaApiError(
      "Make a first commit in this project to use a worktree.",
      409
    );
  }

  const base = await worktreeBase(project, signal);
  const id = randomBytes(4).toString("hex");
  const branch = `nakama/${id}`;
  const name = path.basename(project).replace(/[^\w.-]+/g, "-");
  const parent = path.join(homeDir(), PROJECTS_DIR_NAME, WORKTREES_DIR_NAME);

  await mkdir(parent, { recursive: true });

  const folder = path.join(await realpath(parent), `${name}-${id}`);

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
      ["worktree", "add", "--no-track", "-b", branch, folder, base],
      false,
      { failure: "Git could not make a worktree for this project.", signal }
    );

    const root = path.resolve(folder, prefix);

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
  project,
  root,
}: {
  project: string;
  root: string;
}): Promise<string | null> {
  const parent = await realpath(
    path.join(homeDir(), PROJECTS_DIR_NAME, WORKTREES_DIR_NAME)
  ).catch(() => null);

  const real = await realpath(root).catch(() => null);

  // Only a folder that Nakama made is removed.
  if (!(parent && real?.startsWith(`${parent}${path.sep}`))) {
    return null;
  }

  const [name = ""] = path.relative(parent, real).split(path.sep);
  const folder = path.join(parent, name);

  try {
    // Commits on no branch would be lost with the worktree.
    if (!(await git(folder, ["symbolic-ref", "-q", "HEAD"], true)).trim()) {
      return shownPath(folder);
    }

    // With no --force, Git refuses when a file is changed or untracked.
    // It also deletes ignored files, such as a large node_modules.
    await git(project, ["worktree", "remove", folder], false, {
      signal: AbortSignal.timeout(WORKTREE_TIMEOUT_MS),
    });

    return null;
  } catch (error) {
    // The chat is already deleted: say where its folder is.
    console.error("[code-sessions] worktree kept", error);

    return shownPath(folder);
  }
}
