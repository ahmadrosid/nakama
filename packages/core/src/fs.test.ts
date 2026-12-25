import { afterEach, describe, expect, test } from "bun:test";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readText, withLockFile, writeTextFile } from "./fs";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  for (const directory of temporaryDirectories.splice(0)) {
    await rm(directory, { force: true, recursive: true });
  }
});

async function createExistingFile(mode: number): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "nakama-fs-"));
  temporaryDirectories.push(directory);
  const path = join(directory, "config.txt");
  await writeFile(path, "old", { mode });
  await chmod(path, mode);

  return path;
}

async function modeOf(path: string): Promise<number> {
  // biome-ignore lint/suspicious/noBitwiseOperators: permission bits are stored in st_mode.
  return (await stat(path)).mode & 0o777;
}

describe("writeTextFile permissions", () => {
  test("repairs an existing file to a custom mode by default", async () => {
    if (process.platform === "win32") {
      return;
    }

    const path = await createExistingFile(0o666);

    await writeTextFile(path, "new", { mode: 0o640 });

    expect(await modeOf(path)).toBe(0o640);
  });

  test("keeps existing permissions when chmod is explicitly disabled", async () => {
    if (process.platform === "win32") {
      return;
    }

    const path = await createExistingFile(0o666);

    await writeTextFile(path, "new", { chmod: false, mode: 0o640 });

    expect(await modeOf(path)).toBe(0o666);
  });
});

describe("writeTextFile atomic replace", () => {
  test("replaces the target and removes the temp file", async () => {
    const directory = await mkdtemp(join(tmpdir(), "nakama-fs-atomic-"));
    temporaryDirectories.push(directory);
    const path = join(directory, "cli.ini");

    await writeTextFile(path, "profile_id=one\n");
    await writeTextFile(path, "profile_id=two\n");

    expect(await readText(path)).toBe("profile_id=two\n");
    expect(await readdir(directory)).toEqual(["cli.ini"]);
  });

  test("allows overlapping writes to the same file", async () => {
    const directory = await mkdtemp(join(tmpdir(), "nakama-fs-atomic-"));
    temporaryDirectories.push(directory);
    const path = join(directory, "worker-heartbeat.json");
    const values = Array.from({ length: 20 }, (_, index) => String(index));

    await Promise.all(values.map((value) => writeTextFile(path, value)));

    expect(values).toContain(await readText(path));
    expect(await readdir(directory)).toEqual(["worker-heartbeat.json"]);
  });

  test.skipIf(process.platform !== "win32")(
    "removes the temp file when the rename keeps failing on Windows",
    async () => {
      const directory = await mkdtemp(join(tmpdir(), "nakama-fs-atomic-"));
      temporaryDirectories.push(directory);
      // Renaming a file onto a directory fails with EPERM on every attempt.
      const path = join(directory, "occupied");
      await mkdir(path);

      await expect(writeTextFile(path, "value")).rejects.toMatchObject({
        code: "EPERM",
      });
      expect(await readdir(directory)).toEqual(["occupied"]);
    }
  );
});

test("each waiter gets the lock file when many callers want it", async () => {
  const directory = await mkdtemp(join(tmpdir(), "nakama-fs-lock-"));
  temporaryDirectories.push(directory);
  const path = join(directory, "test.lock");
  let holders = 0;
  let mostHolders = 0;

  await Promise.all(
    Array.from({ length: 30 }, () =>
      withLockFile(
        path,
        { busy: () => new Error("busy"), staleMs: 60_000, waitMs: 20_000 },
        async () => {
          holders += 1;
          mostHolders = Math.max(mostHolders, holders);
          await Bun.sleep(1);
          holders -= 1;
        }
      )
    )
  );

  expect(mostHolders).toBe(1);
  expect(await readdir(directory)).toEqual([]);
}, 30_000);
