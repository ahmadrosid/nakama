import { expect, spyOn, test } from "bun:test";
import { NakamaClient } from "@nakama/client";
import type { ProfileSummary } from "@nakama/core";
import { createJobFollower, runChat } from "./chat";
import * as profile from "./profile";
import { TerminalInput } from "./terminal-input";
import { TerminalRenderer } from "./terminal-renderer";

const running = { command: "bun run dev", exitCode: null, id: "job" };

test("shows a running job, prints the reply about its end, and keeps typed text", async () => {
  // SAFETY: These fields cover every profile value read by this test.
  const selected = { id: "test", model: null, name: "Test" } as ProfileSummary;
  const client = new NakamaClient();
  const session = client.createChatSession("chat", "cli");
  const ready = Promise.withResolvers<(chunk: string) => void>();
  const shown = Promise.withResolvers<void>();
  const exit = new AbortController();
  const counts: number[] = [];
  const typed: string[] = [];
  let chunks = "";
  let wakeups = 0;

  const spies = [
    spyOn(profile, "resolveStartupProfile").mockResolvedValue({
      profile: selected,
      profileId: selected.id,
    }),
    spyOn(client, "listProfiles").mockResolvedValue({ profiles: [selected] }),
    spyOn(client, "createSession").mockResolvedValue(session),
    spyOn(session, "sendStream").mockResolvedValue("started"),
    spyOn(client, "getSessionJobs").mockImplementation(async () => ({
      jobs: [running],
      pending: true,
      wakeups,
    })),
    spyOn(client, "subscribeSessionStream").mockImplementation(
      async (_id, handlers) => {
        if (!(handlers instanceof Function)) {
          handlers.onChunk?.("The server crashed.");
        }

        shown.resolve();

        return { reconnected: true };
      }
    ),
    spyOn(TerminalRenderer.prototype, "apply").mockReturnValue(true),
    spyOn(TerminalRenderer.prototype, "isEnabled").mockReturnValue(true),
    spyOn(TerminalRenderer.prototype, "anchorFromCursor").mockResolvedValue(),
    spyOn(TerminalRenderer.prototype, "setRunningJobs").mockImplementation(
      (count) => {
        counts.push(count);
      }
    ),
    spyOn(TerminalRenderer.prototype, "setComposerState").mockImplementation(
      (state) => {
        typed.push(state.value);
      }
    ),
    spyOn(TerminalRenderer.prototype, "appendStreamChunk").mockImplementation(
      (text) => {
        chunks += text;
      }
    ),
    spyOn(TerminalInput.prototype, "start").mockImplementation(() => {}),
    spyOn(TerminalInput.prototype, "stop").mockImplementation(() => {}),
    spyOn(TerminalInput.prototype, "onInput").mockImplementation((listener) => {
      ready.resolve(listener);

      return () => {};
    }),
    spyOn(process.stdout, "write").mockReturnValue(true),
  ];

  const stopJobs = spyOn(client, "stopSessionJobs").mockResolvedValue();

  const chat = runChat({
    channel: "cli",
    client,
    offline: true,
    signal: exit.signal,
  });

  try {
    const emit = await ready.promise;
    emit("start the server");
    emit("\r");
    await Bun.sleep(20);
    expect(counts.at(-1)).toBe(1);

    wakeups = 1;
    emit("half a mess");
    await shown.promise;
    await Bun.sleep(20);
    expect(chunks).toBe("The server crashed.");
    expect(typed.at(-1)).toBe("half a mess");
    expect(stopJobs).not.toHaveBeenCalled();

    exit.abort();
    await chat;
    expect(stopJobs).toHaveBeenCalledTimes(1);
  } finally {
    exit.abort();
    await chat;
    stopJobs.mockRestore();

    for (const spy of spies) {
      spy.mockRestore();
    }
  }
}, 10_000);

test("a new chat stops the old chat's jobs, and a chat without jobs is not polled", async () => {
  const client = new NakamaClient();
  let session = client.createChatSession("old", "cli");
  const counts: number[] = [];

  const getJobs = spyOn(client, "getSessionJobs").mockImplementation(
    async (id) =>
      id === "old"
        ? { jobs: [running], pending: true, wakeups: 0 }
        : { jobs: [], pending: false, wakeups: 0 }
  );

  const stopJobs = spyOn(client, "stopSessionJobs").mockResolvedValue();

  const follower = createJobFollower({
    current: () => ({ client, session }),
    onJobs: (jobs) => counts.push(jobs.length),
    onWake: () => {},
  });

  await follower.check();
  session = client.createChatSession("new", "cli");
  await follower.check();

  expect(stopJobs.mock.calls.map(([id]) => id)).toEqual(["old"]);
  expect(counts.at(-1)).toBe(0);
  expect(follower.pending).toBe(false);

  await follower.stop();
  expect(stopJobs).toHaveBeenCalledTimes(1);
  expect(getJobs).toHaveBeenCalledTimes(2);
});

test("a failed check asks again, so the server does not stop the job", async () => {
  const client = new NakamaClient();
  const session = client.createChatSession("chat", "cli");

  const getJobs = spyOn(client, "getSessionJobs")
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue({ jobs: [running], pending: true, wakeups: 0 });

  const stopJobs = spyOn(client, "stopSessionJobs").mockResolvedValue();

  const follower = createJobFollower({
    current: () => ({ client, session }),
    onWake: () => {},
  });

  await follower.check();
  await Bun.sleep(3200);
  expect(getJobs).toHaveBeenCalledTimes(2);
  expect(follower.pending).toBe(true);

  await follower.stop();
  expect(stopJobs).toHaveBeenCalledTimes(1);
}, 10_000);
