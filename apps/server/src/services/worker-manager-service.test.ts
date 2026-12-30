import { describe, expect, mock, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readWorkerDesiredState, setWorkerDesiredRunning } from "@nakama/core";
import {
  getChannelConfigDir,
  withPairingConfigLock,
} from "@nakama/core/channel-config-shared";
import { saveWhatsAppConfig } from "@nakama/core/whatsapp-config";
import { WorkerManagerService } from "./worker-manager-service";
import {
  createMockPm2,
  type Pm2Client,
  projectRoot,
  setupWorkerManagerConfigDir,
} from "./worker-manager-test-helpers";

interface Pm2Common {
  prepareAppConf(
    options: { cwd: string },
    app: Parameters<Pm2Client["start"]>[0]
  ): { env: Record<string, string | undefined> };
}

// SAFETY: pm2 ships no types for this module; this is its exported shape.
const { prepareAppConf } = createRequire(import.meta.url)(
  "pm2/lib/Common.js"
) as Pm2Common;

const getConfigDir = setupWorkerManagerConfigDir();

describe("WorkerManagerService", () => {
  test("a save runs at once when the stopped worker left its pairing lock", async () => {
    const owner = { orgId: "org_lock", profileId: "profile_lock" };
    const directory = getChannelConfigDir("telegram", owner);
    const worker = Bun.spawn(["true"]);
    await worker.exited;
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "pairing.lock"), `${worker.pid}:dead\n`);

    const service = new WorkerManagerService(projectRoot, createMockPm2());
    const started = Date.now();

    await service.saveChannelConfig(
      "telegram",
      owner,
      () => withPairingConfigLock(directory, async () => {}),
      false
    );

    expect(Date.now() - started).toBeLessThan(2000);
  });

  test("a save leaves a pairing lock that a live process holds", async () => {
    const owner = { orgId: "org_lock", profileId: "profile_lock" };
    const directory = getChannelConfigDir("telegram", owner);
    const path = join(directory, "pairing.lock");
    await mkdir(directory, { recursive: true });
    await writeFile(path, `${process.pid}:live\n`);

    await new WorkerManagerService(
      projectRoot,
      createMockPm2()
    ).saveChannelConfig("telegram", owner, async () => {}, false);

    expect(await readFile(path, "utf8")).toBe(`${process.pid}:live\n`);
  });

  test("worker actions reject an unknown worker", async () => {
    const service = new WorkerManagerService(projectRoot, createMockPm2());

    for (const method of [
      "startWorker",
      "stopWorker",
      "restartWorker",
      "getWorkerLogs",
      "clearWorkerLogs",
    ] as const) {
      const result =
        method === "getWorkerLogs"
          ? service.getWorkerLogs("foobar", 10)
          : service[method]("foobar");

      await expect(result).rejects.toThrow();
    }
  });

  test("recovery starts a worker whose old heartbeat pid now names another process", async () => {
    const owner = { orgId: "org_a", profileId: "agent_a" };
    const dir = getChannelConfigDir("telegram", owner);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "config.ini"), "bot_token=1:token\n");

    // After a VM restart the old worker's pid can belong to any live process.
    await writeFile(
      join(dir, "worker-heartbeat.json"),
      JSON.stringify({ pid: process.pid, updatedAt: new Date().toISOString() })
    );

    await setWorkerDesiredRunning("telegram", true, owner);
    await setWorkerDesiredRunning("automation", false);
    const pm2 = createMockPm2();
    await new WorkerManagerService(projectRoot, pm2).recoverDesiredWorkers();
    // SAFETY: The test fixture matches the contract used by this test.
    const starts = (pm2.start as ReturnType<typeof mock>).mock.calls;
    expect(starts).toHaveLength(1);
    expect(starts[0][0].env.NAKAMA_CHANNEL_PROFILE_ID).toBe(owner.profileId);
  });

  describe("startWorker", () => {
    test("uses separate processes and desired state per WhatsApp organization", async () => {
      const pm2 = createMockPm2();
      const service = new WorkerManagerService(projectRoot, pm2);
      await service.startWorker("whatsapp", "org_a");
      await service.startWorker("whatsapp", "org_b");
      // SAFETY: The test fixture matches the contract used by this test.
      const calls = (pm2.start as ReturnType<typeof mock>).mock.calls;
      expect(calls[0][0].name).not.toBe(calls[1][0].name);
      expect(calls[0][0].env.NAKAMA_WHATSAPP_ORG_ID).toBe("org_a");
      expect(calls[1][0].env.NAKAMA_WHATSAPP_ORG_ID).toBe("org_b");
      // SAFETY: The test fixture matches the contract used by this test.
      (pm2.list as ReturnType<typeof mock>).mockImplementation((cb) =>
        cb(null, [
          { name: calls[0][0].name, pid: 101, pm2_env: { status: "online" } },
          { name: calls[1][0].name, pid: 202, pm2_env: { status: "stopped" } },
        ])
      );
      expect(
        (await service.getAllWorkerStatuses("org_a")).whatsapp.status
      ).toBe("online");
      expect(
        (await service.getAllWorkerStatuses("org_b")).whatsapp.status
      ).toBe("stopped");
      expect((await service.getAllWorkerStatuses()).whatsapp.status).not.toBe(
        "online"
      );
      await service.getWorkerLogs("whatsapp", 10, "org_b");
      expect(pm2.describe).toHaveBeenLastCalledWith(
        calls[1][0].name,
        expect.any(Function)
      );
      await service.stopWorker("whatsapp", "org_a");
      expect((await readWorkerDesiredState("org_a")).whatsapp).toBe(false);
      expect((await readWorkerDesiredState("org_b")).whatsapp).toBe(true);
      expect((await readWorkerDesiredState()).whatsapp).toBe(false);
      expect(pm2.stop).toHaveBeenLastCalledWith(
        calls[0][0].name,
        expect.any(Function)
      );
    });

    test("starts telegram worker with correct script path", async () => {
      const mockPm2 = createMockPm2();
      const service = new WorkerManagerService(projectRoot, mockPm2);

      await service.startWorker("telegram");

      expect(mockPm2.stop).toHaveBeenCalledWith(
        "telegram",
        expect.any(Function)
      );
      expect(mockPm2.delete).toHaveBeenCalledWith(
        "telegram",
        expect.any(Function)
      );
      expect(mockPm2.start).toHaveBeenCalledTimes(1);
      // SAFETY: The test fixture matches the contract used by this test.
      const opts = (mockPm2.start as ReturnType<typeof mock>).mock.calls[0][0];
      expect(opts.script).toBe("bun");
      expect(opts.args).toContain("apps/platform/telegram/src/index.ts");
      expect(opts.interpreter).toBeUndefined();
      expect(opts.name).toBe("telegram");
      expect(await readWorkerDesiredState()).toEqual({
        automation: true,
        discord: false,
        slack: false,
        teams: false,
        telegram: true,
        whatsapp: false,
      });
    });

    test("PM2 gives up on a worker that crashes at every start", async () => {
      const mockPm2 = createMockPm2();
      const service = new WorkerManagerService(projectRoot, mockPm2);
      const owner = { orgId: "org_a", profileId: "agent_a" };
      await saveWhatsAppConfig({}, owner);
      await service.startWorker("telegram");
      await service.startWorker("automation");
      await service.startWorker("whatsapp", owner);

      // SAFETY: The test fixture matches the contract used by this test.
      const starts = (mockPm2.start as ReturnType<typeof mock>).mock.calls;
      expect(starts).toHaveLength(3);

      for (const [opts] of starts) {
        // The rule in pm2/lib/God.js. A crash waits up to 3 s for its report.
        const uptime = 5000;
        let elapsed = 0;
        let delay = 0;
        let unstable = 0;

        for (let crash = 0; crash < 100; crash++) {
          elapsed += uptime;

          if (
            elapsed < opts.min_uptime * opts.max_restarts &&
            uptime < opts.min_uptime
          ) {
            unstable += 1;
          }

          if (unstable >= opts.max_restarts) {
            break;
          }

          delay = delay
            ? Math.min(15_000, delay * 1.5)
            : opts.exp_backoff_restart_delay;
          elapsed += delay;
        }

        expect(unstable).toBe(opts.max_restarts);
        // Long enough for a server that restarts at the same time.
        expect(elapsed).toBeGreaterThan(60_000);
      }
    });

    test("a worker that PM2 gave up on shows as errored", async () => {
      const mockPm2 = createMockPm2();
      const service = new WorkerManagerService(projectRoot, mockPm2);

      for (const [created_at, status] of [
        [Date.now(), null],
        [null, "errored"],
      ] as const) {
        mockPm2.list = mock((cb: Parameters<Pm2Client["list"]>[0]) =>
          cb(null, [
            {
              name: "automation",
              pm2_env: { created_at, status: "waiting restart" },
            },
          ])
        );
        expect((await service.getWorkerStatus("automation"))?.status).toBe(
          status
        );
      }
    });

    test("a data restore also stops a worker that waits for its restart", async () => {
      const mockPm2 = createMockPm2();

      mockPm2.list = mock((cb: Parameters<Pm2Client["list"]>[0]) =>
        cb(null, [
          { name: "automation", pm2_env: { status: "waiting restart" } },
        ])
      );
      const service = new WorkerManagerService(projectRoot, mockPm2);
      await service.pauseDataWorkers();
      expect(mockPm2.stop).toHaveBeenCalledWith(
        "automation",
        expect.any(Function)
      );
    });

    test("keeps secrets out of the worker environment", async () => {
      const secrets = [
        "NAKAMA_SECRETS_KEY",
        "NAKAMA_SECRETS_KEY_NEXT",
        "NAKAMA_EMAIL_PASSWORD",
        "NAKAMA_LICENSE_KEY",
        "OPENAI_API_KEY",
      ];

      for (const key of secrets) {
        process.env[key] = "server-only-secret";
      }

      process.env.NAKAMA_WORKER_TEST_PLAIN = "kept";

      try {
        const mockPm2 = createMockPm2();
        const service = new WorkerManagerService(projectRoot, mockPm2);

        await service.startWorker("telegram");

        // SAFETY: The test fixture matches the contract used by this test.
        const opts = (mockPm2.start as ReturnType<typeof mock>).mock
          .calls[0][0];

        const app = prepareAppConf({ cwd: projectRoot }, { ...opts });

        expect(secrets.filter((key) => key in app.env)).toEqual([]);
        expect(app.env.NAKAMA_WORKER_TEST_PLAIN).toBe("kept");
        expect(app.env.NAKAMA_CONFIG_DIR).toBe(getConfigDir() ?? undefined);
      } finally {
        for (const key of [...secrets, "NAKAMA_WORKER_TEST_PLAIN"]) {
          delete process.env[key];
        }
      }
    });

    test("keeps PM2 process keys out of the worker env", async () => {
      const pm2Keys = {
        _km_monitored: "true",
        args: "run start",
        cron_restart: "0 4 * * *",
        cwd: "/srv/nakama",
        exec_mode: "fork_mode",
        kill_timeout: "3000",
        km_link: "false",
        max_restarts: "10",
        name: "nakama",
        namespace: "default",
        pm_cwd: "/srv/nakama",
        pm_exec_path: "/usr/local/bin/bun",
        pm_id: "17",
        status: "online",
        uid: "1000",
        updateEnv: "true",
      };

      const operatorEnv = { app_env: "prod", db_name: "nakama" };

      const previous = new Map(
        [...Object.keys(pm2Keys), ...Object.keys(operatorEnv), "PWD"].map(
          (key) => [key, process.env[key]]
        )
      );

      async function startedEnv() {
        const pm2 = createMockPm2();
        await new WorkerManagerService(projectRoot, pm2).startWorker(
          "telegram"
        );

        // SAFETY: startWorker completes the mock's single start call.
        const options = (pm2.start as ReturnType<typeof mock>).mock.calls[0][0];

        return prepareAppConf({ cwd: projectRoot }, { ...options }).env;
      }

      try {
        Object.assign(process.env, pm2Keys, operatorEnv);
        process.env.PWD = "/srv/previous-worker";

        const underPm2 = await startedEnv();

        expect(Object.keys(pm2Keys).filter((key) => key in underPm2)).toEqual(
          []
        );
        expect(underPm2.db_name).toBe("nakama");
        expect(underPm2.app_env).toBe("prod");
        expect(underPm2.PWD).toBe(projectRoot);

        delete process.env.pm_id;
        process.env.PWD = "/srv/previous-worker";

        const local = await startedEnv();

        expect(Object.keys(pm2Keys).filter((key) => key in local)).toEqual([]);
        expect(local.db_name).toBe("nakama");
        expect(local.PWD).toBe(projectRoot);
      } finally {
        for (const [key, value] of previous) {
          if (value === undefined) {
            delete process.env[key];
          } else {
            process.env[key] = value;
          }
        }
      }
    });

    test("rejects an unscoped whatsapp worker when org accounts exist", async () => {
      await saveWhatsAppConfig({ profileId: "well-test" }, "org_a");
      await saveWhatsAppConfig({ profileId: "finance" }, "org_b");
      const mockPm2 = createMockPm2();
      const service = new WorkerManagerService(projectRoot, mockPm2);

      await expect(service.startWorker("whatsapp")).rejects.toThrow(
        "organization scope"
      );
      expect(mockPm2.start).not.toHaveBeenCalled();
    });

    test("starts worker from dist when dist build exists", async () => {
      const tmpProjectRoot = await mkdtemp(
        join(tmpdir(), "nakama-worker-dist-")
      );

      const distFilePath = join(
        tmpProjectRoot,
        "apps/platform/whatsapp/dist/index.js"
      );

      await mkdir(join(tmpProjectRoot, "apps/platform/whatsapp/dist"), {
        recursive: true,
      });
      await writeFile(distFilePath, "console.log('ok')");

      const mockPm2 = createMockPm2();
      const service = new WorkerManagerService(tmpProjectRoot, mockPm2);

      await service.startWorker("whatsapp");

      // SAFETY: The test fixture matches the contract used by this test.
      const opts = (mockPm2.start as ReturnType<typeof mock>).mock.calls[0][0];
      expect(opts.args).toContain("apps/platform/whatsapp/dist/index.js");

      await rm(tmpProjectRoot, { force: true, recursive: true });
    });

    test("throws when PM2 start fails", async () => {
      const mockPm2 = createMockPm2();
      mockPm2.start = mock(
        (
          _opts: Parameters<Pm2Client["start"]>[0],
          cb: (err: Error | null) => void
        ) => cb(new Error("PM2 start failed"))
      );
      const service = new WorkerManagerService(projectRoot, mockPm2);

      await expect(service.startWorker("telegram")).rejects.toThrow(
        "PM2 start failed"
      );
    });
  });

  describe("stopWorker", () => {
    test("a restore pause stops the process and preserves desired recovery state", async () => {
      await setWorkerDesiredRunning("automation", true);
      const pm2 = createMockPm2();
      const service = new WorkerManagerService(projectRoot, pm2);
      await service.stopWorker("automation", null, true);
      expect(pm2.stop).toHaveBeenCalled();
      expect((await readWorkerDesiredState()).automation).toBe(true);
    });
  });

  describe("getWorkerStatus", () => {
    test("returns managed status for running worker", async () => {
      const mockPm2 = createMockPm2();
      mockPm2.list = mock((cb: Parameters<Pm2Client["list"]>[0]) =>
        cb(null, [
          {
            monit: { cpu: 2.5, memory: 45_000_000 },
            name: "telegram",
            pid: 1234,
            pm2_env: { pm_uptime: Date.now() - 60_000, status: "online" },
          },
        ])
      );
      const service = new WorkerManagerService(projectRoot, mockPm2);

      const status = await service.getWorkerStatus("telegram");

      expect(status).toEqual({
        cpuPercent: 2.5,
        managed: true,
        memoryMb: 42.92,
        status: "online",
        uptimeSeconds: expect.any(Number),
      });
    });

    test("returns managed: true / stopped when worker not in PM2 list", async () => {
      const mockPm2 = createMockPm2();
      mockPm2.list = mock((cb: Parameters<Pm2Client["list"]>[0]) =>
        cb(null, [])
      );
      const service = new WorkerManagerService(projectRoot, mockPm2);

      const status = await service.getWorkerStatus("telegram");

      expect(status).toEqual({
        cpuPercent: null,
        managed: true,
        memoryMb: null,
        status: "stopped",
        uptimeSeconds: null,
      });
    });

    test("returns managed: false when PM2 connect fails", async () => {
      const mockPm2 = createMockPm2();
      mockPm2.connect = mock((cb: (err: Error | null) => void) =>
        cb(new Error("PM2 daemon not running"))
      );
      const service = new WorkerManagerService(projectRoot, mockPm2);

      const status = await service.getWorkerStatus("telegram");

      expect(status).toEqual({
        cpuPercent: null,
        error: "PM2 daemon not running",
        managed: false,
        memoryMb: null,
        status: null,
        uptimeSeconds: null,
      });
    });

    test("returns null for unknown worker", async () => {
      const service = new WorkerManagerService(projectRoot, createMockPm2());
      const status = await service.getWorkerStatus("foobar");
      expect(status).toBeNull();
    });
  });
});
