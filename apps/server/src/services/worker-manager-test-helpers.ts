import { afterEach, beforeEach, mock } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkerManagerService } from "./worker-manager-service";

export type Pm2Client = NonNullable<
  ConstructorParameters<typeof WorkerManagerService>[1]
>;

export function createMockPm2() {
  return {
    connect: mock((cb: (err: Error | null) => void) => cb(null)),
    delete: mock((_name: string, cb: (err: Error | null) => void) => cb(null)),
    describe: mock((_name: string, cb: Parameters<Pm2Client["list"]>[0]) =>
      cb(null, [])
    ),
    disconnect: mock(() => {}),
    flush: mock((_name: string, cb: (err: Error | null) => void) => cb(null)),
    list: mock((cb: Parameters<Pm2Client["list"]>[0]) => cb(null, [])),
    restart: mock((_name: string, cb: (err: Error | null) => void) => cb(null)),
    start: mock(
      (
        _opts: Parameters<Pm2Client["start"]>[0],
        cb: (err: Error | null) => void
      ) => cb(null)
    ),
    stop: mock((_name: string, cb: (err: Error | null) => void) => cb(null)),
  };
}

export const projectRoot = "/tmp/test-project";

/**
 * A fresh NAKAMA_CONFIG_DIR per test, removed after it. Returns a getter for
 * the current test's folder.
 */
export function setupWorkerManagerConfigDir(
  prefix = "nakama-worker-manager-"
): () => string | null {
  let configDir: string | null = null;

  beforeEach(async () => {
    configDir = await mkdtemp(join(tmpdir(), prefix));
    process.env.NAKAMA_CONFIG_DIR = configDir;
  });

  afterEach(async () => {
    if (configDir) {
      await rm(configDir, { force: true, recursive: true });
      configDir = null;
    }

    delete process.env.NAKAMA_CONFIG_DIR;
  });

  return () => configDir;
}
