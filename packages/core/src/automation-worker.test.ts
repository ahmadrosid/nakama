import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  getAutomationWorkerHeartbeatStatus,
  isAutomationHeartbeatAlive,
  writeAutomationWorkerHeartbeat,
} from "./automation-worker";

let configDir: string | null = null;

async function useTempConfigDir(): Promise<string> {
  configDir = await mkdtemp(join(tmpdir(), "nakama-automation-worker-"));
  process.env.NAKAMA_CONFIG_DIR = configDir;

  return configDir;
}

async function cleanupTempConfigDir(): Promise<void> {
  if (configDir) {
    await rm(configDir, { force: true, recursive: true });
    configDir = null;
  }

  delete process.env.NAKAMA_CONFIG_DIR;
}

describe("automation-worker heartbeat", () => {
  test("only a fresh, running heartbeat is alive", () => {
    const fresh = {
      pid: process.pid,
      running: true,
      scheduledJobs: 1,
      updatedAt: new Date().toISOString(),
    };

    const stale = {
      ...fresh,
      updatedAt: new Date(Date.now() - 60_000).toISOString(),
    };

    expect(isAutomationHeartbeatAlive(fresh)).toBe(true);
    expect(isAutomationHeartbeatAlive(stale, 45_000)).toBe(false);
    expect(isAutomationHeartbeatAlive({ ...fresh, running: false })).toBe(
      false
    );
  });

  test("status reflects heartbeat freshness", async () => {
    await useTempConfigDir();

    try {
      await writeAutomationWorkerHeartbeat(true, 5);
      const status = await getAutomationWorkerHeartbeatStatus();

      expect(status.running).toBe(true);
      expect(status.scheduledJobs).toBe(5);
      expect(status.pid).toBe(process.pid);
    } finally {
      await cleanupTempConfigDir();
    }
  });
});
