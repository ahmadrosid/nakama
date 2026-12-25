import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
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

/** After a timeout, turns in that folder do not wait for one this long. */
const SNAPSHOT_PAUSE_MS = 10 * 60_000;

/** Each one costs a few Git commands. */
const MAX_NESTED_REPOS = 20;

const GIT_MAX_OUTPUT_BYTES = 1024 * 1024;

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

interface Snapshot {
  /** Trees of the nested repositories with uncommitted changes, by path. */
  nested: Map<string, string>;
  tree: string;
}

interface FileChange {
  added: number;
  path: string;
  removed: number;
}

function parseNumstat(numstat: string): FileChange[] {
  return numstat
    .split("\0")
    .filter(Boolean)
    .map((record) => {
      const [added = "", removed = ""] = record.split("\t", 2);

      return {
        // Binary files show "-".
        added: Number(added) || 0,
        path: record.slice(added.length + removed.length + 2),
        removed: Number(removed) || 0,
      };
    });
}

/**
 * Saves a folder's files, new ones included, as Git trees. The index and the
 * objects go to a temporary folder, so the person's repository is not written.
 */
class FolderSnapshots {
  private readonly nested = new Map<string, FolderSnapshots>();
  private deadline = 0;

  private constructor(
    private readonly root: string,
    private readonly dir: string
  ) {}

  static async open(root: string): Promise<FolderSnapshots> {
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
      await removeDir(dir);
      throw error;
    }

    return new FolderSnapshots(root, dir);
  }

  async close(): Promise<void> {
    for (const child of this.nested.values()) {
      await child.close();
    }

    await removeDir(this.dir);
  }

  /** All commands until the next call share one time limit. */
  startClock(deadline = Date.now() + SNAPSHOT_TIMEOUT_MS): void {
    this.deadline = deadline;
  }

  async take(): Promise<Snapshot> {
    const tree = await this.takeTree();
    const nested = new Map<string, string>();

    // The index now has every file, so only a nested repository with
    // uncommitted changes still differs: a tree holds just its commit.
    const dirty = await this.numstat("--ignore-submodules=none");

    for (const { path: repo } of dirty) {
      if (nested.size < MAX_NESTED_REPOS && this.isRepo(repo)) {
        nested.set(repo, await (await this.child(repo)).takeTree());
      }
    }

    return { nested, tree };
  }

  async count(
    before: Snapshot,
    after: Snapshot
  ): Promise<CodeSessionTurnChanges> {
    const changes: FileChange[] = [];
    const counted = new Set<string>();

    for (const repo of new Set([
      ...before.nested.keys(),
      ...after.nested.keys(),
    ])) {
      if (!this.isRepo(repo)) {
        continue;
      }

      // Clean when the turn started: its commit is what the tree holds. Empty
      // for a repository made in the turn, which counts as one new file.
      const base =
        before.nested.get(repo) ??
        (
          await this.run(
            ["rev-parse", "-q", "--verify", `${before.tree}:./${repo}`],
            true
          )
        ).trim();

      if (base) {
        const child = await this.child(repo);
        const end = after.nested.get(repo) ?? (await child.takeTree());
        changes.push(...(await child.numstat(base, end)));
        counted.add(repo);
      }
    }

    for (const change of await this.numstat(before.tree, after.tree)) {
      if (!counted.has(change.path)) {
        changes.push(change);
      }
    }

    return {
      added: changes.reduce((sum, change) => sum + change.added, 0),
      files: changes.length,
      removed: changes.reduce((sum, change) => sum + change.removed, 0),
    };
  }

  private isRepo(repo: string): boolean {
    return existsSync(path.join(this.root, repo, ".git"));
  }

  private async child(repo: string): Promise<FolderSnapshots> {
    const child =
      this.nested.get(repo) ??
      (await FolderSnapshots.open(path.join(this.root, repo)));

    this.nested.set(repo, child);
    child.startClock(this.deadline);

    return child;
  }

  private async takeTree(): Promise<string> {
    // Exit code 1: some paths were left out, such as an empty nested
    // repository or a file that cannot be read. The rest is in the index.
    await this.run(["add", "-A", "--ignore-errors", "--", "."], true);

    return (await this.run(["write-tree"])).trim();
  }

  private async numstat(...range: string[]): Promise<FileChange[]> {
    return parseNumstat(
      await this.run([
        "diff",
        "--numstat",
        "-z",
        "--no-renames",
        "--no-ext-diff",
        "--no-textconv",
        "--relative",
        ...range,
        "--",
        ".",
      ])
    );
  }

  private run(args: string[], allowExitOne = false): Promise<string> {
    return git(
      this.root,
      // The person's hooks must not run, and a line-ending check must not fail.
      [
        "-c",
        `core.hooksPath=${this.dir}`,
        "-c",
        "core.safecrlf=false",
        ...args,
      ],
      allowExitOne,
      {
        env: {
          GIT_INDEX_FILE: path.join(this.dir, "index"),
          GIT_OBJECT_DIRECTORY: path.join(this.dir, "objects"),
        },
        // Zero would mean no limit.
        timeoutMs: Math.max(1, this.deadline - Date.now()),
      }
    );
  }
}

/** Measures what changes in a Code chat's folder during a turn. */
export class CodeTurnChanges {
  /** Folders too slow to measure, and when to try again. */
  private readonly pausedUntil = new Map<string, number>();

  constructor(
    private readonly save: (
      sessionId: string,
      changes: CodeSessionTurnChanges | null
    ) => Promise<void>
  ) {}

  /**
   * Call when a turn starts, and the returned function when it ends. Neither
   * throws: a folder that Git cannot read only goes without a count.
   */
  async start(sessionId: string, root: string): Promise<() => Promise<void>> {
    const nothing = async () => undefined;

    try {
      await this.save(sessionId, null);
    } catch (error) {
      console.error("[code-git] turn changes not cleared", error);

      return nothing;
    }

    if ((this.pausedUntil.get(root) ?? 0) > Date.now()) {
      return nothing;
    }

    this.pausedUntil.delete(root);

    let snapshots: FolderSnapshots;

    try {
      snapshots = await FolderSnapshots.open(root);
    } catch {
      // `git` logged it, unless the folder has no repository.
      return nothing;
    }

    const close = () =>
      snapshots.close().catch((error) => {
        console.error("[code-git] snapshot folder not removed", error);
      });

    let before: Snapshot;

    try {
      snapshots.startClock();
      before = await snapshots.take();
    } catch (error) {
      if (error instanceof NakamaApiError && error.status === 504) {
        this.pause(root);
      }

      await close();

      return nothing;
    }

    return async () => {
      try {
        snapshots.startClock();
        await this.save(
          sessionId,
          await snapshots.count(before, await snapshots.take())
        );
      } catch (error) {
        if (error instanceof NakamaApiError && error.status === 504) {
          this.pause(root);
        }
      } finally {
        await close();
      }
    };
  }

  private pause(root: string): void {
    this.pausedUntil.set(root, Date.now() + SNAPSHOT_PAUSE_MS);
  }
}
