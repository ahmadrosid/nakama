import { expect, mock, spyOn, test } from "bun:test";
import { NakamaClient } from "@nakama/client";
import {
  type ChatMessage,
  formatImageDescriptionText,
  JOB_ENDED_PREFIX,
  type ProfileSummary,
  type SessionSummary,
} from "@nakama/core";
import { runChat } from "./chat";
import * as cliConfig from "./cli-config";
import { formatChatAge, resolveSuggestions, resumableChats } from "./commands";
import * as org from "./org";
import * as profile from "./profile";
import { TerminalInput } from "./terminal-input";
import { TerminalRenderer } from "./terminal-renderer";

function chatSummary(
  id: string,
  updatedAt: string,
  extra: Partial<SessionSummary> = {}
): SessionSummary {
  return {
    active: false,
    branchMessageIndex: null,
    channel: "cli",
    createdAt: updatedAt,
    id,
    messageCount: 2,
    parentSessionId: null,
    pinned: false,
    preview: null,
    profileId: "test",
    sortPosition: null,
    title: `Title ${id}`,
    updatedAt,
    ...extra,
  };
}

const OLD = chatSummary("old", "2026-01-01T00:00:00.000Z");

const NEW = chatSummary("new", "2026-01-03T00:00:00.000Z");

/** The sticky chat on a scripted server, with every transcript line recorded. */
async function openChat(
  options: {
    continueLast?: boolean;
    failFirstLoad?: boolean;
    lastChatModel?: string;
    model?: string;
    resolveWorkFolder?: () => Promise<string | undefined>;
    sessions?: SessionSummary[];
  } = {}
) {
  // SAFETY: These fields cover every profile value read by these tests.
  const selected = {
    id: "test",
    model: options.model ?? null,
    name: "Test",
  } as ProfileSummary;

  const client = new NakamaClient();
  const ready = Promise.withResolvers<(chunk: string) => void>();
  const exit = new AbortController();
  const shown: string[] = [];
  const sentTo: string[] = [];
  const opened: string[] = [];
  const create = client.createChatSession.bind(client);
  const reply = { release: Promise.resolve() };
  let composer = "";
  let menu: string[] = [];

  const list = spyOn(client, "listSessions").mockResolvedValue({
    sessions: options.sessions ?? [OLD, NEW],
  });

  const messages: ChatMessage[] = [
    { content: "How many retries?", role: "user" },
    { content: "", role: "assistant" },
    { content: "{}", name: "bash", role: "tool", toolCallId: "a" },
    { content: "For the model", role: "assistant", summary: true },
    { content: "Three.", role: "assistant" },
    { content: `${JOB_ENDED_PREFIX}bun test\nExit code: 0`, role: "user" },
    { content: "Tests passed.", role: "assistant" },
    { content: formatImageDescriptionText("A red button"), role: "user" },
  ];

  const load = spyOn(client, "getSessionMessages").mockResolvedValue({
    channel: "cli",
    codingWorkspaceRoot: "/srv/billing",
    messageMeta: [],
    messages,
    model: null,
    questionnaire: null,
    todos: [],
  });

  if (options.lastChatModel) {
    const history = await client.getSessionMessages("new");
    load.mockResolvedValueOnce({ ...history, model: options.lastChatModel });
    load.mockClear();
  }

  const openSession = (id: string) => {
    const session = create(id, "cli");
    opened.push(id);

    session.sendStream = async () => {
      sentTo.push(id);
      await reply.release;

      return "ok";
    };

    return session;
  };

  const profiles = spyOn(client, "listProfiles").mockResolvedValue({
    profiles: [selected],
  });

  const models = spyOn(client, "getModels").mockResolvedValue({
    currentProviderId: "mock",
    displayName: null,
    models: ["model-a", "model-b"].map((id) => ({
      id,
      name: id,
      provider: "openai",
      providerId: "mock",
    })),
    provider: "openai",
    providers: [],
  });

  if (options.failFirstLoad) {
    profiles.mockRejectedValueOnce(new Error("server unavailable"));
  }

  const createSession = spyOn(client, "createSession").mockImplementation(
    async () => openSession("current")
  );

  const spies = [
    createSession,
    list,
    load,
    models,
    profiles,
    spyOn(client, "createChatSession").mockImplementation(openSession),
    spyOn(client, "getSessionJobs").mockImplementation(async (id) => ({
      jobs: [],
      pending: false,
      wakeups: id === "current" ? 0 : 1,
    })),
    spyOn(profile, "resolveStartupProfile").mockResolvedValue({
      profile: selected,
      profileId: selected.id,
    }),
    spyOn(TerminalRenderer.prototype, "apply").mockReturnValue(true),
    spyOn(TerminalRenderer.prototype, "anchorFromCursor").mockResolvedValue(),
    spyOn(TerminalRenderer.prototype, "setComposerState").mockImplementation(
      (state) => {
        composer = state.value;
        menu = state.suggestions.map((entry) => entry.description);
      }
    ),
    spyOn(TerminalRenderer.prototype, "appendOutputLine").mockImplementation(
      (line) => {
        shown.push(`output: ${String(line)}`);
      }
    ),
    spyOn(TerminalRenderer.prototype, "appendResumedLine").mockImplementation(
      (line) => {
        shown.push(`resumed: ${line}`);
      }
    ),
    spyOn(TerminalRenderer.prototype, "appendUserMessage").mockImplementation(
      (line) => {
        shown.push(`user: ${line}`);
      }
    ),
    spyOn(TerminalRenderer.prototype, "appendStreamChunk").mockImplementation(
      (text) => {
        shown.push(`reply: ${text}`);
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

  const chat = runChat({
    channel: "cli",
    client,
    continueLast: options.continueLast,
    offline: true,
    resolveWorkFolder: options.resolveWorkFolder,
    signal: exit.signal,
  });

  const emit = await ready.promise;

  return {
    async [Symbol.asyncDispose]() {
      exit.abort();
      await chat;

      for (const spy of spies) {
        spy.mockRestore();
      }
    },
    client,
    composer: () => composer,
    createSession,
    opened,
    async enter(text: string, done: () => boolean) {
      if (text) {
        emit(text);
      }

      emit("\r");
      const deadline = Date.now() + 2000;

      while (!done() && Date.now() < deadline) {
        await Bun.sleep(0);
      }

      expect(done()).toBe(true);
    },
    list,
    load,
    menu: () => menu,
    models,
    profiles,
    reply,
    sentTo,
    shown,
  };
}

test("/resume shows the picked chat and the next message continues it", async () => {
  await using chat = await openChat();

  await chat.enter("/resume", () => chat.composer() === "/resume ");
  expect(chat.list.mock.calls[0]?.slice(0, 2)).toEqual(["test", "cli"]);
  expect(chat.menu()).toEqual(["Title new", "Title old"]);

  await chat.enter("", () => chat.shown.length >= 6);
  expect(chat.load.mock.calls.map(([id]) => id)).toEqual(["new"]);
  expect(chat.shown).toEqual([
    'resumed: Resumed "Title new". Folder: /srv/billing',
    "user: How many retries?",
    "reply: Three.",
    `output: ${JOB_ENDED_PREFIX}bun test`,
    "reply: Tests passed.",
    "user: [attachment]",
  ]);

  await chat.enter("Raise it", () => chat.sentTo.length === 1);
  await chat.enter("Thanks", () => chat.sentTo.length === 2);
  expect(chat.sentTo).toEqual(["new", "new"]);
  // The old wake-up reply is in the history, so it does not print again.
  expect(chat.shown.slice(6)).toEqual(["user: Raise it", "user: Thanks"]);
});

test("/resume brings back the model of the chat", async () => {
  await using chat = await openChat();
  const history = await chat.load("new");
  chat.load.mockResolvedValue({ ...history, model: "mock::model-b" });

  await chat.enter("/resume", () => chat.composer() === "/resume ");
  await chat.enter("", () => chat.shown.length >= 6);
  await chat.enter("/model", () => chat.composer() === "/model ");

  expect(chat.menu().map((entry) => entry.includes("(current)"))).toEqual([
    false,
    true,
  ]);
});

test("--continue opens the newest chat without creating one", async () => {
  await using chat = await openChat({ continueLast: true });

  expect(chat.opened).toEqual(["new"]);
  expect(chat.shown).toEqual([
    'resumed: Resumed "Title new". Folder: /srv/billing',
    "user: How many retries?",
    "reply: Three.",
    `output: ${JOB_ENDED_PREFIX}bun test`,
    "reply: Tests passed.",
    "user: [attachment]",
  ]);

  await chat.enter("Raise it", () => chat.sentTo.length === 1);
  await chat.enter("Thanks", () => chat.sentTo.length === 2);
  expect(chat.sentTo).toEqual(["new", "new"]);
  // The old wake-up reply is in the history, so it does not print again.
  expect(chat.shown.slice(6)).toEqual(["user: Raise it", "user: Thanks"]);
});

test("--continue keeps the folder of the chat, also after /model", async () => {
  const resolveWorkFolder = mock(async () => "/srv/other");
  await using chat = await openChat({ continueLast: true, resolveWorkFolder });

  await chat.enter("/model mock::model-b", () => chat.opened.length === 2);

  expect(resolveWorkFolder).not.toHaveBeenCalled();
  expect(chat.createSession.mock.calls[0]?.[1]?.codingWorkspaceRoot).toBe(
    "/srv/billing"
  );
});

test("a new chat works in the folder that the user allowed", async () => {
  await using chat = await openChat({
    continueLast: true,
    resolveWorkFolder: async () => "/srv/other",
    sessions: [],
  });

  expect(chat.createSession.mock.calls[0]?.[1]?.codingWorkspaceRoot).toBe(
    "/srv/other"
  );
});

test("--continue loads the chat after its running reply ends", async () => {
  const status = spyOn(NakamaClient.prototype, "getSessionStatus")
    .mockResolvedValueOnce({ active: true })
    .mockResolvedValue({ active: false });

  try {
    await using chat = await openChat({
      continueLast: true,
      sessions: [{ ...NEW, active: true }],
    });

    expect(status).toHaveBeenCalledTimes(2);
    expect(chat.load.mock.invocationCallOrder[0]).toBeGreaterThan(
      status.mock.invocationCallOrder[1] ?? Number.POSITIVE_INFINITY
    );
  } finally {
    status.mockRestore();
  }
});

test("--continue starts a new chat when there is no earlier one", async () => {
  await using chat = await openChat({ continueLast: true, sessions: [] });

  await chat.enter("hello", () => chat.sentTo.length === 1);
  expect(chat.sentTo).toEqual(["current"]);
});

test("--continue fails, without a new chat, when the chat cannot load", async () => {
  // SAFETY: These fields cover every profile value read before the load.
  const selected = { id: "test", model: null, name: "Test" } as ProfileSummary;
  const client = new NakamaClient();
  const createSession = spyOn(client, "createSession");

  const startup = spyOn(profile, "resolveStartupProfile").mockResolvedValue({
    profile: selected,
    profileId: selected.id,
  });

  spyOn(client, "listSessions").mockResolvedValue({ sessions: [NEW] });
  spyOn(client, "getSessionJobs").mockResolvedValue({
    jobs: [],
    pending: false,
    wakeups: 0,
  });
  spyOn(client, "getSessionMessages").mockRejectedValue(new Error("down"));

  try {
    await expect(
      runChat({ channel: "cli", client, continueLast: true })
    ).rejects.toThrow("down");
    expect(createSession).not.toHaveBeenCalled();
  } finally {
    startup.mockRestore();
  }
});

test("/resume waits while a reply streams", async () => {
  await using chat = await openChat();
  const release = Promise.withResolvers<void>();
  chat.reply.release = release.promise;

  await chat.enter("hello", () => chat.sentTo.length === 1);
  await chat.enter("/resume", () => chat.shown.length === 2);
  release.resolve();

  expect(chat.list).not.toHaveBeenCalled();
  expect(chat.shown.at(-1)).toStartWith("output: ");
});

test.each(["empty", "list fails", "load fails", "unknown id"])(
  "/resume keeps the current chat: %s",
  async (outcome) => {
    await using chat = await openChat();

    if (outcome === "empty") {
      chat.list.mockResolvedValue({ sessions: [] });
    } else if (outcome === "list fails") {
      chat.list.mockRejectedValue(new Error("server unavailable"));
    } else if (outcome === "load fails") {
      chat.load.mockRejectedValue(new Error("server unavailable"));
    }

    const answered = () => chat.shown.length === 1;
    const opened = () => chat.composer() === "/resume ";

    if (outcome === "empty" || outcome === "list fails") {
      await chat.enter("/resume", answered);
    } else if (outcome === "load fails") {
      await chat.enter("/resume", opened);
      await chat.enter("", answered);
    } else {
      await chat.enter("/resume", opened);
      await chat.enter("web-chat", answered);
      expect(chat.load).not.toHaveBeenCalled();
    }

    expect(chat.composer()).toBe("");
    expect(chat.shown[0]?.includes("server unavailable")).toBe(
      outcome.endsWith("fails")
    );

    await chat.enter("still here", () => chat.sentTo.length === 1);
    expect(chat.sentTo).toEqual(["current"]);
  }
);

test("resumable chats are newest first, without the open chat and sub-agents", () => {
  const chats = resumableChats(
    [
      chatSummary("pinned", "2026-01-01T00:00:00.000Z", { pinned: true }),
      chatSummary("current", "2026-01-05T00:00:00.000Z"),
      chatSummary("sub-agent", "2026-01-04T00:00:00.000Z", {
        parentSessionId: "new",
      }),
      chatSummary("branch", "2026-01-02T00:00:00.000Z", {
        branchMessageIndex: 1,
        parentSessionId: "new",
      }),
      NEW,
    ],
    "current"
  );

  expect(chats.map((chat) => chat.id)).toEqual(["new", "branch", "pinned"]);
});

test("the /resume menu opens before enter picks, and filters by title or id", () => {
  const chats = [NEW, OLD];

  const pick = (input: string) =>
    resolveSuggestions({ chats, input }).map((entry) => entry.insertValue);

  expect(
    resolveSuggestions({ chats, input: "/resume" })[0]?.submitOnEnter
  ).toBeUndefined();
  expect(
    resolveSuggestions({ chats, input: "/resume " })[0]?.submitOnEnter
  ).toBe(true);
  expect(pick("/resume TITLE OLD")).toEqual(["/resume old"]);
  expect(pick("/resume new")).toEqual(["/resume new"]);
  expect(pick("/resume nothing")).toEqual([]);
});

test("chat ages fit the menu's label column", () => {
  const now = Date.parse("2026-01-10T12:00:00.000Z");

  const age = (minutes: number) =>
    formatChatAge(new Date(now - minutes * 60_000).toISOString(), now);

  expect([0, 12, 120, 60 * 24, 60 * 48, 60 * 24 * 400].map(age)).toEqual([
    "just now",
    "12m ago",
    "2h ago",
    "yesterday",
    "2d ago",
    "400d ago",
  ]);
});

test.each(["/model", "/profile other"])(
  "%s shows why its list did not load, and keeps the last list",
  async (command) => {
    await using chat = await openChat();
    const failure = new Error("server unavailable");
    const failed = () => chat.shown.includes("output: server unavailable");

    if (command === "/model") {
      // The chat opens offline, so load the list once before the failure.
      await chat.enter("/model", () => chat.composer() === "/model ");
      await chat.enter("model-a", () => chat.shown.length === 1);
      chat.models.mockRejectedValue(failure);
      await chat.enter("/model", failed);
      // The kept list still resolves a model. No load works at this point.
      await chat.enter("/model model-b", () =>
        chat.shown.some((line) => line.includes("switched to model-b"))
      );
    } else {
      chat.profiles.mockRejectedValue(failure);
      await chat.enter("/profile other", failed);
      await chat.enter("/profile", () =>
        chat.shown.some((line) => line.includes("Test (current)"))
      );
    }
  }
);

test("a failed load at startup is shown, and /resume keeps the profile model", async () => {
  await using chat = await openChat({
    failFirstLoad: true,
    model: "mock::model-b",
  });

  expect(chat.shown).toHaveLength(1);
  expect(chat.shown[0]).toContain("server unavailable");

  await chat.enter("/resume", () => chat.composer() === "/resume ");
  await chat.enter("", () => chat.shown.length >= 7);
  await chat.enter("/model", () => chat.composer() === "/model ");

  expect(chat.menu().map((entry) => entry.includes("(current)"))).toEqual([
    false,
    true,
  ]);
});

test("after --continue and a failed load, /resume uses the profile's own model", async () => {
  await using chat = await openChat({
    continueLast: true,
    failFirstLoad: true,
    lastChatModel: "mock::model-a",
    model: "mock::model-b",
  });

  const before = chat.shown.length;
  const current = () => chat.menu().map((entry) => entry.includes("(current)"));

  await chat.enter("/resume", () => chat.composer() === "/resume ");
  await chat.enter("", () => chat.shown.length >= before + 6);
  await chat.enter("/model", () => chat.composer() === "/model ");
  expect(current()).toEqual([false, true]);
});

test("a failed /profile switch keeps the current profile and can be tried again", async () => {
  await using chat = await openChat();
  using save = spyOn(cliConfig, "saveCliProfileId").mockResolvedValue();
  const { profiles } = await chat.profiles();
  // SAFETY: These fields cover every profile value read by this test.
  const other = { id: "other", model: null, name: "Other" } as ProfileSummary;
  chat.profiles.mockResolvedValue({ profiles: [...profiles, other] });
  chat.createSession.mockRejectedValueOnce(new Error("server unavailable"));

  await chat.enter("/profile other", () =>
    chat.shown.includes("output: server unavailable")
  );
  expect(save).not.toHaveBeenCalled();

  await chat.enter("/profile other", () =>
    chat.shown.some((line) => line.includes("switched to Other"))
  );
  expect(save.mock.calls).toEqual([["other"]]);
  expect(chat.createSession.mock.calls.at(-1)?.[1]?.profileId).toBe("other");
});

test.each([true, false])(
  "/org loads models only with a provider: offline %p",
  async (offline) => {
    await using chat = await openChat();
    const { profiles } = await chat.profiles();
    const [selected] = profiles;

    if (!selected) {
      throw new Error("The scripted server has no profile.");
    }

    using _switch = spyOn(org, "switchChatOrg").mockResolvedValue({
      client: chat.client,
      offline,
      orgId: "org_next",
      profile: selected,
      session: chat.client.createChatSession("next", "cli"),
    });

    await chat.enter("/org next", () =>
      chat.shown.some((line) => line.includes("Organization switched"))
    );
    expect(chat.models).toHaveBeenCalledTimes(offline ? 0 : 1);
  }
);
