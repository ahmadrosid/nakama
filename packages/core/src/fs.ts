import { randomUUID } from "node:crypto";
import type { Dirent, Mode } from "node:fs";
import {
  access,
  chmod,
  link,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export const PRIVATE_DIR_MODE = 0o700;

export const PRIVATE_FILE_MODE = 0o600;

const WINDOWS_RENAME_ATTEMPTS = 10;

const WINDOWS_RENAME_RETRY_CODES = new Set(["EACCES", "EBUSY", "EPERM"]);

/**
 * Windows refuses to replace a file while another handle has it open, which
 * includes a concurrent writer's rename onto the same path, so it fails with
 * EPERM where POSIX rename(2) would just win the race.
 */
async function replaceWithTempFile(
  tempPath: string,
  path: string
): Promise<void> {
  if (process.platform !== "win32") {
    await rename(tempPath, path);

    return;
  }

  for (let attempt = 1; ; attempt += 1) {
    try {
      await rename(tempPath, path);

      return;
    } catch (error) {
      // SAFETY: Filesystem errors carry errno codes used by this retry policy.
      const code = (error as NodeJS.ErrnoException).code;

      if (
        attempt >= WINDOWS_RENAME_ATTEMPTS ||
        !(code && WINDOWS_RENAME_RETRY_CODES.has(code))
      ) {
        await rm(tempPath, { force: true }).catch(() => undefined);
        throw error;
      }
    }

    await Bun.sleep(Math.min(attempt * 10, 50));
  }
}

export async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);

    return true;
  } catch {
    return false;
  }
}

export async function ensureDir(
  path: string,
  mode: Mode = PRIVATE_DIR_MODE
): Promise<void> {
  await mkdir(path, { mode, recursive: true });
}

/**
 * Removes a folder. Windows refuses to delete one that a just-stopped child
 * still holds as its cwd, and Bun 1.4 parses rm's maxRetries/retryDelay but
 * does not apply them, so this retries for up to 1.5 seconds there.
 */
export async function removeDir(path: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rm(path, { force: true, recursive: true });

      return;
    } catch (error) {
      if (
        process.platform !== "win32" ||
        attempt >= 5 ||
        !["EBUSY", "EPERM", "ENOTEMPTY"].includes(
          // SAFETY: Filesystem errors carry errno codes used by this retry policy.
          (error as NodeJS.ErrnoException).code ?? ""
        )
      ) {
        throw error;
      }

      await Bun.sleep(100 * (attempt + 1));
    }
  }
}

export async function readText(path: string): Promise<string> {
  return readFile(path, "utf8");
}

export async function readTextIfExists(
  path: string
): Promise<string | undefined> {
  if (!(await pathExists(path))) {
    return;
  }

  const content = (await readFile(path, "utf8")).trim();

  return content || undefined;
}

export async function readTextOrNull(path: string): Promise<string | null> {
  try {
    return await readText(path);
  } catch {
    return null;
  }
}

export async function readBytes(path: string): Promise<Buffer> {
  return readFile(path);
}

export async function writeTextFile(
  path: string,
  content: string,
  options: {
    mode?: Mode;
    ensureDir?: string;
    ensureDirMode?: Mode;
    chmod?: boolean;
  } = {}
): Promise<void> {
  const mode = options.mode ?? PRIVATE_FILE_MODE;
  const directory = options.ensureDir ?? dirname(path);
  await ensureDir(directory, options.ensureDirMode ?? PRIVATE_DIR_MODE);

  let preserveMode: number | undefined;

  if (options.chmod === false && (await pathExists(path))) {
    // biome-ignore lint/suspicious/noBitwiseOperators: permission bits are stored in st_mode.
    preserveMode = (await stat(path)).mode & 0o777;
  }

  const tempPath = `${path}.${randomUUID()}.tmp`;
  await writeFile(tempPath, content, {
    encoding: "utf8",
    mode: preserveMode ?? mode,
  });

  if (options.chmod ?? true) {
    await chmod(tempPath, mode);
  } else if (preserveMode !== undefined) {
    await chmod(tempPath, preserveMode);
  }

  // Tests throw the file away, and a sync on a busy CI disk can take seconds.
  if (process.env.NODE_ENV !== "test") {
    const handle = await open(tempPath, "r+");

    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  }

  await replaceWithTempFile(tempPath, path);
}

