import { afterEach, describe, expect, test } from "bun:test";
import { JOB_ENDED_PREFIX, type SessionJobsResponse } from "@nakama/core";
import {
  createScenario,
  tempRepo,
  useCodeModeTestEnv,
} from "../http/routes/code-session-test-helpers";
import { setupTestConfigDir } from "../test-config-dir";
import { BackgroundJobs } from "./background-jobs";
import { CodeTerminalService } from "./code-terminals";
import { waitForExit } from "./coding-agent-test-fixtures";
import type { TurnStart } from "./turn-runner";

setupTestConfigDir("nakama-background-jobs-test-");

useCodeModeTestEnv();

const FOREVER = "echo ready; sleep 60";

async function waitFor(check: () => boolean | Promise<boolean>, label: string) {
  const deadline = Date.now() + 8000;

  while (!(await check())) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${label}`);
    }

    await Bun.sleep(25);
  }
}

describe("background jobs in a Code chat", () => {
  async function chatScenario() {
    const scenario = await createScenario();
    const folder = tempRepo();
    await scenario.addProject(folder);
    const sessionId = await scenario.createCodeSession(folder);

    const messages = async () => {
      const response = await scenario.call(
        `/v1/sessions/${sessionId}/messages`
      );

      // SAFETY: the route returns SessionMessagesResponse.
      const body = (await response.json()) as {
        messages: { content: unknown; role: string }[];
      };

      return body.messages;
    };

    /** One turn in which the agent calls `name`, and what the tool returned. */
    const useTool = async (
      name: string,
      args: Record<string, string | boolean>
    ) => {
      scenario.callToolNext({
        arguments: args,
        id: crypto.randomUUID(),
        name,
      });

      const response = await scenario.call(
        `/v1/sessions/${sessionId}/messages`,
        "POST",
        { message: "go" }
      );

      expect(response.status).toBe(200);

      const result = (await messages()).findLast((m) => m.role === "tool");

      // SAFETY: tool results are stored as the JSON the tool returned.
      return (
        result?.content instanceof Object
          ? result.content
          : JSON.parse(String(result?.content))
      ) as { exitCode: number | null; id: string; output: string };
    };

    const status = async () => {
      const response = await scenario.call(`/v1/sessions/${sessionId}/jobs`);
      expect(response.status).toBe(200);

      // SAFETY: the route returns SessionJobsResponse.
      return (await response.json()) as SessionJobsResponse;
    };

    return { ...scenario, messages, sessionId, status, useTool };
  }

  test("a job keeps running after the reply, and the agent reads and stops it", async () => {
    const { seenMessages, status, useTool } = await chatScenario();

    const started = await useTool("bash", {
      background: true,
      command: FOREVER,
    });

    expect(started).toMatchObject({ exitCode: null });
    // It started after the message, so the message must not list it.
    expect(
      seenMessages.at(-1)?.findLast((message) => message.role === "user")
        ?.content
    ).toBe("go");
    expect(await status()).toMatchObject({
      jobs: [{ command: FOREVER, exitCode: null, id: started.id }],
      pending: true,
    });

    // A slow shell prints after the start has returned.
    let { output } = started;

    await waitFor(async () => {
      if (!output.includes("ready")) {
        output += (await useTool("job", { action: "output", id: started.id }))
          .output;
      }

      return output.includes("ready");
    }, "the first output");

    // Only new output comes back.
    const read = await useTool("job", { action: "output", id: started.id });
    expect(read.output).not.toContain("ready");

    const stopped = await useTool("job", { action: "stop", id: started.id });
    expect(stopped.exitCode).not.toBeNull();

    // A stop on purpose does not wake the agent.
    await Bun.sleep(300);
    expect(await status()).toMatchObject({ pending: false, wakeups: 0 });
  }, 20_000);

  test("the user reads and stops one job without a turn for the agent", async () => {
    const { call, messages, seenMessages, sessionId, status, useTool } =
      await chatScenario();

    const { id } = await useTool("bash", {
      background: true,
      command: "echo ready; sleep 1.7; echo later; sleep 60",
    });

    const path = `/v1/sessions/${sessionId}/jobs/${id}`;

    await waitFor(async () => {
      // SAFETY: the route returns BackgroundJobOutput.
      const job = (await (await call(path)).json()) as { output: string };

      return job.output.includes("later");
    }, "the new output");

    // The user's read leaves the output for the agent.
    expect((await useTool("job", { action: "output", id })).output).toContain(
      "later"
    );

    expect((await call(path, "DELETE")).status).toBe(204);
    expect((await status()).jobs).toEqual([]);
    // The agent can tell it from a crash.
    expect(JSON.stringify(await useTool("job", { action: "list" }))).toContain(
      "stoppedByUser"
    );
    await Bun.sleep(300);
    expect(await status()).toMatchObject({ pending: false, wakeups: 0 });

    // The model reads it beside the next message; the chat does not show it.
    await call(`/v1/sessions/${sessionId}/messages`, "POST", {
      message: "start it again",
    });

    const lastUser = (list: { content: unknown; role: string }[] = []) =>
      String(list.findLast((message) => message.role === "user")?.content);

    expect(lastUser(seenMessages.at(-1))).toContain(id);
    expect(lastUser(await messages())).toBe("start it again");

    const other = `/v1/sessions/${sessionId}/jobs/other`;
    expect((await call(other)).status).toBe(404);
    expect((await call(other, "DELETE")).status).toBe(404);
  }, 20_000);

  test("a job that ends by itself gives the agent a turn with its last output", async () => {
    const { messages, status, useTool } = await chatScenario();

    await useTool("bash", {
      background: true,
      command: "sleep 1.8; echo crashed-here; exit 7",
    });
    await waitFor(async () => {
      const now = await status();

      return now.wakeups === 1 && !now.pending;
    }, "the wake-up");
    await waitFor(
      async () => (await messages()).at(-1)?.role === "assistant",
      "the reply"
    );

    const note = (await messages()).findLast((m) => m.role === "user");
    expect(String(note?.content)).toStartWith(JOB_ENDED_PREFIX);
    expect(String(note?.content)).toContain("crashed-here");
    expect(String(note?.content)).toContain("7");
  }, 20_000);

  test("plan mode is not disturbed by a job that ends", async () => {
    const { call, sessionId, status, useTool } = await chatScenario();

    await useTool("bash", { background: true, command: "sleep 2; exit 1" });
    expect(
      (
        await call(`/v1/sessions/${sessionId}/messages`, "POST", {
          message: "plan it",
          planMode: true,
        })
      ).status
    ).toBe(200);
    await waitFor(async () => !(await status()).pending, "the end");
    expect((await status()).wakeups).toBe(0);
  }, 20_000);

  test("a chat that another chat closes loses its jobs", async () => {
    const { agent, sessionId, status, useTool } = await chatScenario();
    await useTool("bash", { background: true, command: FOREVER });

    expect(
      await agent.closeSession(sessionId, "org_code", { isPlatformAdmin: true })
    ).toBe(true);
    expect(await status()).toMatchObject({ jobs: [], pending: false });
  }, 20_000);

  test("the agent cannot start a job in plan mode", async () => {
    const { call, callToolNext, messages, sessionId, status } =
      await chatScenario();

    callToolNext({
      arguments: { background: true, command: FOREVER },
      id: "plan-job",
      name: "bash",
    });

    const response = await call(`/v1/sessions/${sessionId}/messages`, "POST", {
      message: "plan it",
      planMode: true,
    });

    expect(response.status).toBe(200);
    // The agent did try.
    expect((await messages()).some((m) => m.role === "tool")).toBe(true);
    expect((await status()).jobs).toEqual([]);
  }, 20_000);

  test("deleting the chat ends its jobs, and another chat cannot see them", async () => {
    const scenario = await chatScenario();
    const { call, codeTerminals, sessionId, useTool } = scenario;

    const started = await useTool("bash", {
      background: true,
      command: FOREVER,
    });

    expect(codeTerminals.get("another-chat", started.id)).toBeNull();
    // The Terminal panel holds only the shells the user opened.
    expect(codeTerminals.get(sessionId, started.id)).not.toBeNull();
    expect(codeTerminals.list(sessionId)).toEqual([]);
    expect((await call("/v1/sessions/missing/jobs")).status).toBe(404);

    await call(`/v1/sessions/${sessionId}`, "DELETE");
    expect(codeTerminals.get(sessionId, started.id)).toBeNull();
  }, 20_000);
});

describe("background jobs and access", () => {
  test("removing the project ends its jobs, and a job that ends there starts no reply", async () => {
    const scenario = await createScenario();
    const folder = tempRepo();
    await scenario.addProject(folder);
    const sessionId = await scenario.createCodeSession(folder);
    const jobs = scenario.agent.backgroundJobs;

    const start = (script: string) =>
      jobs
        ?.access({
          channel: "code",
          orgId: "org_code",
          profileId: "profile_owner",
          projectRoot: folder,
          sessionId,
        })
        .start({
          argv: ["bash", "-c", script],
          command: script,
          cwd: folder,
          env: process.env,
        });

    const remove = () =>
      scenario.call(
        `/v1/code/projects?path=${encodeURIComponent(folder)}`,
        "DELETE"
      );

    const job = await start(FOREVER);
    expect((await remove()).status).toBe(204);
    expect(scenario.codeTerminals.get(sessionId, job?.id ?? "")).toBeNull();

    // As if the job started while the project was removed.
    await start("sleep 1.8; exit 1");
    await waitFor(() => jobs?.status(sessionId).pending === false, "the end");
    expect(jobs?.status(sessionId).wakeups).toBe(0);
  }, 20_000);
});

describe("background job limits", () => {
  const terminals = new CodeTerminalService();

  afterEach(() => {
    terminals.closeAll();
  });

  function start(jobs: BackgroundJobs, sessionId: string, script: string) {
    return jobs
      .access({ channel: "code", orgId: "o", profileId: "p", sessionId })
      .start({
        argv: ["bash", "-c", script],
        command: script,
        cwd: process.cwd(),
        env: process.env,
      });
  }

  const done = { kind: "done", reply: "" } as const;

  test("a crash loop wakes the agent 3 times, and the user's message allows more", async () => {
    let turns = 0;
    let jobs: BackgroundJobs;

    jobs = new BackgroundJobs(terminals, {
      canWake: async () => true,
      startWaitMs: 200,
      startTurn: async (sessionId): Promise<TurnStart> => {
        turns += 1;
        // The agent starts the same broken server again.
        void start(jobs, sessionId, "sleep 0.4; exit 1").catch(() => {});

        return { done: Promise.resolve(done), status: "started" };
      },
    });

    await start(jobs, "loop", "sleep 0.4; exit 1");
    await waitFor(() => turns === 3, "3 wake-ups");
    await Bun.sleep(1000);
    expect(turns).toBe(3);

    jobs.userSpoke("loop");
    await start(jobs, "loop", "sleep 0.4; exit 1");
    await waitFor(() => turns === 4, "a wake-up after the user wrote");
  }, 25_000);

  // The start waits for the exit itself: a shell on a busy Windows runner can
  // need more than the 1.5 s the server waits.
  test("a command that fails at once says so in the call and does not wake the agent", async () => {
    let turns = 0;

    const jobs = new BackgroundJobs(terminals, {
      canWake: async () => true,
      startWaitMs: 15_000,
      startTurn: async (): Promise<TurnStart> => {
        turns += 1;

        return { done: Promise.resolve(done), status: "started" };
      },
    });

    expect(await start(jobs, "quick", "echo no; exit 3")).toMatchObject({
      exitCode: 3,
    });
    await Bun.sleep(300);
    expect(turns).toBe(0);
    expect(jobs.status("quick")).toMatchObject({ pending: false, wakeups: 0 });
  }, 20_000);

  test("a wake-up waits for the reply that runs", async () => {
    let busy = true;
    let started = 0;

    const jobs = new BackgroundJobs(terminals, {
      canWake: async () => true,
      startWaitMs: 200,
      retryMs: 20,
      startTurn: async (): Promise<TurnStart> => {
        if (busy) {
          return { status: "busy" };
        }

        started += 1;

        return { done: Promise.resolve(done), status: "started" };
      },
    });

    await start(jobs, "busy", "sleep 0.4; exit 1");
    await waitFor(() => jobs.status("busy").jobs[0]?.exitCode === 1, "the end");
    await Bun.sleep(100);
    expect(started).toBe(0);
    expect(jobs.status("busy").pending).toBe(true);

    busy = false;
    await waitFor(() => started === 1, "the wake-up");
  }, 15_000);

  test("jobs of a killed CLI stop, and jobs of an open one keep running", async () => {
    const jobs = new BackgroundJobs(terminals, {
      canWake: async () => true,
      cliCheckMs: 100,
      startTurn: async () => ({ status: "not_found" }),
      startWaitMs: 200,
    });

    // Git Bash has its own PIDs. On Windows, `$$` can be the PID of another
    // process, so read the Windows PID.
    const printPid =
      process.platform === "win32"
        ? "read -r pid < /proc/$$/winpid; echo pid=$pid"
        : "echo pid=$$";

    const startCli = (sessionId: string) =>
      jobs
        .access({ channel: "cli", orgId: "o", profileId: "p", sessionId })
        .start({
          argv: ["bash", "-c", `${printPid}; sleep 60; true`],
          command: "sleep",
          cwd: process.cwd(),
          env: process.env,
        });

    // An open CLI keeps asking for its jobs; a killed one does not.
    let killedAsks = true;

    const asking = setInterval(() => {
      jobs.status("open");

      if (killedAsks) {
        jobs.status("killed");
      }
    }, 30);

    try {
      const killed = await startCli("killed");
      const open = await startCli("open");
      let pid = 0;

      // The shell can take longer to start than the start waits.
      await waitFor(() => {
        const text = terminals.read("killed", killed.id, 0)?.text;
        pid = Number(/pid=(\d+)/.exec(text ?? "")?.[1] ?? 0);

        return pid > 0;
      }, "the PID");
      killedAsks = false;

      await waitFor(
        () => terminals.get("killed", killed.id) === null,
        "the cleanup"
      );
      expect(await waitForExit(pid, 8000)).toBe(true);
      await Bun.sleep(600);
      expect(terminals.get("open", open.id)?.exitCode).toBeNull();
    } finally {
      clearInterval(asking);
    }
  }, 15_000);

  test("the ninth job is refused", async () => {
    const jobs = new BackgroundJobs(terminals, {
      canWake: async () => true,
      startWaitMs: 200,
      startTurn: async () => ({ status: "not_found" }),
    });

    await Promise.all(
      Array.from({ length: 8 }, () => start(jobs, "many", "sleep 60"))
    );
    await expect(start(jobs, "many", "sleep 60")).rejects.toThrow("Too many");
  }, 15_000);

  test("ended jobs of other chats and failed starts do not use up the 8 places", async () => {
    const jobs = new BackgroundJobs(terminals, {
      canWake: async () => false,
      startWaitMs: 200,
      startTurn: async () => ({ status: "not_found" }),
    });

    const badFolder = () =>
      jobs
        .access({
          channel: "code",
          orgId: "o",
          profileId: "p",
          sessionId: "bad",
        })
        .start({
          argv: ["bash", "-c", "true"],
          command: "true",
          cwd: "/no/such/folder",
          env: process.env,
        });

    for (let index = 0; index < 8; index += 1) {
      await expect(badFolder()).rejects.toThrow();
    }

    const ended = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        start(jobs, `ended-${index}`, "true")
      )
    );

    // Starting a shell can take longer than the wait above, as on Windows.
    await waitFor(
      () =>
        ended.every(
          ({ id }, index) =>
            terminals.get(`ended-${index}`, id)?.exitCode !== null
        ),
      "the jobs to end"
    );
    expect((await start(jobs, "new", "sleep 60")).exitCode).toBeNull();
  }, 15_000);

  test("an ended job that lost its place still wakes the agent", async () => {
    let busy = true;
    const sent: string[] = [];

    const jobs = new BackgroundJobs(terminals, {
      canWake: async () => true,
      retryMs: 20,
      startTurn: async (_session, _org, message): Promise<TurnStart> => {
        if (busy) {
          return { status: "busy" };
        }

        sent.push(message);

        return { done: Promise.resolve(done), status: "started" };
      },
      startWaitMs: 200,
    });

    const crashed = await start(jobs, "a", "sleep 0.4; echo boom; exit 7");
    await waitFor(() => jobs.status("a").jobs[0]?.exitCode === 7, "the end");
    await Promise.all(
      Array.from({ length: 8 }, () => start(jobs, "b", "sleep 60"))
    );
    expect(terminals.get("a", crashed.id)).toBeNull();

    busy = false;
    await waitFor(() => sent.length === 1, "the wake-up");
    expect(sent[0]).toContain("boom");
    expect(sent[0]).toContain("7");
  }, 15_000);

  test("deleting an organization ends its jobs", async () => {
    const jobs = new BackgroundJobs(terminals, {
      canWake: async () => false,
      startTurn: async () => ({ status: "not_found" }),
      startWaitMs: 200,
    });

    const { id } = await start(jobs, "gone", "sleep 60");
    await jobs.closeWhere((chat) => chat.orgId === "other");
    expect(terminals.get("gone", id)).not.toBeNull();
    await jobs.closeWhere((chat) => chat.orgId === "o");
    expect(terminals.get("gone", id)).toBeNull();
  }, 15_000);

  test("deleting an agent ends its jobs", async () => {
    const jobs = new BackgroundJobs(terminals, {
      canWake: async () => false,
      startWaitMs: 200,
      startTurn: async () => ({ status: "not_found" }),
    });

    const { id } = await start(jobs, "gone", "sleep 60");
    await jobs.closeWhere((chat) => chat.profileId === "other");
    expect(terminals.get("gone", id)).not.toBeNull();
    await jobs.closeWhere((chat) => chat.profileId === "p");
    expect(terminals.get("gone", id)).toBeNull();
  }, 15_000);

  test("stop also ends what the command started", async () => {
    if (process.platform === "win32") {
      return;
    }

    const jobs = new BackgroundJobs(terminals, {
      canWake: async () => true,
      startWaitMs: 200,
      startTurn: async () => ({ status: "not_found" }),
    });

    const job = await start(
      jobs,
      "tree",
      "trap '' TERM HUP; sleep 60 & echo child=$!; wait"
    );

    const child = Number(/child=(\d+)/.exec(job.output)?.[1]);
    expect(() => process.kill(child, 0)).not.toThrow();

    await jobs
      .access({
        channel: "code",
        orgId: "o",
        profileId: "p",
        sessionId: "tree",
      })
      .stop(job.id);
    expect(await waitForExit(child, 8000)).toBe(true);
  }, 15_000);
});
