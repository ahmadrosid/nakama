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
  type CodeSessionTurnFile,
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

/**
 * The env of a git call that can reach a remote. A private repository with no
 * saved login must fail, not wait for a password. BatchMode stops ssh from
 * asking about a new host key or a key passphrase.
 */
export function gitEnv() {
  const env = getToolExecutionEnv();

  return {
    ...env,
    // Added to the user's own ssh command, if any, so its key and agent stay.
    GIT_SSH_COMMAND: `${env.GIT_SSH_COMMAND || "ssh"} -o BatchMode=yes`,
    GIT_TERMINAL_PROMPT: "0",
  };
}

/** Runs git in the project. Exit code 1 is a result only when `allowExitOne`. */
export async function git(
  cwd: string,
  args: string[],
  allowExitOne = false,
  {
    env,
    failure,
    maxOutputBytes = GIT_MAX_OUTPUT_BYTES,
    signal,
    timeoutMs = GIT_TIMEOUT_MS,
  }: {
    env?: Record<string, string>;
    /** The answer for a failure with no text of its own. */
    failure?: string;
    maxOutputBytes?: number;
    signal?: AbortSignal;
    timeoutMs?: number;
  } = {}
): Promise<string> {
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["-c", "core.quotePath=false", ...args],
      {
        cwd,
        env: { ...gitEnv(), GIT_LITERAL_PATHSPECS: "1", ...env },
        maxBuffer: maxOutputBytes,
        signal,
        // A signal brings its own deadline.
        timeout: signal ? 0 : timeoutMs,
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

    if (/not a git repository/i.test(stderr ?? "")) {
      throw new NakamaApiError("This project is not a Git repository.", 409);
    }

    // Raw git text can hold host paths: log it, answer with fixed copy.
    console.error("[code-git] git failed", { args, code, stderr });

    throw new NakamaApiError(
      /dubious ownership/i.test(stderr ?? "")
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

interface Snapshot {
  /** Trees of the nested repositories with uncommitted changes, by path. */
  nested: Map<string, string>;
  tree: string;
}

type FileChange = Omit<CodeSessionTurnFile, "diff">;

/** What changed between two trees of one repository. */
interface DiffPart {
  after: string;
  before: string;
  changes: FileChange[];
  /** Where the repository is in the project. */
  prefix: string;
  snapshots: FolderSnapshots;
}

function parseNumstat(numstat: string): FileChange[] {
  return numstat
    .split("\0")
    .filter(Boolean)
    .map((record) => {
      const [added = "", removed = ""] = record.split("\t", 2);

      return {
        // Binary files show "-".
        added: added === "-" ? null : Number(added),
        path: record.slice(added.length + removed.length + 2),
        removed: removed === "-" ? null : Number(removed),
      };
    });
}

/** One text per file, in the order Git lists them. */
function splitPatch(patch: string): string[] {
  const files: string[] = [];
  let header = "";

  // Lines of a file start with "+", "-" or a space, so only a header matches.
  for (const section of patch.split(/^(?=diff --git )/m).filter(Boolean)) {
    const [line = ""] = section.split("\n", 1);

    // A file that became a symlink has two sections.
    if (line === header) {
      files.push(`${files.pop()}${section}`);
    } else {
      files.push(section);
    }

    header = line;
  }

  return files;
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
    private readonly dir: string,
    /** Git leaves out new files outside a sparse checkout unless told. */
    private readonly sparse: boolean
  ) {}

  static async open(root: string): Promise<FolderSnapshots> {
    const [index = "", objects = "", sparse = ""] = (
      await git(root, [
        "rev-parse",
        "--path-format=absolute",
        "--git-path",
        "index",
        "--git-path",
        "objects",
        "--git-path",
        "info/sparse-checkout",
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

    return new FolderSnapshots(root, dir, existsSync(sparse));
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

  async compare(
    before: Snapshot,
    after: Snapshot
  ): Promise<CodeSessionTurnFile[]> {
    const changes = await this.numstat(before.tree, after.tree);
    const parts: DiffPart[] = [];
    const counted = new Set<string>();

    const repos = new Set([
      ...before.nested.keys(),
      ...after.nested.keys(),
      // Clean at both ends, but on another commit.
      ...changes
        .map((change) => change.path)
        .filter((file) => this.isRepo(file))
        .slice(0, MAX_NESTED_REPOS),
    ]);

    for (const repo of repos) {
      if (!this.isRepo(repo)) {
        continue;
      }

      const child = await this.child(repo);

      // Empty for a repository made in the turn, which counts as one new file.
      const base =
        before.nested.get(repo) ?? (await this.commitOf(before.tree, repo));

      if (base) {
        const end = after.nested.get(repo) ?? (await child.takeTree());

        parts.push({
          after: end,
          before: base,
          changes: await child.numstat(base, end),
          prefix: `${repo}/`,
          snapshots: child,
        });
        counted.add(repo);
      }
    }

    parts.push({
      after: after.tree,
      before: before.tree,
      changes: changes.filter((change) => !counted.has(change.path)),
      prefix: "",
      snapshots: this,
    });

    // Last, so slow diffs cannot cost the list of files.
    const files: CodeSessionTurnFile[] = [];
    let left = GIT_MAX_OUTPUT_BYTES;

    for (const part of parts) {
      const diffs = await part.snapshots.readDiffs(part, left);

      for (const change of part.changes) {
        const diff = diffs.get(change.path) ?? null;
        left -= diff?.length ?? 0;
        files.push({ ...change, diff, path: `${part.prefix}${change.path}` });
      }
    }

    return files;
  }

  /** The commit of a nested repository in a tree, or "" when it has none. */
  private async commitOf(tree: string, repo: string): Promise<string> {
    const commit = (
      await this.run(["rev-parse", "-q", "--verify", `${tree}:./${repo}`], true)
    ).trim();

    if (!commit) {
      return "";
    }

    // Missing when the folder was made again, or was not a repository before.
    return (
      await (
        await this.child(repo)
      ).run(["rev-parse", "-q", "--verify", `${commit}^{commit}`], true)
    ).trim();
  }

  /** Diffs by path, at most `limit` long in all. The smallest go first. */
  async readDiffs(
    { after, before, changes }: Pick<DiffPart, "after" | "before" | "changes">,
    limit: number
  ): Promise<Map<string, string>> {
    const diffs = new Map<string, string>();
    const order = new Map(changes.map((change, index) => [change, index]));
    let left = limit;

    // A binary file has no line counts, and its diff is short.
    const lines = (change: FileChange) =>
      (change.added ?? 0) + (change.removed ?? 0);

    const waiting =
      changes.length > 0
        ? [changes.toSorted((a, b) => lines(a) - lines(b))]
        : [];

    while (waiting.length > 0 && left > 0) {
      const batch = waiting.pop() ?? [];
      let patch: string;

      try {
        patch = await this.runDiff(
          ["--no-color", "--submodule=short", before, after],
          batch.length === changes.length
            ? undefined
            : batch.map((change) => change.path)
        );
      } catch (error) {
        if (!(error instanceof NakamaApiError)) {
          throw error;
        }

        if (error.status !== 413) {
          // Too slow, or `git` logged it: the list of files still helps.
          break;
        }

        if (batch.length > 1) {
          const middle = Math.ceil(batch.length / 2);
          waiting.push(batch.slice(middle), batch.slice(0, middle));
        }

        continue;
      }

      const sections = splitPatch(patch);

      // Git lists the files in its own order.
      const listed = batch.toSorted(
        (a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0)
      );

      if (sections.length !== listed.length) {
        continue;
      }

      for (const [index, change] of listed.entries()) {
        const diff = sections[index] ?? "";

        if (diff.length <= left) {
          left -= diff.length;
          diffs.set(change.path, diff);
        }
      }
    }

    return diffs;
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
    const add = (...options: string[]) =>
      this.run(["add", "-A", "--ignore-errors", ...options, "--", "."], true);

    if (this.sparse) {
      try {
        await add("--sparse");
      } catch (error) {
        if (error instanceof NakamaApiError && error.status === 504) {
          throw error;
        }

        // Git before 2.34 does not know the option.
        await add();
      }
    } else {
      await add();
    }

    return (await this.run(["write-tree"])).trim();
  }

  private async numstat(...range: string[]): Promise<FileChange[]> {
    return parseNumstat(await this.runDiff(["--numstat", "-z", ...range]));
  }

  private runDiff(args: string[], paths = ["."]): Promise<string> {
    return this.run([
      "diff",
      "--no-renames",
      "--no-ext-diff",
      "--no-textconv",
      "--relative",
      ...args,
      "--",
      ...paths,
    ]);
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
      changes: CodeSessionTurnChanges | null,
      files: CodeSessionTurnFile[]
    ) => Promise<void>
  ) {}

  /**
   * Call when a turn starts, and the returned function when it ends. Neither
   * throws: a folder that Git cannot read only goes without a count.
   */
  async start(sessionId: string, root: string): Promise<() => Promise<void>> {
    const nothing = async () => undefined;

    try {
      await this.save(sessionId, null, []);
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
        const files = await snapshots.compare(before, await snapshots.take());

        await this.save(
          sessionId,
          {
            added: files.reduce((sum, file) => sum + (file.added ?? 0), 0),
            files: files.length,
            removed: files.reduce((sum, file) => sum + (file.removed ?? 0), 0),
          },
          files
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
