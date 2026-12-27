import { describe, expect, test } from "bun:test";
import { NakamaClient } from "@nakama/client";
import type { AutomationSchedule } from "@nakama/core";
import type {
  ListSkillCuratorOrgsResponse,
  RunSkillCuratorInternalRequest,
} from "@nakama/core/contract";
import { AutomationWorkerScheduler } from "./scheduler";

function createMockClient(
  overrides: Partial<{
    listAutomationSchedules: () => Promise<AutomationSchedule[]>;
    runAutomationInternal: (
      id: string,
      orgId: string,
      runAt?: string
    ) => Promise<void>;
    getAutomationWorkerSettings: () => Promise<{ pollIntervalMinutes: number }>;
    getTimezone: () => Promise<string>;
    listSkillCuratorOrgs: () => Promise<ListSkillCuratorOrgsResponse>;
    runSkillCuratorInternal: (
      orgId: string,
      request: RunSkillCuratorInternalRequest,
      signal?: AbortSignal
    ) => Promise<never>;
  }> = {}
): NakamaClient {
  const mockClient = {
    getTimezone: async () => "UTC",
    listAutomationSchedules: async () => [],
    listSkillCuratorOrgs: async () => ({ orgs: [] }),
    runAutomationInternal: async () => {},
    ...overrides,
  };

  // SAFETY: The scheduler calls only the methods supplied by this mock.
  return mockClient as NakamaClient;
}

/** Waits until `done` holds; a curator pass runs in the background. */
async function waitFor(done: () => boolean): Promise<void> {
  for (let tries = 0; tries < 200; tries++) {
    if (done()) {
      // Let the pass settle its in-flight guard.
      await Bun.sleep(5);

      return;
    }

    await Bun.sleep(5);
  }

  throw new Error("Condition was not met in time.");
}