export async function writePrivateTextFileIfMissing(
  path: string,
  content: string
): Promise<boolean> {
  if (await pathExists(path)) {
    return false;
  }

  await writeTextFile(path, content);

  return true;
}

export async function writePrivateBytesFile(
  path: string,
  content: Buffer
): Promise<void> {
  await ensureDir(dirname(path));
  await writeFile(path, content, { mode: PRIVATE_FILE_MODE });
}

export async function readDirectoryEntries(path: string): Promise<Dirent[]> {
  return readdir(path, { withFileTypes: true });
}

export async function readDirectory(path: string): Promise<string[]> {
  return readdir(path);
}

export async function readDirectoryOrEmpty(path: string): Promise<string[]> {
  try {
    return await readDirectory(path);
  } catch {
    return [];
  }
}

/**
 * Moves a stale lock out of the way. A rename moves a file only one time, so
 * two waiters cannot both remove the same lock. A waiter that moved a fresh
 * lock, made by a faster waiter, puts it back.
 */
async function removeStaleLockFile(
  path: string,
  staleMs: number
): Promise<void> {
  const aside = `${path}.${randomUUID()}.stale`;

  try {
    await rename(path, aside);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return;
    }

    throw error;
  }

  const moved = await lstat(aside);

  if (Date.now() - moved.mtimeMs <= staleMs) {
    try {
      await link(aside, path);
    } catch (error) {
      if (
        !(error instanceof Error && "code" in error && error.code === "EEXIST")
      ) {
        throw error;
      }
    }
  }

  await rm(aside, { force: true });
}

/**
 * Runs `run` while this process holds an exclusive lock file, so processes
 * that share a directory take turns. A lock older than `staleMs` is from a
 * holder that crashed, so it is removed. After `waitMs` the call throws
 * `busy()` and does not run.
 */
export async function withLockFile<T>(
  path: string,
  options: { busy: () => Error; staleMs: number; waitMs: number },
  run: () => Promise<T>
): Promise<T> {
  await ensureDir(dirname(path));
  const owner = `${process.pid}:${randomUUID()}\n`;
  const deadline = Date.now() + options.waitMs;

  for (;;) {
    try {
      await writeFile(path, owner, { flag: "wx", mode: PRIVATE_FILE_MODE });
      break;
    } catch (error) {
      // SAFETY: Filesystem errors carry errno codes used by this retry policy.
      const code = (error as NodeJS.ErrnoException).code;

      // Windows gives one of these codes, not EEXIST, for a lock file that its
      // holder removes at that moment. The deadline keeps a real error visible.
      const removing =
        process.platform === "win32" &&
        code !== undefined &&
        WINDOWS_RENAME_RETRY_CODES.has(code);

      if (!(code === "EEXIST" || removing)) {
        throw error;
      }

      const held = await lstat(path).catch(() => null);

      if (!(held || removing)) {
        continue;
      }

      if (held && Date.now() - held.mtimeMs > options.staleMs) {
        await removeStaleLockFile(path, options.staleMs);
        continue;
      }

      if (Date.now() >= deadline) {
        throw removing ? error : options.busy();
      }

      await sleep(25);
    }
  }

  try {
    return await run();
  } finally {
    // A run longer than `staleMs` can lose the lock to another process. Then
    // the file is not ours to remove.
    if ((await readTextOrNull(path)) === owner) {
      await rm(path, { force: true });
    }
  }
}

export async function removeFile(path: string): Promise<void> {
  await unlink(path);
}

export function parseIni(raw: string) {
  const values: Record<string, string> = {};

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();

    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith(";")) {
      continue;
    }

    const separator = trimmed.indexOf("=");

    if (separator <= 0) {
      continue;
    }

    const key = trimmed.slice(0, separator).trim();
    const value = trimmed.slice(separator + 1).trim();
    values[key] = value;
  }

  return values;
}
