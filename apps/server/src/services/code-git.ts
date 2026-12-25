import { execFile } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  type CodeSessionTurnChanges,
  NakamaApiError,
  removeDir,
} from "@nakama/core";
import { getToolExecutionEnv } from "../lib/ensure-process-path";

const execFileAsync = promisify(execFile);

const GIT_TIMEOUT_MS = 10_000;

/** A turn waits for its snapshot, so a very large folder goes without one. */
const SNAPSHOT_TIMEOUT_MS = 2000;

const GIT_MAX_OUTPUT_BYTES = 1024 * 1024;

const MAX_TRACKED_SESSIONS = 500;

/** Runs git in the project. Exit code 1 is a result only when `allowExitOne`. */
export async function git(
  cwd: string,
  args: string[],
  allowExitOne = false,
  options: { env?: Record<string, string>; timeoutMs?: number } = {}
): Promise<string> {
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["-c", "core.quotePath=false", ...args],
      {
        cwd,
        env: {
          ...getToolExecutionEnv(),
          GIT_LITERAL_PATHSPECS: "1",
          ...options.env,
        },
        maxBuffer: GIT_MAX_OUTPUT_BYTES,
        timeout: options.timeoutMs ?? GIT_TIMEOUT_MS,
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

    if (killed) {
      throw new NakamaApiError("Git took too long to answer.", 504);
    }

    if (code === "ENOENT") {
      throw new NakamaApiError("Git is not installed on this computer.", 409);
    }

    if (/not a git repository/i.test(stderr ?? "")) {
      throw new NakamaApiError("This project is not a Git repository.", 409);
    }

    // Raw git text can hold host paths: log it, answer with fixed copy.
    console.error("[code-git] git failed", { args, code, stderr });

    throw new NakamaApiError(
      /dubious ownership/i.test(stderr ?? "")
        ? "Git does not trust this folder's owner."
        : "Git could not read this project.",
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

/**
 * Saves the folder's files, new ones included, as a Git tree. The index and the
 * objects go to a temporary folder, so the person's repository is not written.
 */
async function openSnapshots(root: string) {
  const [index = "", objects = ""] = (
    await git(root, [
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "index",
      "--git-path",
      "objects",
    ])
  )
    .trimEnd()
    .split(/\r?\n/);

  const dir = await mkdtemp(path.join(tmpdir(), "nakama-turn-"));
  const close = () => removeDir(dir);

  const run = (...args: string[]) =>
    git(
      root,
      // The person's hooks must not run, and a line-ending check must not fail.
      ["-c", `core.hooksPath=${dir}`, "-c", "core.safecrlf=false", ...args],
      false,
      {
        env: {
          GIT_INDEX_FILE: path.join(dir, "index"),
          GIT_OBJECT_DIRECTORY: path.join(dir, "objects"),
        },
        timeoutMs: SNAPSHOT_TIMEOUT_MS,
      }
    );

  try {
    await mkdir(path.join(dir, "objects", "info"), { recursive: true });
    await writeFile(
      path.join(dir, "objects", "info", "alternates"),
      `${objects}\n`
    );

    // With the person's index, Git reads only the files that changed. A new
    // repository has none yet.
    const saved = await stat(index).catch(() => null);

    if (saved) {
      const copy = path.join(dir, "index");
      await copyFile(index, copy);
      // Git compares this time with each file's to find a late edit.
      const time = new Date(Math.floor(saved.mtimeMs));
      await utimes(copy, time, time);
    }
  } catch (error) {
    await close();
    throw error;
  }

  return {
    close,
    diff: (before: string, after: string) =>
      run(
        "diff",
        "--numstat",
        "-z",
        "--no-renames",
        "--no-ext-diff",
        "--no-textconv",
        "--relative",
        before,
        after,
        "--",
        "."
      ),
    take: async () => {
      await run("add", "-A", "--", ".");

      return (await run("write-tree")).trim();
    },
  };
}

function countChanges(numstat: string): CodeSessionTurnChanges {
  const total = { added: 0, files: 0, removed: 0 };

  for (const record of numstat.split("\0").filter(Boolean)) {
    // Binary files show "-".
    const [added, removed] = record.split("\t", 2);
    total.added += Number(added) || 0;
    total.files += 1;
    total.removed += Number(removed) || 0;
  }

  return total;
}

/**
 * What changed in a Code chat's folder during its last turn. Kept in memory:
 * after a restart a chat has none until its next turn.
 */
export class CodeTurnChanges {
  private readonly last = new Map<string, CodeSessionTurnChanges>();

  get(sessionId: string): CodeSessionTurnChanges | null {
    return this.last.get(sessionId) ?? null;
  }

  clearSession(sessionId: string): void {
    this.last.delete(sessionId);
  }

  /**
   * Call when a turn starts, and the returned function when it ends. Neither
   * throws: a folder that Git cannot read only goes without a count.
   */
  async start(sessionId: string, root: string): Promise<() => Promise<void>> {
    this.last.delete(sessionId);

    let snapshots: Awaited<ReturnType<typeof openSnapshots>>;

    try {
      snapshots = await openSnapshots(root);
    } catch {
      // `git` logged it, unless the folder has no repository.
      return async () => undefined;
    }

    const before = await snapshots.take().catch(() => null);

    return async () => {
      try {
        if (before) {
          this.save(
            sessionId,
            countChanges(await snapshots.diff(before, await snapshots.take()))
          );
        }
      } catch {
        // `git` logged it.
      } finally {
        await snapshots.close().catch((error) => {
          console.error("[code-git] snapshot folder not removed", error);
        });
      }
    };
  }

  private save(sessionId: string, changes: CodeSessionTurnChanges): void {
    this.last.set(sessionId, changes);

    const oldest = this.last.keys().next().value;

    if (this.last.size > MAX_TRACKED_SESSIONS && oldest !== undefined) {
      this.last.delete(oldest);
    }
  }
}