describe("AutomationWorkerScheduler", () => {
  test("starts and loads schedules from client", async () => {
    const schedules: AutomationSchedule[] = [
      {
        cron: "0 * * * *",
        id: "a1",
        orgId: "o1",
        profileId: "p1",
        timezone: "UTC",
      },
    ];

    const client = createMockClient({
      listAutomationSchedules: async () => schedules,
    });

    const scheduler = new AutomationWorkerScheduler(client);
    await scheduler.start();

    expect(scheduler.getStatus()).toEqual({ running: true, scheduledJobs: 1 });
    scheduler.stop();
  });

  test("isolates a failed Curator run and holds its retry", async () => {
    const curatorPath = "/v1/internal/curator/orgs";
    const requests: Array<{ body: unknown; method: string; path: string }> = [];

    const client = new NakamaClient({
      baseUrl: "http://nakama.test",
      async fetch(input, init) {
        const request = new Request(input, init);
        const { pathname } = new URL(request.url);

        if (pathname === "/v1/settings/timezone") {
          return Response.json({ timezone: "UTC" });
        }

        if (pathname === "/v1/internal/automations/schedules") {
          return Response.json([]);
        }

        if (pathname === curatorPath) {
          return Response.json({
            orgs: [
              {
                id: "failing-org",
                skillsCuratorEnabled: true,
                skillsCuratorLastRunAt: null,
              },
              {
                id: "recent-org",
                skillsCuratorEnabled: true,
                skillsCuratorLastRunAt: new Date().toISOString(),
              },
              {
                id: "due-org",
                skillsCuratorEnabled: true,
                skillsCuratorLastRunAt: "2000-01-01T00:00:00.000Z",
              },
            ],
          });
        }

        const body: unknown = await request.json();
        requests.push({ body, method: request.method, path: pathname });

        if (pathname === `${curatorPath}/failing-org/run`) {
          return Response.json({ error: "Curator failed" }, { status: 500 });
        }

        return Response.json({ result: { status: "completed" } });
      },
    });

    const callbacks: Array<() => Promise<void>> = [];
    const originalSetInterval = globalThis.setInterval;
    const originalClearInterval = globalThis.clearInterval;
    // SAFETY: The mock uses a numeric sentinel only as an opaque timer handle.
    globalThis.setInterval = ((callback: () => Promise<void>) => {
      callbacks.push(callback);

      // SAFETY: The scheduler stores and clears this opaque mocked timer handle.
      return 1 as ReturnType<typeof setInterval>;
    }) as typeof setInterval;
    // SAFETY: The mock accepts and ignores the opaque timer handle.
    globalThis.clearInterval = (() => undefined) as typeof clearInterval;

    const scheduler = new AutomationWorkerScheduler(client);

    try {
      await scheduler.start();
      await waitFor(() => requests.length === 2);

      const firstPass = [
        {
          body: { trigger: "seed" },
          method: "POST",
          path: `${curatorPath}/failing-org/run`,
        },
        {
          body: { trigger: "schedule" },
          method: "POST",
          path: `${curatorPath}/due-org/run`,
        },
      ];

      expect(requests).toEqual(firstPass);

      scheduler.beginPolling(5 * 60 * 1000);
      await callbacks[0]!();
      await waitFor(() => requests.length === 3);

      // The list still shows due-org as due; failing-org waits for its retry.
      expect(requests).toEqual([...firstPass, firstPass[1]!]);
    } finally {
      scheduler.stop();
      globalThis.setInterval = originalSetInterval;
      globalThis.clearInterval = originalClearInterval;
    }
  });

  test("stops a Curator pass after three failures in a row", async () => {
    const runs: string[] = [];

    const client = createMockClient({
      listSkillCuratorOrgs: async () => ({
        orgs: ["o1", "o2", "o3", "o4"].map((id) => ({
          id,
          skillsCuratorEnabled: true,
          skillsCuratorLastRunAt: null,
        })),
      }),
      runSkillCuratorInternal: async (orgId: string) => {
        runs.push(orgId);

        throw new Error("Server is down");
      },
    });

    const scheduler = new AutomationWorkerScheduler(client);
    await scheduler.start();
    await waitFor(() => runs.length === 3);
    scheduler.stop();

    expect(runs).toEqual(["o1", "o2", "o3"]);
  });

  test("reschedules polling when the workspace-global interval changes", async () => {
    const callbacks: Array<() => Promise<void>> = [];
    const intervals: number[] = [];
    const originalSetInterval = globalThis.setInterval;
    const originalClearInterval = globalThis.clearInterval;
    // SAFETY: The mock uses a numeric sentinel only as an opaque timer handle.
    globalThis.setInterval = ((
      callback: () => Promise<void>,
      interval: number
    ) => {
      callbacks.push(callback);
      intervals.push(interval);

      // SAFETY: The scheduler stores and clears this opaque mocked timer handle.
      return 1 as ReturnType<typeof setInterval>;
    }) as typeof setInterval;
    // SAFETY: The mock accepts and ignores the opaque timer handle.
    globalThis.clearInterval = (() => undefined) as typeof clearInterval;

    try {
      const scheduler = new AutomationWorkerScheduler(
        createMockClient({
          getAutomationWorkerSettings: async () => ({
            pollIntervalMinutes: 10,
          }),
        })
      );

      scheduler.beginPolling(5 * 60 * 1000);
      await callbacks[0]!();

      expect(intervals).toEqual([5 * 60 * 1000, 10 * 60 * 1000]);
      scheduler.stop();
    } finally {
      globalThis.setInterval = originalSetInterval;
      globalThis.clearInterval = originalClearInterval;
    }
  });

  test("passes the org and one-time schedule to the internal run endpoint", async () => {
    const calls: Array<[string, string, string | undefined]> = [];
    const runAt = new Date(Date.now() + 50).toISOString();

    const client = createMockClient({
      listAutomationSchedules: async () => [
        {
          id: "a1",
          orgId: "o1",
          profileId: "p1",
          runAt,
          timezone: "UTC",
        },
      ],
      runAutomationInternal: async (id, orgId, at) => {
        calls.push([id, orgId, at]);
      },
    });

    const scheduler = new AutomationWorkerScheduler(client);
    await scheduler.start();
    await Bun.sleep(150);
    scheduler.stop();

    expect(calls).toEqual([["a1", "o1", runAt]]);
  });

  test("keeps reloading schedules while a Curator pass runs", async () => {
    const calls: string[] = [];
    const curatorSignals: AbortSignal[] = [];
    let oneTime: AutomationSchedule | null = null;

    const client = createMockClient({
      getAutomationWorkerSettings: async () => ({ pollIntervalMinutes: 5 }),
      listAutomationSchedules: async () => (oneTime ? [oneTime] : []),
      listSkillCuratorOrgs: async () => ({
        orgs: [
          {
            id: "o1",
            skillsCuratorEnabled: true,
            skillsCuratorLastRunAt: null,
          },
        ],
      }),
      runAutomationInternal: async (id) => {
        calls.push(id);
      },
      // The pass runs until the worker stops it.
      runSkillCuratorInternal: (_orgId, _body, signal) => {
        if (signal) {
          curatorSignals.push(signal);
        }

        return new Promise<never>((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(signal.reason));
        });
      },
    });

    const callbacks: Array<() => Promise<void>> = [];
    const originalSetInterval = globalThis.setInterval;
    const originalClearInterval = globalThis.clearInterval;
    // An idle real timer stands in for the poll; the test runs its callback.
    const idleTimer = originalSetInterval(() => undefined, 60 * 60 * 1000);
    // SAFETY: The mock keeps the callback and returns a real timer handle.
    globalThis.setInterval = ((callback: () => Promise<void>) => {
      callbacks.push(callback);

      return idleTimer;
    }) as typeof setInterval;
    // SAFETY: The mock accepts and ignores the opaque timer handle.
    globalThis.clearInterval = (() => undefined) as typeof clearInterval;

    const scheduler = new AutomationWorkerScheduler(client);

    try {
      await scheduler.start();
      await waitFor(() => curatorSignals.length === 1);

      // Saved after the curator pass started, due shortly after.
      oneTime = {
        id: "one-time",
        orgId: "o1",
        profileId: "p1",
        runAt: new Date(Date.now() + 100).toISOString(),
        timezone: "UTC",
      };

      scheduler.beginPolling(5 * 60 * 1000);
      await callbacks[0]!();
      await waitFor(() => calls.length === 1);

      expect(calls).toEqual(["one-time"]);
      // The running pass is not started a second time.
      expect(curatorSignals).toHaveLength(1);
      expect(curatorSignals[0]?.aborted).toBe(false);
    } finally {
      scheduler.stop();
      globalThis.setInterval = originalSetInterval;
      globalThis.clearInterval = originalClearInterval;
      clearInterval(idleTimer);
    }

    expect(curatorSignals[0]?.aborted).toBe(true);
  });
});
