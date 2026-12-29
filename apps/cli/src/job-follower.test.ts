import { expect, spyOn, test } from "bun:test";
import { NakamaClient } from "@nakama/client";
import {
  type ChatMessage,
  JOB_ENDED_PREFIX,
  NakamaApiError,
  type ProfileSummary,
} from "@nakama/core";
import { createJobFollower, runChat } from "./chat";
import * as profile from "./profile";
import * as promptModule from "./prompt";
import { PromptCancelledError, type PromptLineResult } from "./prompt";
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

test("a resumed chat keeps its jobs, which another terminal may follow", async () => {
  const client = new NakamaClient();
  let session = client.createChatSession("resumed", "cli");

  spyOn(client, "getSessionJobs").mockResolvedValue({
    jobs: [running],
    pending: true,
    wakeups: 0,
  });

  const stopJobs = spyOn(client, "stopSessionJobs").mockResolvedValue();

  const follower = createJobFollower({
    current: () => ({ client, session }),
    onWake: () => {},
  });

  follower.resume(0);
  await follower.check();
  expect(follower.pending).toBe(true);

  session = client.createChatSession("new", "cli");
  await follower.check();
  expect(stopJobs).not.toHaveBeenCalled();

  await follower.stop();
  expect(stopJobs.mock.calls.map(([id]) => id)).toEqual(["new"]);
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

/** A chat without the sticky prompt or with it, whose wake-ups are scripted. */
async function openChat(sticky: boolean) {
  // SAFETY: These fields cover every profile value read by these tests.
  const selected = { id: "test", model: null, name: "Test" } as ProfileSummary;
  const client = new NakamaClient();
  const session = client.createChatSession("chat", "cli");
  const ready = Promise.withResolvers<(chunk: string) => void>();
  const exit = new AbortController();
  const prompts: PromiseWithResolvers<PromptLineResult>[] = [];
  const messages: ChatMessage[] = [];
  const state = { messages, shown: "", wakeups: 0 };

  const send = spyOn(session, "sendStream").mockResolvedValue("ok");

  const jobs = spyOn(client, "getSessionJobs").mockImplementation(async () => ({
    jobs: [running],
    pending: true,
    wakeups: state.wakeups,
  }));

  const spies = [
    send,
    jobs,
    spyOn(profile, "resolveStartupProfile").mockResolvedValue({
      profile: selected,
      profileId: selected.id,
    }),
    spyOn(client, "listProfiles").mockResolvedValue({ profiles: [selected] }),
    spyOn(client, "createSession").mockResolvedValue(session),
    spyOn(client, "stopSessionJobs").mockResolvedValue(),
    spyOn(client, "subscribeSessionStream").mockResolvedValue({
      reconnected: false,
    }),
    // SAFETY: the chat reads only the messages of this response.
    spyOn(client, "getSessionMessages").mockImplementation(
      async () =>
        ({ messages: state.messages }) as Awaited<
          ReturnType<typeof client.getSessionMessages>
        >
    ),
    spyOn(TerminalRenderer.prototype, "apply").mockReturnValue(sticky),
    spyOn(TerminalRenderer.prototype, "isEnabled").mockReturnValue(sticky),
    spyOn(TerminalRenderer.prototype, "anchorFromCursor").mockResolvedValue(),
    spyOn(TerminalRenderer.prototype, "appendStreamChunk").mockImplementation(
      (text) => {
        state.shown += text;
      }
    ),
    spyOn(TerminalInput.prototype, "start").mockImplementation(() => {}),
    spyOn(TerminalInput.prototype, "stop").mockImplementation(() => {}),
    spyOn(TerminalInput.prototype, "onInput").mockImplementation((listener) => {
      ready.resolve(listener);

      return () => {};
    }),
    spyOn(promptModule, "createLineReader").mockReturnValue({
      close: () => {},
      next: () => {
        const next = Promise.withResolvers<PromptLineResult>();
        prompts.push(next);

        return next.promise;
      },
    }),
    spyOn(process.stdout, "write").mockReturnValue(true),
  ];

  const chat = runChat({
    channel: "cli",
    client,
    offline: true,
    signal: exit.signal,
  });

  if (sticky) {
    await ready.promise;
  } else {
    await Bun.sleep(20);
  }

  return {
    close: async () => {
      exit.abort();
      prompts.at(-1)?.reject(new PromptCancelledError());
      await chat;

      for (const spy of spies) {
        spy.mockRestore();
      }
    },
    jobs,
    send,
    state,
    submit: async (text: string) => {
      if (sticky) {
        const emit = await ready.promise;
        emit(text);
        emit("\r");
      } else {
        prompts.at(-1)?.resolve({ text });
      }

      await Bun.sleep(30);
    },
  };
}

const conflict = () =>
  new NakamaApiError(
    "A response is already in progress for this session.",
    409
  );

test.each([true, false])(
  "a message that meets a wake-up reply goes out after it (sticky: %s)",
  async (sticky) => {
    const chat = await openChat(sticky);

    try {
      chat.send.mockImplementationOnce(async () => {
        chat.state.wakeups = 1;
        throw conflict();
      });
      await chat.submit("fix it");
      expect(chat.send).toHaveBeenCalledTimes(2);
    } finally {
      await chat.close();
    }
  }
);

test("a wake-up reply that failed does not show the reply before it", async () => {
  const chat = await openChat(true);

  try {
    chat.state.messages = [
      { content: "start", role: "user" },
      { content: "old reply", role: "assistant" },
      { content: `${JOB_ENDED_PREFIX}bun run dev`, role: "user" },
    ];
    chat.state.wakeups = 1;
    await chat.submit("start");
    expect(chat.state.shown).toBe("");

    chat.state.messages.push({ content: "it crashed", role: "assistant" });
    chat.state.wakeups = 2;
    await chat.submit("again");
    expect(chat.state.shown).toBe("it crashed");
  } finally {
    await chat.close();
  }
});

test("the plain chat asks for its jobs while a long reply runs", async () => {
  const chat = await openChat(false);
  const reply = Promise.withResolvers<string>();

  try {
    chat.send.mockImplementationOnce((_input, handlers) => {
      if (!(handlers instanceof Function)) {
        handlers.onToolEnd?.({ result: {}, tool: "bash", toolCallId: "a" });
      }

      return reply.promise;
    });
    await chat.submit("start the server");
    expect(chat.jobs).toHaveBeenCalledTimes(1);
  } finally {
    reply.resolve("done");
    await Bun.sleep(10);
    await chat.close();
  }
});
