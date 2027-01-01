import { expect, type Mock, spyOn, test } from "bun:test";
import { NakamaClient, type StreamHandlers } from "@nakama/client";
import {
  CHAT_RETRY_PROMPT_UNAVAILABLE_CODE,
  CHATGPT_SIGN_IN_EXPIRED_CODE,
  NakamaApiError,
} from "@nakama/core/api-error";
import {
  type AgentChannel,
  type ChatMessage,
  type CodePermissionMode,
  type CodingAgentId,
  type DocumentAttachment,
  type HealthResponse,
  NAKAMA_API_VERSION,
  type SessionPlanReview,
} from "@nakama/core/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router-dom";
import { useActiveChatProfileStore } from "@/context/active-chat-profile-store";
import { AppProvider } from "@/context/app-context";
import { AppContext } from "@/context/app-context-shared";
import { AuthProvider } from "@/context/auth-context";
import { AuthContext } from "@/context/auth-context-shared";
import {
  clearFailedChatTurn,
  lastChatModelStorageKey,
  readFailedChatTurn,
  storeFailedChatTurn,
} from "@/lib/chat-history";
import { client } from "@/lib/client";
import { queueCodeTask, takeCodeFiles, takeCodeTask } from "@/lib/code-mode";
import { queryKeys } from "@/lib/query-keys";
import { type ChatPageState, useChatPage } from "./use-chat-page";

test.each([false, true])(
  "queued messages keep the sending session (branch override: %s)",
  async (branchOverride) => {
    const queryClient = new QueryClient();
    const sessionsKey = ["sessions", "default"];
    const ownArtifactKey = ["artifacts", "default", "exists", "report.md"];
    const otherArtifactKey = ["artifacts", "other", "exists", "report.md"];
    queryClient.setQueryData(sessionsKey, []);
    queryClient.setQueryData(ownArtifactKey, true);
    queryClient.setQueryData(queryKeys.sessionJobs("chat"), { jobs: [] });
    queryClient.setQueryData(otherArtifactKey, true);
    const previousStorage = globalThis.localStorage;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: { getItem: () => null, removeItem() {}, setItem() {} },
    });
    let page!: ChatPageState;

    function Probe() {
      page = useChatPage();

      return null;
    }

    const sent: { message: string; sessionId: string }[] = [];
    let finishFirst!: () => void;

    const firstResponse = new Promise<void>((resolve) => {
      finishFirst = resolve;
    });

    let finishQueue!: () => void;

    const queueFinished = new Promise<void>((resolve) => {
      finishQueue = resolve;
    });

    const streamMocks: ReturnType<typeof spyOn>[] = [];

    function session(id: string) {
      const chat = client.createChatSession(id, "web");
      streamMocks.push(
        spyOn(chat, "sendStream").mockImplementation(async (input) => {
          const message = input instanceof Object ? input.message : input;
          sent.push({ message, sessionId: id });

          if (sent.length === 1) {
            await firstResponse;
          }

          return "reply";
        })
      );

      return chat;
    }

    const createSession = spyOn(client, "createSession").mockImplementation(
      async () => session(`created-${createSession.mock.calls.length}`)
    );

    const getMessages = spyOn(client, "getSessionMessages").mockImplementation(
      async () => {
        if (sent.length === 3) {
          finishQueue();
        }

        return {
          channel: "web",
          messageMeta: [],
          messages: [],
          model: null,
          questionnaire: null,
          todos: [],
        };
      }
    );

    try {
      renderToString(
        <MemoryRouter initialEntries={["/chat?new=1&profile=default"]}>
          <QueryClientProvider client={queryClient}>
            <AuthProvider>
              <AppProvider>
                <Probe />
              </AppProvider>
            </AuthProvider>
          </QueryClientProvider>
        </MemoryRouter>
      );

      const first = page.sendMessage("first", [], {
        sessionOverride: branchOverride ? session("branch") : undefined,
      });

      await page.sendMessage("second");
      await page.sendMessage("third");
      finishFirst();
      await first;
      await queueFinished;

      const sessionId = branchOverride ? "branch" : "created-1";
      expect(sent).toEqual(
        ["first", "second", "third"].map((message) => ({ message, sessionId }))
      );
      expect(createSession).toHaveBeenCalledTimes(branchOverride ? 0 : 1);
      expect(queryClient.getQueryState(sessionsKey)?.isInvalidated).toBe(true);
      // The reply may have started a background job.
      expect(
        queryClient.getQueryState(queryKeys.sessionJobs("chat"))?.isInvalidated
      ).toBe(true);
      expect(queryClient.getQueryState(ownArtifactKey)?.isInvalidated).toBe(
        true
      );
      expect(queryClient.getQueryState(otherArtifactKey)?.isInvalidated).toBe(
        true
      );
    } finally {
      createSession.mockRestore();
      getMessages.mockRestore();

      for (const stream of streamMocks) {
        stream.mockRestore();
      }

      queryClient.clear();
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: previousStorage,
      });
    }
  }
);

test("cognito sends the mode, stores no session id, and ends the old session", async () => {
  const queryClient = new QueryClient();
  const previousStorage = globalThis.localStorage;
  const stored: Record<string, string> = {};
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => stored[key] ?? null,
      removeItem(key: string) {
        delete stored[key];
      },
      setItem(key: string, value: string) {
        stored[key] = value;
      },
    },
  });
  let page!: ChatPageState;

  function Probe() {
    page = useChatPage();

    return null;
  }

  const streamMocks: ReturnType<typeof spyOn>[] = [];
  const purged: string[] = [];
  // Bound before the spy below, or building a session would re-enter it.
  const realCreateChatSession = client.createChatSession.bind(client);

  function session(id: string) {
    const chat = realCreateChatSession(id, "web");
    streamMocks.push(
      spyOn(chat, "sendStream").mockImplementation(async () => "reply")
    );
    streamMocks.push(
      spyOn(chat, "purge").mockImplementation(async () => {
        purged.push(id);
      })
    );

    return chat;
  }

  const chatSessions = spyOn(client, "createChatSession").mockImplementation(
    (id) => session(id)
  );

  const createSession = spyOn(client, "createSession").mockImplementation(
    async () => session(`created-${createSession.mock.calls.length}`)
  );

  const getMessages = spyOn(client, "getSessionMessages").mockImplementation(
    async () => ({
      channel: "web",
      messageMeta: [],
      messages: [],
      model: null,
      questionnaire: null,
      todos: [],
    })
  );

  try {
    renderToString(
      <MemoryRouter initialEntries={["/chat?new=1&profile=default"]}>
        <QueryClientProvider client={queryClient}>
          <AuthProvider>
            <AppProvider>
              <Probe />
            </AppProvider>
          </AuthProvider>
        </QueryClientProvider>
      </MemoryRouter>
    );

    expect(page.cognito).toBe(false);

    page.handleCognitoChange(true);
    await page.sendMessage("what do you know about me");

    expect(createSession.mock.calls[0]?.[1]).toMatchObject({ cognito: true });
    // The id must not survive a reload; storing it would resurrect a chat
    // that is supposed to be gone.
    expect(Object.keys(stored)).toEqual([]);

    const cognitoSessionId = "created-1";
    page.handleCognitoChange(false);
    await Promise.resolve();
    expect(purged).toEqual([cognitoSessionId]);

    await page.sendMessage("a normal question");
    expect(createSession.mock.calls[1]?.[1]).toMatchObject({
      cognito: undefined,
    });
    expect(Object.keys(stored).length).toBe(1);
  } finally {
    chatSessions.mockRestore();
    createSession.mockRestore();
    getMessages.mockRestore();

    for (const stream of streamMocks) {
      stream.mockRestore();
    }

    queryClient.clear();
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: previousStorage,
    });
  }
});

const navigationScenarios = [
  "switch",
  "current error",
  "stale success",
  "stale error",
  "stale status",
  "draft",
];

const RETRY_MESSAGES: ChatMessage[] = [
  { content: "first prompt", role: "user" },
  { content: "first answer", role: "assistant" },
  { content: "second prompt", role: "user" },
  { content: "second answer", role: "assistant" },
];

/**
 * Renders useChatPage at `initialEntry` with the client calls every chat test
 * needs. `messagesFor` answers getSessionMessages; `restore` undoes the rest.
 */
async function renderChatPage({
  activeTurn = false,
  health = null,
  initialEntry,
  messagesFor,
  textOnlyModel = false,
  waitFor,
}: {
  /** The server says a turn is still running in every chat. */
  activeTurn?: boolean;
  health?: HealthResponse | null;
  initialEntry: string;
  textOnlyModel?: boolean;
  /** Holds the history load until it settles. */
  waitFor?: Promise<void>;
  messagesFor: (id: string) => {
    channel: AgentChannel;
    codingAgent?: CodingAgentId;
    messages: ChatMessage[];
    permissionMode?: CodePermissionMode;
    planReview?: SessionPlanReview;
  };
}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  const previousStorage = Object.getOwnPropertyDescriptor(
    globalThis,
    "localStorage"
  );

  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: window.localStorage,
  });
  const previousProfile = useActiveChatProfileStore.getState();
  useActiveChatProfileStore.setState({ orgId: null, profileId: "default" });

  const spies = [
    spyOn(client, "getMe").mockRejectedValue(new Error("Unauthenticated")),
    spyOn(client, "listUserOrgs").mockResolvedValue({ orgs: [] }),
    spyOn(client, "listProfiles").mockResolvedValue({ profiles: [] }),
    spyOn(client, "getThinkingSettings").mockResolvedValue({
      effort: "medium",
      enabled: false,
    }),
    spyOn(client, "getSessionStatus").mockResolvedValue({
      active: activeTurn,
    }),
    spyOn(client, "getSessionMessages").mockImplementation(async (id) => {
      await waitFor;

      return {
        ...messagesFor(id),
        messageMeta: [],
        model: textOnlyModel ? "or1::text-model" : null,
        questionnaire: null,
        todos: [],
      };
    }),
  ];

  let page!: ChatPageState;
  let pathname = "";
  let navigate!: (to: string) => void;

  function Probe() {
    page = useChatPage();
    pathname = useLocation().pathname;
    navigate = useNavigate();

    return null;
  }

  const root = createRoot(document.createElement("div"));

  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={[initialEntry]}>
        <QueryClientProvider client={queryClient}>
          <AuthProvider>
            <AppContext.Provider
              value={{
                configureProvider: async () => {
                  throw new Error("Unexpected write");
                },
                createProvider: async () => {
                  throw new Error("Unexpected write");
                },
                error: null,
                health,
                loading: false,
                models: textOnlyModel
                  ? {
                      currentProviderId: "or1",
                      displayName: "OpenRouter",
                      models: [
                        {
                          id: "text-model",
                          name: "Text model",
                          provider: "openrouter",
                          providerId: "or1",
                          supportsVision: false,
                        },
                      ],
                      provider: "openrouter",
                      providers: [],
                    }
                  : null,
              }}
            >
              <Routes>
                <Route
                  element={<Probe />}
                  path="/chat/:profileId?/:sessionId?"
                />
              </Routes>
            </AppContext.Provider>
          </AuthProvider>
        </QueryClientProvider>
      </MemoryRouter>
    )
  );

  return {
    navigate: (to: string) => act(async () => navigate(to)),
    get page() {
      return page;
    },
    get pathname() {
      return pathname;
    },
    queryClient,
    restore: async () => {
      await act(async () => root.unmount());
      queryClient.clear();

      for (const spy of spies) {
        spy.mockRestore();
      }

      useActiveChatProfileStore.setState(previousProfile);
      window.localStorage.clear();

      if (previousStorage) {
        Object.defineProperty(globalThis, "localStorage", previousStorage);
      } else {
        Reflect.deleteProperty(globalThis, "localStorage");
      }
    },
  };
}

/**
 * Chat sessions whose sends are recorded, built on a real client so a test can
 * read the channel each session carries through `createAutomation`.
 */
function createRetrySessions() {
  const sent: string[] = [];
  const planModes: Array<boolean | undefined> = [];
  const automationBodies: Array<{ channel: AgentChannel; prompt: string }> = [];
  const spies: ReturnType<typeof spyOn>[] = [];

  const transport = new NakamaClient({
    baseUrl: "http://retry.test",
    fetch: async (url, options) => {
      if (String(url) !== "http://retry.test/v1/automations/draft") {
        throw new Error(`Unexpected request: ${url}`);
      }

      automationBodies.push(JSON.parse(String(options?.body)));

      return Response.json({ automation: null });
    },
  });

  const makeSession = (id: string, channel: AgentChannel) => {
    const chat = transport.createChatSession(id, channel);
    spies.push(
      spyOn(chat, "sendStream").mockImplementation(async (input) => {
        sent.push(id);
        planModes.push(input instanceof Object ? input.planMode : undefined);

        return "retried answer";
      })
    );

    return chat;
  };

  const createSession = spyOn(client, "createSession").mockImplementation(
    async (channel) => makeSession("fresh", channel)
  );

  spies.push(
    spyOn(client, "createChatSession").mockImplementation(makeSession),
    createSession
  );

  return {
    automationBodies,
    createSession,
    planModes,
    restore: () => {
      for (const spy of spies) {
        spy.mockRestore();
      }
    },
    sent,
  };
}

function replyAt(page: ChatPageState, historyIndex: number) {
  const reply = page.messages.find(
    (message) => message.historyIndex === historyIndex
  );

  if (!reply) {
    throw new Error("Missing reply fixture");
  }

  return reply;
}

const retryChannelCases = [
  ["first web reply", "web", 1, "web"],
  ["later web reply", "web", 3, "web"],
  ["first CLI reply", "cli", 1, "web"],
  ["later CLI reply", "cli", 3, "cli"],
] as const;

test.each(retryChannelCases)(
  "retry keeps the destination channel: %s",
  async (_name, sourceChannel, historyIndex, expectedChannel) => {
    const destinationId = historyIndex === 1 ? "fresh" : "branched";
    const sessions = createRetrySessions();

    // Like the server's inheritFrom, a branch keeps its source's channel.
    const branchSession = spyOn(client, "branchSession").mockResolvedValue({
      channel: sourceChannel,
      sessionId: "branched",
    });

    const chat = await renderChatPage({
      initialEntry: "/chat/default/source",
      messagesFor: (id) => ({
        channel: id === "fresh" ? "web" : sourceChannel,
        messages: RETRY_MESSAGES,
      }),
    });

    try {
      expect(chat.page.sessionChannel).toBe(sourceChannel);

      await act(async () =>
        chat.page.handleTryAgainMessage(replyAt(chat.page, historyIndex))
      );

      expect(chat.page.error).toBeNull();
      expect(chat.page.session?.id).toBe(destinationId);
      expect(chat.pathname).toBe(`/chat/default/${destinationId}`);
      expect(sessions.sent).toEqual([destinationId]);
      expect(sessions.createSession).toHaveBeenCalledTimes(
        historyIndex === 1 ? 1 : 0
      );
      expect(branchSession).toHaveBeenCalledTimes(historyIndex === 3 ? 1 : 0);
      expect(chat.page.sessionChannel).toBe(expectedChannel);
      expect(chat.page.readOnlySession).toBe(false);
      // The real serializer exposes the session's captured channel.
      await chat.page.session?.createAutomation("retry follow-up");
      expect(sessions.automationBodies).toEqual([
        { channel: expectedChannel, prompt: "retry follow-up" },
      ]);
    } finally {
      await chat.restore();
      sessions.restore();
      branchSession.mockRestore();
    }
  }
);

test.each([1, 3])(
  "retry in a read-only chat does nothing (reply %i)",
  async (historyIndex) => {
    const sessions = createRetrySessions();

    const branchSession = spyOn(client, "branchSession").mockResolvedValue({
      channel: "telegram",
      sessionId: "branched",
    });

    const chat = await renderChatPage({
      initialEntry: "/chat/default/source",
      messagesFor: () => ({ channel: "telegram", messages: RETRY_MESSAGES }),
    });

    try {
      await act(async () =>
        chat.page.handleTryAgainMessage(replyAt(chat.page, historyIndex))
      );

      expect(chat.page.error).toBeNull();
      expect(chat.page.session?.id).toBe("source");
      expect(chat.page.sessionChannel).toBe("telegram");
      expect(chat.page.readOnlySession).toBe(true);
      expect(sessions.sent).toEqual([]);
      expect(sessions.createSession).not.toHaveBeenCalled();
      expect(branchSession).not.toHaveBeenCalled();
    } finally {
      await chat.restore();
      sessions.restore();
      branchSession.mockRestore();
    }
  }
);

test("a Plan retry uses the mode stored on its branched session", async () => {
  const sessions = createRetrySessions();

  const branchSession = spyOn(client, "branchSession").mockResolvedValue({
    channel: "code",
    sessionId: "branched",
  });

  const enterMode = spyOn(client, "enterSessionPlanMode").mockResolvedValue({
    approvedPromptId: null,
    mode: "plan",
    ready: false,
    revision: 0,
  });

  const chat = await renderChatPage({
    initialEntry: "/chat/default/source",
    messagesFor: () => ({ channel: "code", messages: RETRY_MESSAGES }),
  });

  try {
    await act(async () => chat.page.setPlanMode(true));
    expect(chat.page.planMode).toBe(true);
    expect(enterMode).toHaveBeenCalledWith("source");
    await act(async () =>
      chat.page.handleTryAgainMessage(replyAt(chat.page, 3))
    );

    expect(sessions.sent).toEqual(["branched"]);
    expect(sessions.planModes).toEqual([undefined]);
  } finally {
    await chat.restore();
    sessions.restore();
    branchSession.mockRestore();
    enterMode.mockRestore();
  }
});

// The server's answer wins over what the page last loaded.
test("a retry branch takes its channel from the server", async () => {
  const sessions = createRetrySessions();

  const branchSession = spyOn(client, "branchSession").mockResolvedValue({
    channel: "task",
    sessionId: "branched",
  });

  const chat = await renderChatPage({
    initialEntry: "/chat/default/source",
    messagesFor: (id) => ({
      channel: id === "source" ? "cli" : "task",
      messages: RETRY_MESSAGES,
    }),
  });

  try {
    await act(async () =>
      chat.page.handleTryAgainMessage(replyAt(chat.page, 3))
    );

    expect(chat.page.sessionChannel).toBe("task");
    await chat.page.session?.createAutomation("retry follow-up");
    expect(sessions.automationBodies).toEqual([
      { channel: "task", prompt: "retry follow-up" },
    ]);
  } finally {
    await chat.restore();
    sessions.restore();
    branchSession.mockRestore();
  }
});

const staleRetryCases = [
  ["a branch", 3, "resolve"],
  ["a new chat", 1, "resolve"],
  ["a failed branch", 3, "reject"],
] as const;

test.each(staleRetryCases)(
  "a retry that returns after the user opened another chat leaves it alone: %s",
  async (_name, historyIndex, outcome) => {
    const sessions = createRetrySessions();
    const answered = Promise.withResolvers<void>();

    const branchSession = spyOn(client, "branchSession").mockImplementation(
      async () => {
        await answered.promise;

        if (outcome === "reject") {
          throw new Error("branch failed");
        }

        return { channel: "cli", sessionId: "branched" };
      }
    );

    const createSessionAnswer = sessions.createSession.getMockImplementation();

    sessions.createSession.mockImplementation(
      async (...args: Parameters<typeof client.createSession>) => {
        await answered.promise;

        return createSessionAnswer!(...args);
      }
    );

    const chat = await renderChatPage({
      initialEntry: "/chat/default/source",
      messagesFor: (id) => ({
        channel: id === "other" ? "telegram" : "cli",
        messages: RETRY_MESSAGES,
      }),
    });

    try {
      let retry!: Promise<void>;

      await act(async () => {
        retry = chat.page.handleTryAgainMessage(
          replyAt(chat.page, historyIndex)
        );
      });
      await chat.navigate("/chat/default/other");
      expect(chat.page.session?.id).toBe("other");

      await act(async () => {
        answered.resolve();
        await retry;
      });

      expect(chat.page.session?.id).toBe("other");
      expect(chat.page.sessionChannel).toBe("telegram");
      expect(chat.page.readOnlySession).toBe(true);
      expect(chat.page.error).toBeNull();
      expect(chat.pathname).toBe("/chat/default/other");
      expect(sessions.sent).toEqual([]);
    } finally {
      await chat.restore();
      sessions.restore();
      branchSession.mockRestore();
    }
  }
);

// A retry branch of a CLI chat stays CLI, and its failed turn is only stored
// in this browser, so loading the chat has to read it back.
test("a failed turn stored for a CLI chat is shown when the chat loads", async () => {
  window.localStorage.setItem(
    "nakama:failed-chat-turn:source",
    JSON.stringify({ error: "provider down", text: "third prompt" })
  );

  const chat = await renderChatPage({
    initialEntry: "/chat/default/source",
    messagesFor: () => ({ channel: "cli", messages: RETRY_MESSAGES }),
  });

  try {
    expect(chat.page.messages.some((message) => message.failed)).toBe(true);
  } finally {
    await chat.restore();
  }
});

test.each(navigationScenarios)(
  "session navigation keeps the requested chat: %s",
  async (scenario) => {
    const { act } = await import("react");
    const { createRoot } = await import("react-dom/client");

    const { Route, Routes, useLocation, useNavigate } =
      await import("react-router-dom");

    const { AppContext } = await import("@/context/app-context-shared");

    const { useActiveChatProfileStore } =
      await import("@/context/active-chat-profile-store");

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    const previousStorage = Object.getOwnPropertyDescriptor(
      globalThis,
      "localStorage"
    );

    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: window.localStorage,
    });
    const previousProfile = useActiveChatProfileStore.getState();
    useActiveChatProfileStore.setState({ orgId: null, profileId: "default" });

    const response = (id: string) => ({
      channel: "web" as const,
      messageMeta: [],
      messages: [{ content: id, role: "user" as const }],
      model: null,
      questionnaire: null,
      todos: [],
    });

    const pending = Promise.withResolvers<ReturnType<typeof response>>();
    const latest = Promise.withResolvers<ReturnType<typeof response>>();

    const mocks = [
      spyOn(client, "getMe").mockRejectedValue(new Error("Unauthenticated")),
      spyOn(client, "listUserOrgs").mockResolvedValue({ orgs: [] }),
      spyOn(client, "listProfiles").mockResolvedValue({ profiles: [] }),
      spyOn(client, "getThinkingSettings").mockResolvedValue({
        effort: "medium",
        enabled: false,
      }),
      spyOn(client, "getSessionStatus").mockImplementation(async (id) => {
        if (id === "b" && scenario === "stale status") {
          await pending.promise;

          return { active: true };
        }

        return { active: false };
      }),
    ];

    const getMessages = spyOn(client, "getSessionMessages").mockImplementation(
      async (id) => {
        if (
          id === "b" &&
          scenario !== "switch" &&
          scenario !== "stale status"
        ) {
          return pending.promise;
        }

        if (id === "c") {
          return latest.promise;
        }

        return response(id);
      }
    );

    let page!: ChatPageState;
    let navigate!: ReturnType<typeof useNavigate>;
    let pathname = "";

    function Probe() {
      page = useChatPage();
      navigate = useNavigate();
      pathname = useLocation().pathname;

      return null;
    }

    const container = document.createElement("div");
    const root = createRoot(container);

    try {
      await act(async () =>
        root.render(
          <MemoryRouter initialEntries={["/chat/default/a"]}>
            <QueryClientProvider client={queryClient}>
              <AuthProvider>
                <AppContext.Provider
                  value={{
                    configureProvider: async () => {
                      throw new Error("Unexpected write");
                    },
                    createProvider: async () => {
                      throw new Error("Unexpected write");
                    },
                    error: null,
                    health: null,
                    loading: false,
                    models: null,
                  }}
                >
                  <Routes>
                    <Route
                      element={<Probe />}
                      path="/chat/:profileId?/:sessionId?"
                    />
                  </Routes>
                </AppContext.Provider>
              </AuthProvider>
            </QueryClientProvider>
          </MemoryRouter>
        )
      );
      expect(page.session?.id).toBe("a");
      getMessages.mockClear();
      await act(async () => navigate("/chat/default/b"));
      expect(pathname).toBe("/chat/default/b");

      if (scenario === "switch") {
        expect(page.session?.id).toBe("b");
        expect(getMessages.mock.calls.map(([id]) => id)).toEqual(["b"]);
      } else if (scenario === "current error") {
        expect(page.busy).toBe(true);
        await act(async () => pending.reject(new Error("Load failed")));
        expect(page.busy).toBe(false);
        expect(page.error).not.toBeNull();
        expect(pathname).toBe("/chat/default/b");
      } else if (scenario === "draft") {
        await act(async () => navigate("/chat?new=1&profile=default"));
        await act(async () => pending.resolve(response("b")));
        expect(pathname).toBe("/chat");
        expect(page.session).toBeNull();
        expect(page.messages).toEqual([]);
        expect(page.busy).toBe(false);
      } else {
        await act(async () => navigate("/chat/default/c"));
        await act(async () => {
          if (scenario === "stale error") {
            pending.reject(new Error("Old load failed"));
          } else {
            pending.resolve(response("b"));
          }
        });
        expect(pathname).toBe("/chat/default/c");
        expect(page.busy).toBe(true);
        expect(page.error).toBeNull();
        await act(async () => latest.resolve(response("c")));
        expect(page.session?.id).toBe("c");
        expect(page.error).toBeNull();
        expect(page.busy).toBe(false);
        expect(getMessages.mock.calls.map(([id]) => id)).toEqual(["b", "c"]);
      }
    } finally {
      await act(async () => root.unmount());
      queryClient.clear();
      getMessages.mockRestore();

      for (const mock of mocks) {
        mock.mockRestore();
      }

      useActiveChatProfileStore.setState(previousProfile);

      if (previousStorage) {
        Object.defineProperty(globalThis, "localStorage", previousStorage);
      } else {
        Reflect.deleteProperty(globalThis, "localStorage");
      }
    }
  }
);

/** getMe and listUserOrgs for user u1, a member of org1. */
function mockOrg1User({ isPlatformAdmin = false } = {}) {
  return [
    // SAFETY: The mock covers only the fields this page test reads.
    spyOn(client, "getMe").mockResolvedValue({
      activeOrgId: "org1",
      id: "u1",
      isPlatformAdmin,
      orgId: "org1",
    } as never),
    // SAFETY: This test supplies only the organization row used by the page.
    spyOn(client, "listUserOrgs").mockResolvedValue({
      orgs: [{ id: "org1", name: "Org" }],
    } as never),
  ];
}

const settleChat = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

test("switching chats does not refetch the profile list", async () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  const previousStorage = globalThis.localStorage;
  const stored: Record<string, string> = {};
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => stored[key] ?? null,
      removeItem(key: string) {
        delete stored[key];
      },
      setItem(key: string, value: string) {
        stored[key] = value;
      },
    },
  });

  const spies = [
    ...mockOrg1User(),
    // SAFETY: These fixture fields are the complete session view under test.
    spyOn(client, "getSessionMessages").mockResolvedValue({
      channel: "web",
      messageMeta: [],
      messages: [],
      model: null,
      questionnaire: null,
      todos: [],
    } as never),
    // SAFETY: The page reads only `active` from this session status fixture.
    spyOn(client, "getSessionStatus").mockResolvedValue({
      active: false,
    } as never),
    // SAFETY: The test does not use thinking settings.
    spyOn(client, "getThinkingSettings").mockResolvedValue({} as never),
    // SAFETY: The test reads only profile id and skills from this fixture.
    spyOn(client, "getProfile").mockResolvedValue({
      profile: { id: "p1", skills: [] },
    } as never),
  ];

  // SAFETY: This fixture supplies the profile row used by the page test.
  const listProfiles = spyOn(client, "listProfiles").mockResolvedValue({
    profiles: [{ id: "p1", name: "P1" }],
  } as never);

  let navigate!: ReturnType<typeof useNavigate>;
  let page!: ChatPageState;

  function Probe() {
    navigate = useNavigate();
    page = useChatPage();

    return null;
  }

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  try {
    await act(async () =>
      root.render(
        <MemoryRouter initialEntries={["/chat/p1/s1"]}>
          <QueryClientProvider client={queryClient}>
            <AuthProvider>
              <AppProvider>
                <Probe />
              </AppProvider>
            </AuthProvider>
          </QueryClientProvider>
        </MemoryRouter>
      )
    );
    await settleChat();
    expect(page.profiles.map((profile) => profile.id)).toEqual(["p1"]);
    const afterMount = listProfiles.mock.calls.length;
    expect(afterMount).toBe(1);

    for (const path of ["/chat/p1/s2", "/chat/p1/s1", "/chat/p1/s2"]) {
      await act(async () => navigate(path));
      await settleChat();
    }

    expect(listProfiles).toHaveBeenCalledTimes(afterMount);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    listProfiles.mockRestore();

    for (const spy of spies) {
      spy.mockRestore();
    }

    queryClient.clear();
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: previousStorage,
    });
  }
});

test("switching orgs clears the old chat while new profiles load", async () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  const previousStorage = Object.getOwnPropertyDescriptor(
    globalThis,
    "localStorage"
  );

  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: window.localStorage,
  });
  const previousProfile = useActiveChatProfileStore.getState();
  useActiveChatProfileStore.setState({ orgId: "orgA", profileId: "profileA" });
  queryClient.setQueryData(queryKeys.profiles.all, [
    { id: "profileA", name: "A" },
  ]);

  const nextProfiles = Promise.withResolvers<{
    profiles: { id: string; name: string }[];
  }>();

  // SAFETY: These fixture fields cover the session view used by this test.
  const getMessages = spyOn(client, "getSessionMessages").mockResolvedValue({
    channel: "web",
    messageMeta: [],
    messages: [{ content: "Org A message", role: "user" }],
    model: null,
    questionnaire: null,
    todos: [],
  } as never);

  const spies = [
    // SAFETY: The page reads only `active` from this session status fixture.
    spyOn(client, "getSessionStatus").mockResolvedValue({
      active: false,
    } as never),
    // SAFETY: The test does not use thinking settings.
    spyOn(client, "getThinkingSettings").mockResolvedValue({} as never),
    // SAFETY: The test reads only profile id and skills from this fixture.
    spyOn(client, "getProfile").mockResolvedValue({
      profile: { id: "profileA", skills: [] },
    } as never),
  ];

  // SAFETY: The deferred result supplies the profile rows asserted by this test.
  const listProfiles = spyOn(client, "listProfiles").mockImplementation(
    () => nextProfiles.promise as never
  );

  let page!: ChatPageState;
  let pathname = "";

  function Probe() {
    page = useChatPage();
    pathname = useLocation().pathname;

    return null;
  }

  const container = document.createElement("div");
  const root = createRoot(container);

  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

  const renderForOrg = (orgId: string) => (
    <MemoryRouter initialEntries={["/chat/profileA/sessionA"]}>
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider
          value={
            /* SAFETY: The test supplies every auth value read by this page. */
            {
              activeOrg: { id: orgId, name: orgId },
              isAuthenticated: true,
              isLoading: false,
              user: { activeOrgId: orgId, id: "user", orgId },
            } as never
          }
        >
          <AppProvider>
            <Routes>
              <Route element={<Probe />} path="/chat/:profileId?/:sessionId?" />
            </Routes>
          </AppProvider>
        </AuthContext.Provider>
      </QueryClientProvider>
    </MemoryRouter>
  );

  try {
    client.setOrgId("orgA");
    await act(async () => root.render(renderForOrg("orgA")));
    await settle();
    expect(page.session?.id).toBe("sessionA");
    expect(page.messages).toHaveLength(1);
    expect(getMessages).toHaveBeenCalledTimes(1);

    client.setOrgId("orgB");
    // The auth context clears the cache when the org changes.
    queryClient.clear();
    await act(async () => root.render(renderForOrg("orgB")));
    expect(listProfiles).toHaveBeenCalledTimes(1);
    expect(pathname).toBe("/chat");
    expect(page.session).toBeNull();
    expect(page.messages).toEqual([]);
    expect(page.profileId).toBe("");
    expect(getMessages).toHaveBeenCalledTimes(1);

    await act(async () =>
      nextProfiles.resolve({ profiles: [{ id: "profileB", name: "B" }] })
    );
    await settle();
    expect(page.profileId).toBe("profileB");
    expect(getMessages).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    client.setOrgId(null);
    getMessages.mockRestore();
    listProfiles.mockRestore();

    for (const spy of spies) {
      spy.mockRestore();
    }

    queryClient.clear();
    useActiveChatProfileStore.setState(previousProfile);

    if (previousStorage) {
      Object.defineProperty(globalThis, "localStorage", previousStorage);
    } else {
      Reflect.deleteProperty(globalThis, "localStorage");
    }
  }
});

/**
 * An admin of org-b whose localStorage is `stored`, with the client calls a
 * new chat needs. listProfiles and createSession are left to each test.
 */
function mockOrgBChat(stored: Map<string, string>) {
  useActiveChatProfileStore.setState({ orgId: null, profileId: null });
  const previousStorage = globalThis.localStorage;

  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => stored.get(key) ?? null,
      removeItem: (key: string) => {
        stored.delete(key);
      },
      setItem: (key: string, value: string) => {
        stored.set(key, value);
      },
    },
  });

  // SAFETY: The page test reads only profile id, name, and skills.
  const getProfile = spyOn(client, "getProfile").mockResolvedValue({
    profile: { id: "default", name: "Default", skills: [] },
  } as never);

  const chatSession = client.createChatSession("new-session", "web");

  const spies: ReturnType<typeof spyOn>[] = [
    // SAFETY: The page test reads only these user fields from the response.
    spyOn(client, "getMe").mockResolvedValue({
      activeOrgId: "org-b",
      id: "u1",
      isPlatformAdmin: false,
      orgId: "org-b",
    } as never),
    // SAFETY: This test reads only the active organization from the response.
    spyOn(client, "listUserOrgs").mockResolvedValue({
      orgs: [{ id: "org-b", name: "Org B", role: "admin" }],
    } as never),
    getProfile,
    // SAFETY: The fixture provides the settings used by the page test.
    spyOn(client, "getThinkingSettings").mockResolvedValue({
      effort: "medium",
      enabled: false,
    } as never),
    // SAFETY: These fixture fields cover the session view used by this test.
    spyOn(client, "getSessionMessages").mockResolvedValue({
      channel: "web",
      messageMeta: [],
      messages: [],
      model: null,
      questionnaire: null,
      todos: [],
    } as never),
    // SAFETY: This test reads only `active` from the session status fixture.
    spyOn(client, "getSessionStatus").mockResolvedValue({
      active: false,
    } as never),
    spyOn(chatSession, "sendStream").mockResolvedValue("reply"),
  ];

  return {
    chatSession,
    getProfile,
    restore: () => {
      for (const spy of spies) {
        spy.mockRestore();
      }

      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: previousStorage,
      });
    },
  };
}

test("waits for the active org profile query before selecting a profile", async () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  const stored = new Map<string, string>([
    ["nakama:active-chat-profile", "org-a-profile"],
  ]);

  const org = mockOrgBChat(stored);

  const profiles = Promise.withResolvers<{
    profiles: Array<{ id: string; name: string }>;
  }>();

  // SAFETY: The deferred result supplies the profile rows asserted by this test.
  const listProfiles = spyOn(client, "listProfiles").mockImplementation(
    () => profiles.promise as ReturnType<typeof client.listProfiles>
  );

  const createSession = spyOn(client, "createSession").mockResolvedValue(
    org.chatSession
  );

  let page!: ChatPageState;

  function Probe() {
    page = useChatPage();

    return null;
  }

  const container = document.createElement("div");
  const root = createRoot(container);

  try {
    await act(async () =>
      root.render(
        <MemoryRouter initialEntries={["/chat"]}>
          <QueryClientProvider client={queryClient}>
            <AuthProvider>
              <AppProvider>
                <Probe />
              </AppProvider>
            </AuthProvider>
          </QueryClientProvider>
        </MemoryRouter>
      )
    );
    await act(async () => {
      profiles.resolve({ profiles: [{ id: "default", name: "Default" }] });
      await Bun.sleep(20);
    });

    expect(org.getProfile.mock.calls[0]?.[0]).toBe("default");
    expect(stored.get("nakama:active-chat-profile:org-b")).toBe("default");
    expect(stored.get("nakama:active-chat-profile")).toBeUndefined();

    await act(async () => {
      await page.sendMessage("hello");
    });
    expect(createSession.mock.calls[0]?.[1]?.profileId).toBe("default");
  } finally {
    await act(async () => root.unmount());
    queryClient.clear();
    listProfiles.mockRestore();
    createSession.mockRestore();
    org.restore();
  }
});

/**
 * Renders useChatPage at /chat/p1/s1 with thinking enabled at medium for the
 * agent. `session` overrides the saved session fields; `extraSpies` are
 * restored with the rest.
 */
async function renderThinkingChat({
  extraSpies = [],
  isPlatformAdmin = false,
  profile = { id: "p1", name: "P1" },
  session,
}: {
  extraSpies?: ReturnType<typeof spyOn>[];
  isPlatformAdmin?: boolean;
  profile?: { id: string; name: string; thinkingEffort?: string };
  session: Partial<Awaited<ReturnType<typeof client.getSessionMessages>>>;
}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  const previousStorage = globalThis.localStorage;
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: () => null, removeItem() {}, setItem() {} },
  });

  const updateSession = spyOn(client, "updateSession").mockResolvedValue();
  const setThinking = spyOn(client, "setThinkingSettings");

  const spies = [
    ...mockOrg1User({ isPlatformAdmin }),
    spyOn(client, "getSessionMessages").mockResolvedValue({
      channel: "web",
      messageMeta: [],
      messages: [],
      model: null,
      questionnaire: null,
      todos: [],
      ...session,
    }),
    // SAFETY: The page reads only `active` from this session status fixture.
    spyOn(client, "getSessionStatus").mockResolvedValue({
      active: false,
    } as never),
    ...extraSpies,
    spyOn(client, "getThinkingSettings").mockResolvedValue({
      effort: "medium",
      enabled: true,
    }),
    // SAFETY: The test reads only profile id and skills from this fixture.
    spyOn(client, "getProfile").mockResolvedValue({
      profile: { id: "p1", skills: [] },
    } as never),
    // SAFETY: This fixture supplies the profile row used by the page test.
    spyOn(client, "listProfiles").mockResolvedValue({
      profiles: [profile],
    } as never),
  ];

  let page!: ChatPageState;

  function Probe() {
    page = useChatPage();

    return null;
  }

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={["/chat/p1/s1"]}>
        <QueryClientProvider client={queryClient}>
          <AuthProvider>
            <AppProvider>
              <Routes>
                <Route
                  element={<Probe />}
                  path="/chat/:profileId?/:sessionId?"
                />
              </Routes>
            </AppProvider>
          </AuthProvider>
        </QueryClientProvider>
      </MemoryRouter>
    )
  );
  await settleChat();

  return {
    get page() {
      return page;
    },
    restore: async () => {
      await act(async () => root.unmount());
      container.remove();
      updateSession.mockRestore();
      setThinking.mockRestore();

      for (const spy of spies) {
        spy.mockRestore();
      }

      queryClient.clear();
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: previousStorage,
      });
    },
    setThinking,
    updateSession,
  };
}

test("a member changes thinking effort for this chat only", async () => {
  const chat = await renderThinkingChat({ session: { thinkingEffort: "low" } });

  try {
    expect(chat.page.thinkingEffort).toBe("low");
    expect(chat.page.thinkingEffortDisabled).toBe(false);

    await act(async () => chat.page.handleThinkingEffortChange("high"));
    await settleChat();

    expect(chat.updateSession).toHaveBeenCalledWith("s1", {
      thinkingEffort: "high",
    });
    expect(chat.setThinking).not.toHaveBeenCalled();
    expect(chat.page.thinkingEffort).toBe("high");
  } finally {
    await chat.restore();
  }
});

test("a chat follows the agent effort, and an admin change stays in the chat", async () => {
  const chat = await renderThinkingChat({
    isPlatformAdmin: true,
    profile: { id: "p1", name: "P1", thinkingEffort: "high" },
    session: { thinkingEffort: null },
  });

  try {
    expect(chat.page.thinkingEffort).toBe("high");

    await act(async () => chat.page.handleThinkingEffortChange("low"));
    await settleChat();

    expect(chat.updateSession).toHaveBeenCalledWith("s1", {
      thinkingEffort: "low",
    });
    expect(chat.setThinking).not.toHaveBeenCalled();
    expect(chat.page.thinkingEffort).toBe("low");
  } finally {
    await chat.restore();
  }
});

test("lowering a saved max that a model shows as high saves high", async () => {
  const chat = await renderThinkingChat({
    extraSpies: [
      // SAFETY: The models query waits only for providerConfigured.
      spyOn(client, "health").mockResolvedValue({
        ok: true,
        providerConfigured: true,
      } as never),
      // SAFETY: The page reads only the model list and provider id here.
      spyOn(client, "getModels").mockResolvedValue({
        currentProviderId: "or1",
        models: [
          {
            id: "google/gemini-3.6-flash",
            name: "Gemini 3.6 Flash",
            provider: "openrouter",
            providerId: "or1",
            supportsThinking: true,
          },
        ],
      } as never),
    ],
    session: { model: "or1::google/gemini-3.6-flash", thinkingEffort: "max" },
  });

  try {
    // Gemini takes no level above high, so the saved max shows as high.
    expect(chat.page.thinkingEffort).toBe("high");

    await act(async () => chat.page.handleThinkingEffortChange("high"));
    await settleChat();

    expect(chat.updateSession).toHaveBeenCalledWith("s1", {
      thinkingEffort: "high",
    });
    expect(chat.setThinking).not.toHaveBeenCalled();
  } finally {
    await chat.restore();
  }
});

test.each([false, true])(
  "a new chat with a draft sends it at once only when asked (send: %s)",
  async (send) => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    const previousStorage = Object.getOwnPropertyDescriptor(
      globalThis,
      "localStorage"
    );

    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: window.localStorage,
    });
    const previousProfile = useActiveChatProfileStore.getState();
    useActiveChatProfileStore.setState({
      orgId: "orgA",
      profileId: "profileA",
    });
    queryClient.setQueryData(queryKeys.profiles.all, [
      { id: "profileA", name: "A" },
    ]);

    const sent: string[] = [];
    const streamMocks: ReturnType<typeof spyOn>[] = [];

    const createSession = spyOn(client, "createSession").mockImplementation(
      async () => {
        const chat = client.createChatSession("created", "web");
        streamMocks.push(
          spyOn(chat, "sendStream").mockImplementation(async (input) => {
            sent.push(input instanceof Object ? input.message : input);

            return "reply";
          })
        );

        return chat;
      }
    );

    const spies = [
      // SAFETY: These fixture fields cover the session view used by this test.
      spyOn(client, "getSessionMessages").mockResolvedValue({
        channel: "web",
        messageMeta: [],
        messages: [],
        model: null,
        questionnaire: null,
        todos: [],
      } as never),
      // SAFETY: The page reads only `active` from this session status fixture.
      spyOn(client, "getSessionStatus").mockResolvedValue({
        active: false,
      } as never),
      // SAFETY: The test does not use thinking settings.
      spyOn(client, "getThinkingSettings").mockResolvedValue({} as never),
      // SAFETY: The test reads only profile id and skills from this fixture.
      spyOn(client, "getProfile").mockResolvedValue({
        profile: { id: "profileA", skills: [] },
      } as never),
      // SAFETY: The page reads only profile id and name from this fixture.
      spyOn(client, "listProfiles").mockResolvedValue({
        profiles: [{ id: "profileA", name: "A" }],
      } as never),
    ];

    const container = document.createElement("div");
    const root = createRoot(container);
    const draft = "Create an automation. Every hour, check my email.";

    const search = new URLSearchParams({
      draft,
      intent: "automation",
      new: "1",
      profile: "profileA",
    });

    if (send) {
      search.set("send", "1");
    }

    function Probe() {
      useChatPage();

      return null;
    }

    try {
      await act(async () =>
        root.render(
          <StrictMode>
            <MemoryRouter initialEntries={[`/chat?${search}`]}>
              <QueryClientProvider client={queryClient}>
                <AuthContext.Provider
                  value={
                    /* SAFETY: The test supplies every auth value read by this page. */
                    {
                      activeOrg: { id: "orgA", name: "orgA" },
                      isAuthenticated: true,
                      isLoading: false,
                      user: { activeOrgId: "orgA", id: "user", orgId: "orgA" },
                    } as never
                  }
                >
                  <AppProvider>
                    <Routes>
                      <Route
                        element={<Probe />}
                        path="/chat/:profileId?/:sessionId?"
                      />
                    </Routes>
                  </AppProvider>
                </AuthContext.Provider>
              </QueryClientProvider>
            </MemoryRouter>
          </StrictMode>
        )
      );
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });

      expect(sent).toEqual(send ? [draft] : []);
      expect(createSession).toHaveBeenCalledTimes(send ? 1 : 0);
    } finally {
      await act(async () => root.unmount());
      createSession.mockRestore();

      for (const spy of [...spies, ...streamMocks]) {
        spy.mockRestore();
      }

      queryClient.clear();
      useActiveChatProfileStore.setState(previousProfile);
      window.localStorage.clear();

      if (previousStorage) {
        Object.defineProperty(globalThis, "localStorage", previousStorage);
      } else {
        Reflect.deleteProperty(globalThis, "localStorage");
      }
    }
  }
);

test("text typed while the first send makes the chat stays in the composer", async () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  const stored = new Map<string, string>();
  const org = mockOrgBChat(stored);

  // SAFETY: The page test reads only profile id and name.
  const listProfiles = spyOn(client, "listProfiles").mockResolvedValue({
    profiles: [{ id: "default", name: "Default" }],
  } as never);

  const created = Promise.withResolvers<typeof org.chatSession>();

  const createSession = spyOn(client, "createSession").mockImplementation(
    () => created.promise
  );

  let page!: ChatPageState;

  function Probe() {
    page = useChatPage();

    return null;
  }

  const container = document.createElement("div");
  const root = createRoot(container);

  try {
    await act(async () =>
      root.render(
        <MemoryRouter initialEntries={["/chat"]}>
          <QueryClientProvider client={queryClient}>
            <AuthProvider>
              <AppProvider>
                <Routes>
                  <Route
                    element={<Probe />}
                    path="/chat/:profileId?/:sessionId?"
                  />
                </Routes>
              </AppProvider>
            </AuthProvider>
          </QueryClientProvider>
        </MemoryRouter>
      )
    );
    await act(async () => {
      await Bun.sleep(20);
    });

    const newChatKey = page.composerDraftKey;
    expect(newChatKey).not.toBeNull();

    let sending!: Promise<void>;

    await act(async () => {
      sending = page.sendMessage("first");
    });

    // The composer saves each keystroke under its draft key.
    stored.set(newChatKey!, "second");

    await act(async () => {
      created.resolve(org.chatSession);
      await sending;
    });

    expect(page.composerDraftKey).not.toBe(newChatKey);
    expect(page.composerEntry.initialInput).toBe("second");
    expect(stored.has(newChatKey!)).toBe(false);
  } finally {
    await act(async () => root.unmount());
    queryClient.clear();
    listProfiles.mockRestore();
    createSession.mockRestore();
    org.restore();
  }
});

/**
 * Chat sessions whose sends wait until the test settles them, so a test can
 * read the turn while a reply is still streaming.
 */
function createHeldSessions() {
  const sends: {
    documents: DocumentAttachment[];
    imageCount: number;
    promptId?: string;
    retryPromptId?: string;
    handlers?: StreamHandlers;
    message: string;
    planMode?: boolean;
    reply: PromiseWithResolvers<string>;
    sessionId: string;
    signal?: AbortSignal;
  }[] = [];

  /** The server answers a send with a 409, so the client keeps trying. */
  const server = { busy: false };
  const spies: ReturnType<typeof spyOn>[] = [];
  const realCreateChatSession = client.createChatSession.bind(client);

  spies.push(
    spyOn(client, "createChatSession").mockImplementation((id, channel) => {
      const chat = realCreateChatSession(id, channel);
      spies.push(
        spyOn(chat, "sendStream").mockImplementation(
          (input, handlers, options) => {
            const reply = Promise.withResolvers<string>();
            sends.push({
              documents: input instanceof Object ? (input.documents ?? []) : [],
              handlers: handlers instanceof Function ? undefined : handlers,
              message: input instanceof Object ? input.message : input,
              imageCount:
                input instanceof Object ? (input.images?.length ?? 0) : 0,
              planMode: input instanceof Object ? input.planMode : undefined,
              promptId: input instanceof Object ? input.promptId : undefined,
              reply,
              retryPromptId:
                input instanceof Object ? input.retryPromptId : undefined,
              sessionId: id,
              signal: options?.signal,
            });

            options?.signal?.addEventListener("abort", () =>
              reply.reject(new DOMException("Aborted", "AbortError"))
            );

            if (!server.busy) {
              options?.onOpen?.();
            }

            return reply.promise;
          }
        )
      );

      return chat;
    })
  );

  return {
    restore: () => {
      for (const spy of spies) {
        spy.mockRestore();
      }
    },
    sends,
    server,
  };
}

/**
 * Held sessions and a chat at /chat/default/source. The page loads whatever
 * `source.history` holds as that chat's saved history.
 */
async function renderSourceChat(
  options: Pick<
    Parameters<typeof renderChatPage>[0],
    "activeTurn" | "textOnlyModel"
  > = {}
) {
  const sessions = createHeldSessions();
  const history: ChatMessage[] = [];

  const source = {
    history,
    restore: async () => {
      clearFailedChatTurn("source");
      await chat.restore();
      sessions.restore();
    },
  };

  const chat = await renderChatPage({
    ...options,
    initialEntry: "/chat/default/source",
    messagesFor: (id) => ({
      channel: "web",
      messages: id === "source" ? source.history : [],
    }),
  });

  return { chat, sessions, source };
}

const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

test("an agent made in a turn refreshes the profile list", async () => {
  const sessions = createHeldSessions();

  const chat = await renderChatPage({
    initialEntry: "/chat/default/source",
    messagesFor: () => ({ channel: "web", messages: [] }),
  });

  try {
    chat.queryClient.setQueryData(queryKeys.profiles.all, []);

    let send!: Promise<void>;
    await act(async () => {
      send = chat.page.sendMessage("make an agent");
    });
    await flush();

    const profilesState = () =>
      chat.queryClient.getQueryState(queryKeys.profiles.all);

    await act(async () => {
      sessions.sends[0]!.handlers?.onToolEnd?.({
        result: null,
        tool: "read_file",
        toolCallId: "call-1",
      });
    });
    expect(profilesState()?.isInvalidated).toBe(false);

    await act(async () => {
      sessions.sends[0]!.handlers?.onToolEnd?.({
        result: null,
        tool: "create_profile",
        toolCallId: "call-2",
      });
    });
    expect(profilesState()?.isInvalidated).toBe(true);

    await act(async () => {
      sessions.sends[0]!.reply.resolve("reply");
      await send;
    });
  } finally {
    await chat.restore();
    sessions.restore();
  }
});

test("opening another chat during a reply frees the composer and drops the queue", async () => {
  const sessions = createHeldSessions();

  const chat = await renderChatPage({
    initialEntry: "/chat/default/source",
    messagesFor: () => ({ channel: "web", messages: [] }),
  });

  try {
    let send!: Promise<void>;
    await act(async () => {
      send = chat.page.sendMessage("first");
    });
    await flush();
    await act(async () => chat.page.sendMessage("queued"));

    expect(chat.page.queuedMessages.map((item) => item.text)).toEqual([
      "queued",
    ]);

    await chat.navigate("/chat/default/other");
    await flush();

    expect(chat.page.session?.id).toBe("other");
    expect(chat.page.busy).toBe(false);
    expect(chat.page.canStop).toBe(false);
    expect(chat.page.turnStartedAt).toBeNull();
    expect(chat.page.queuedMessages).toEqual([]);

    // The detached reply ends in the background and sends nothing queued.
    await act(async () => {
      sessions.sends[0]!.reply.resolve("reply");
      await send;
    });
    await flush();

    expect(sessions.sends.map((entry) => entry.message)).toEqual(["first"]);
    expect(chat.page.busy).toBe(false);
    expect(chat.page.canStop).toBe(false);
  } finally {
    await chat.restore();
    sessions.restore();
  }
});

test("a reply refused for a running turn ends the turn and shows the error", async () => {
  const sessions = createHeldSessions();

  const chat = await renderChatPage({
    initialEntry: "/chat/default/source",
    messagesFor: () => ({ channel: "web", messages: [] }),
  });

  try {
    let send!: Promise<void>;
    await act(async () => {
      send = chat.page.sendMessage("hello");
    });
    await flush();

    await act(async () => {
      sessions.sends[0]!.reply.reject(
        new Error("A turn is already in progress")
      );
      await send;
    });

    expect(chat.page.busy).toBe(false);
    expect(chat.page.canStop).toBe(false);
    expect(chat.page.turnStartedAt).toBeNull();
    expect(chat.page.error).not.toBeNull();
  } finally {
    await chat.restore();
    sessions.restore();
  }
});

test("a failed reply ends the turn and marks it failed", async () => {
  const sessions = createHeldSessions();

  const chat = await renderChatPage({
    initialEntry: "/chat/default/source",
    messagesFor: () => ({ channel: "web", messages: [] }),
  });

  try {
    let send!: Promise<void>;
    await act(async () => {
      send = chat.page.sendMessage("hello");
    });
    await flush();

    await act(async () => {
      sessions.sends[0]!.reply.reject(new Error("Provider failed"));
      await send;
    });

    expect(chat.page.busy).toBe(false);
    expect(chat.page.canStop).toBe(false);
    expect(chat.page.turnStartedAt).toBeNull();
    expect(chat.page.messages.some((message) => message.failed)).toBe(true);
  } finally {
    await chat.restore();
    sessions.restore();
  }
});

test.each([true, false])(
  "Retry with another model saves it before it sends (saved: %s)",
  async (saves) => {
    const sessions = createHeldSessions();
    const save = Promise.withResolvers<void>();

    const updateSession = spyOn(client, "updateSession").mockImplementation(
      // SAFETY: the page does not read the update response.
      () => save.promise as never
    );

    const chat = await renderChatPage({
      initialEntry: "/chat/default/source",
      messagesFor: () => ({ channel: "web", messages: [] }),
      textOnlyModel: true,
    });

    const fail = (index: number) =>
      act(async () => {
        sessions.sends[index]!.reply.reject(new Error("Provider failed"));
      });

    const failedTurn = () =>
      chat.page.messages.find((message) => message.failed);

    try {
      await act(async () => {
        void chat.page.sendMessage("hello");
      });
      await flush();
      await fail(0);
      await flush();

      expect(failedTurn()?.failedModel).toBe("or1::text-model");
      // A reload names the model too.
      expect(readFailedChatTurn("source")?.model).toBe("or1::text-model");

      await act(async () => {
        void chat.page.handleRetryWithModel(failedTurn()!, "or1::other-model");
      });
      await flush();

      expect(updateSession).toHaveBeenCalledWith("source", {
        model: "or1::other-model",
      });
      expect(chat.page.branchingMessageId).toBe(failedTurn()!.id);
      expect(sessions.sends).toHaveLength(1);

      await act(async () => {
        if (saves) {
          save.resolve();
        } else {
          save.reject(new Error("Model not saved"));
        }
      });
      await flush();

      if (saves) {
        expect(sessions.sends.map(({ message }) => message)).toEqual([
          "hello",
          "hello",
        ]);
        await fail(1);
        await flush();
        expect(failedTurn()?.failedModel).toBe("or1::other-model");
      } else {
        expect(sessions.sends).toHaveLength(1);
        expect(chat.page.error).toBeTruthy();
        expect(failedTurn()?.failedModel).toBe("or1::text-model");
        expect(chat.page.branchingMessageId).toBeNull();
      }
    } finally {
      clearFailedChatTurn("source");
      await chat.restore();
      sessions.restore();
      updateSession.mockRestore();
    }
  }
);

const NOTES_FILE = {
  filename: "notes.txt",
  mediaType: "text/plain",
  type: "file" as const,
  url: `data:text/plain;base64,${btoa("notes")}`,
};

/**
 * Sends `message` with NOTES_FILE, fails the reply, then taps Retry and checks
 * how many documents each send carried. `check` runs extra checks after Retry.
 */
async function expectRetryResendsNotes({
  check,
  message,
  resentDocuments,
  savedByServer,
}: {
  check?: (page: ChatPageState) => void;
  message: string;
  resentDocuments: number;
  savedByServer: boolean;
}) {
  const sessions = createHeldSessions();
  let history: ChatMessage[] = [];

  const chat = await renderChatPage({
    initialEntry: "/chat/default/source",
    messagesFor: () => ({ channel: "web", messages: history }),
  });

  try {
    let send!: Promise<void>;
    await act(async () => {
      send = chat.page.sendMessage(message, [NOTES_FILE]);
    });
    await flush();

    if (savedByServer) {
      history = [
        {
          content: [
            ...(message ? [{ text: message, type: "text" as const }] : []),
            {
              attachmentId: "att_1",
              filename: "notes.txt",
              mediaType: "text/plain",
              size: 5,
              type: "document_ref",
            },
          ],
          promptId: sessions.sends[0]?.promptId,
          role: "user",
        },
      ];
    }

    await act(async () => {
      sessions.sends[0]!.reply.reject(new Error("Provider failed"));
      await send;
    });

    const failed = chat.page.messages.find((entry) => entry.failed)!;

    await act(async () => {
      void chat.page.handleTryAgainMessage(failed);
    });
    await flush();

    expect(chat.page.error).toBeNull();
    expect(
      sessions.sends.map((entry) => [entry.message, entry.documents.length])
    ).toEqual([
      [message, 1],
      [message, resentDocuments],
    ]);
    check?.(chat.page);

    await act(async () => {
      sessions.sends[1]!.reply.resolve("reply");
    });
    await flush();
  } finally {
    clearFailedChatTurn("source");
    await chat.restore();
    sessions.restore();
  }
}

test.each([
  { resentDocuments: 0, savedByServer: true },
  { resentDocuments: 1, savedByServer: false },
])(
  "retry of a failed prompt with a file sends it again (saved by server: $savedByServer)",
  ({ resentDocuments, savedByServer }) =>
    expectRetryResendsNotes({
      message: "read this",
      resentDocuments,
      savedByServer,
    })
);

test.each([
  { resentDocuments: 0, savedByServer: true },
  { resentDocuments: 1, savedByServer: false },
])(
  "retry of a failed attachment-only prompt sends it again (saved by server: $savedByServer)",
  ({ resentDocuments, savedByServer }) =>
    expectRetryResendsNotes({
      check: (page) => {
        if (savedByServer) {
          expect(page.messages[0]?.documents).toHaveLength(1);
        }
      },
      message: "",
      resentDocuments,
      savedByServer,
    })
);

const IMAGE_DATA =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMBAO+aHrkAAAAASUVORK5CYII=";

const IMAGE_FILE = {
  filename: "image.png",
  mediaType: "image/png",
  type: "file" as const,
  url: `data:image/png;base64,${IMAGE_DATA}`,
};

test.each([false, true])(
  "retries an image-only prompt on a text model (reopened saved chat: %s)",
  async (savedAndReopened) => {
    const { chat, sessions, source } = await renderSourceChat({
      textOnlyModel: true,
    });

    try {
      let send!: Promise<void>;
      await act(async () => {
        send = chat.page.sendMessage("", [IMAGE_FILE]);
      });
      await flush();
      expect(chat.page.messages[0]?.imageAttachments).toHaveLength(1);

      if (savedAndReopened) {
        source.history = [
          {
            content: [
              {
                data: IMAGE_DATA,
                description: "A dot",
                mediaType: "image/png",
                type: "image",
              },
            ],
            promptId: sessions.sends[0]?.promptId,
            role: "user",
          },
        ];
      }

      await act(async () => {
        sessions.sends[0]!.reply.reject(
          new NakamaApiError("Sign-in expired", 401, undefined, undefined, {
            code: CHATGPT_SIGN_IN_EXPIRED_CODE,
          })
        );
        await send;
      });

      if (savedAndReopened) {
        await chat.navigate("/chat/default/other");
        await flush();
        await chat.navigate("/chat/default/source");
        await flush();
      }

      const failed = chat.page.messages.at(-1)!;
      expect(failed.failedCode).toBe(CHATGPT_SIGN_IN_EXPIRED_CODE);
      await act(async () => {
        void chat.page.handleTryAgainMessage(failed);
      });
      await flush();

      expect(sessions.sends.map((entry) => entry.imageCount)).toEqual([
        1,
        savedAndReopened ? 0 : 1,
      ]);

      if (savedAndReopened) {
        expect(sessions.sends[1]?.retryPromptId).toBe(
          sessions.sends[0]?.promptId
        );
      }

      await act(async () => {
        sessions.sends[1]!.reply.resolve("reply");
      });
      await flush();
    } finally {
      await source.restore();
    }
  }
);

test("Retry uploads the failed document when history only has an earlier unanswered document", async () => {
  const sessions = createHeldSessions();

  const history: ChatMessage[] = [
    {
      content: [
        {
          attachmentId: "att_first",
          filename: "first.txt",
          mediaType: "text/plain",
          size: 5,
          type: "document_ref",
        },
      ],
      promptId: "first-prompt",
      role: "user",
    },
  ];

  const chat = await renderChatPage({
    initialEntry: "/chat/default/source",
    messagesFor: (id) => ({
      channel: "web",
      messages: id === "source" ? history : [],
    }),
  });

  try {
    let send!: Promise<void>;
    await act(async () => {
      send = chat.page.sendMessage("", [NOTES_FILE]);
    });
    await flush();

    await act(async () => {
      sessions.sends[0]!.reply.reject(new Error("Failed before save"));
      await send;
    });

    await act(async () => {
      void chat.page.handleTryAgainMessage(chat.page.messages.at(-1)!);
    });
    await flush();

    expect(
      sessions.sends.map((entry) =>
        entry.documents.map((file) => file.filename)
      )
    ).toEqual([["notes.txt"], ["notes.txt"]]);
    expect(sessions.sends[0]?.promptId).toBeTruthy();
    expect(sessions.sends[1]?.promptId).toBe(sessions.sends[0]?.promptId);
    expect(sessions.sends[1]?.retryPromptId).toBeUndefined();

    await act(async () => {
      sessions.sends[1]!.reply.reject(new Error("Failed before save again"));
    });
    await flush();
    await chat.navigate("/chat/default/other");
    await flush();
    await chat.navigate("/chat/default/source");
    await flush();

    expect(chat.page.messages).toHaveLength(1);
    expect(chat.page.messages[0]?.documents?.[0]?.filename).toBe("first.txt");
  } finally {
    clearFailedChatTurn("source");
    await chat.restore();
    sessions.restore();
  }
});

test.each(["answered", "conflicted", "switched"] as const)(
  "Retry does not restore stale attachment state (%s)",
  async (outcome) => {
    const { chat, sessions, source } = await renderSourceChat();

    try {
      let send!: Promise<void>;
      await act(async () => {
        send = chat.page.sendMessage("", [NOTES_FILE]);
      });
      await flush();

      await act(async () => {
        sessions.sends[0]!.reply.reject(new Error("Connection closed"));
        await send;
      });

      source.history = [
        {
          content: [
            {
              attachmentId: "att_1",
              filename: "notes.txt",
              mediaType: "text/plain",
              size: 5,
              type: "document_ref",
            },
          ],
          promptId: sessions.sends[0]?.promptId,
          role: "user",
        },
        { content: "Saved reply", role: "assistant" },
      ];

      const response = await client.getSessionMessages("source");

      if (outcome === "conflicted") {
        response.messages = source.history.slice(0, 1);
      }

      const pending = Promise.withResolvers<typeof response>();
      spyOn(client, "getSessionMessages").mockImplementationOnce(
        () => pending.promise
      );

      let retry!: Promise<void>;
      await act(async () => {
        retry = chat.page.handleTryAgainMessage(chat.page.messages.at(-1)!);
      });
      await flush();

      if (outcome === "switched") {
        await chat.navigate("/chat/default/other");
        await flush();
      }

      await act(async () => pending.resolve(response));
      await flush();

      if (outcome === "conflicted") {
        expect(sessions.sends[1]?.retryPromptId).toBe(
          sessions.sends[0]?.promptId
        );

        await act(async () => {
          sessions.sends[1]!.reply.reject(
            new NakamaApiError(
              "This message is no longer waiting for a reply.",
              409,
              undefined,
              undefined,
              {
                code: CHAT_RETRY_PROMPT_UNAVAILABLE_CODE,
              }
            )
          );
        });
        await flush();
      }

      expect(sessions.sends).toHaveLength(outcome === "conflicted" ? 2 : 1);
      await retry;
      expect(chat.page.branchingMessageId).toBeNull();
      expect(chat.page.messages.some((message) => message.failed)).toBe(false);

      if (outcome !== "switched") {
        expect(chat.page.messages.at(-1)?.content).toBe("Saved reply");
      }
    } finally {
      await source.restore();
    }
  }
);

test("a failed attachment-only turn keeps its failure and code after reload when saved by server", async () => {
  const sessions = createHeldSessions();

  const prompt: ChatMessage = {
    content: [
      {
        attachmentId: "att_1",
        filename: "notes.txt",
        mediaType: "text/plain",
        size: 5,
        type: "document_ref",
      },
    ],
    role: "user",
  };

  const first = await renderChatPage({
    initialEntry: "/chat/default/source",
    messagesFor: () => ({ channel: "web", messages: [] }),
  });

  let storedTurn: string | null = null;

  try {
    let send!: Promise<void>;
    await act(async () => {
      send = first.page.sendMessage("", [NOTES_FILE]);
    });
    await flush();

    await act(async () => {
      sessions.sends[0]!.reply.reject(
        new NakamaApiError("Sign-in expired", 401, undefined, undefined, {
          code: CHATGPT_SIGN_IN_EXPIRED_CODE,
        })
      );
      await send;
    });

    prompt.promptId = sessions.sends[0]?.promptId;
    storedTurn = window.localStorage.getItem("nakama:failed-chat-turn:source");
    expect(storedTurn).not.toBeNull();
  } finally {
    await first.restore();
  }

  window.localStorage.setItem("nakama:failed-chat-turn:source", storedTurn!);

  const reloaded = await renderChatPage({
    initialEntry: "/chat/default/source",
    messagesFor: () => ({ channel: "web", messages: [prompt] }),
  });

  try {
    await flush();

    expect(reloaded.page.messages.at(-1)).toMatchObject({
      failed: true,
      failedCode: CHATGPT_SIGN_IN_EXPIRED_CODE,
    });
  } finally {
    clearFailedChatTurn("source");
    await reloaded.restore();
    sessions.restore();
  }
});

test.each([false, true])(
  "a reply cut off by leaving the page is not saved as failed (leaving: %s)",
  async (leaving) => {
    const sessions = createHeldSessions();

    const chat = await renderChatPage({
      initialEntry: "/chat/default/source",
      messagesFor: () => ({ channel: "web", messages: [] }),
    });

    try {
      let send!: Promise<void>;
      await act(async () => {
        send = chat.page.sendMessage("hello");
      });
      await flush();

      if (leaving) {
        window.dispatchEvent(new window.Event("beforeunload"));
      }

      await act(async () => {
        sessions.sends[0]!.reply.reject(new TypeError("network error"));
        await send;
      });

      expect(chat.page.busy).toBe(false);
      expect(
        window.localStorage.getItem("nakama:failed-chat-turn:source") !== null
      ).toBe(!leaving);
    } finally {
      window.dispatchEvent(new window.Event("pageshow"));
      await chat.restore();
      sessions.restore();
    }
  }
);

test("a message sent while a chat loads waits, then goes to that chat", async () => {
  const sessions = createHeldSessions();

  const chat = await renderChatPage({
    initialEntry: "/chat/default/source",
    messagesFor: () => ({ channel: "web", messages: [] }),
  });

  const status =
    Promise.withResolvers<
      Awaited<ReturnType<typeof client.getSessionStatus>>
    >();

  // SAFETY: renderChatPage has already replaced getSessionStatus with a spy.
  (
    client.getSessionStatus as Mock<typeof client.getSessionStatus>
  ).mockImplementationOnce(() => status.promise);

  try {
    await chat.navigate("/chat/default/other");
    await flush();

    expect(chat.page.busy).toBe(true);

    await act(async () => chat.page.sendMessage("hello"));

    expect(sessions.sends).toEqual([]);
    expect(chat.page.queuedMessages.map((item) => item.text)).toEqual([
      "hello",
    ]);

    await act(async () => status.resolve({ active: false }));
    await flush();

    expect(
      sessions.sends.map((entry) => [entry.sessionId, entry.message])
    ).toEqual([["other", "hello"]]);
    expect(chat.page.queuedMessages).toEqual([]);
    expect(chat.page.busy).toBe(true);
    expect(chat.page.canStop).toBe(true);

    await act(async () => {
      sessions.sends[0]!.reply.resolve("reply");
    });
    await flush();

    expect(chat.page.busy).toBe(false);
    expect(chat.page.canStop).toBe(false);
  } finally {
    await chat.restore();
    sessions.restore();
  }
});

test("a message that meets the agent's own reply in a code chat waits, then goes out", async () => {
  const sessions = createHeldSessions();

  const chat = await renderChatPage({
    initialEntry: "/chat/default/source",
    messagesFor: () => ({ channel: "code", messages: [] }),
  });

  try {
    await flush();
    await act(async () => {
      void chat.page.sendMessage("first");
    });
    await flush();
    await act(async () => chat.page.sendMessage("second"));

    const status =
      Promise.withResolvers<
        Awaited<ReturnType<typeof client.getSessionStatus>>
      >();

    // SAFETY: renderChatPage has already replaced getSessionStatus with a spy.
    (
      client.getSessionStatus as Mock<typeof client.getSessionStatus>
    ).mockImplementationOnce(() => status.promise);

    await act(async () => {
      sessions.sends[0]!.reply.reject(
        new NakamaApiError(
          "A response is already in progress for this session.",
          409
        )
      );
    });
    await flush();

    expect(chat.page.queuedMessages.map((item) => item.text)).toEqual([
      "first",
      "second",
    ]);

    await act(async () => status.resolve({ active: false }));
    await flush();
    expect(sessions.sends.map((entry) => entry.message)).toEqual([
      "first",
      "first",
    ]);

    await act(async () => sessions.sends[1]!.reply.resolve("reply"));
    await flush();
    expect(sessions.sends[2]?.message).toBe("second");

    await act(async () => sessions.sends[2]!.reply.resolve("reply"));
    await flush();
    expect(chat.page.busy).toBe(false);
  } finally {
    await chat.restore();
    sessions.restore();
  }
});

test("a message that meets the agent's own reply survives the jobs poll", async () => {
  const agent = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  let wakeups = 0;

  const getJobs = spyOn(client, "getSessionJobs").mockImplementation(
    async () => ({ jobs: [], pending: false, wakeups })
  );

  process.env.VITE_CODE_MODE = "1";
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { ...navigator, userAgent: "Mozilla/5.0 Electron/45.0.0" },
  });

  const sessions = createHeldSessions();

  const chat = await renderChatPage({
    initialEntry: "/chat/default/source",
    messagesFor: () => ({ channel: "code", messages: [] }),
  });

  try {
    await flush();
    await flush();
    expect(getJobs).toHaveBeenCalled();

    await act(async () => {
      void chat.page.sendMessage("fix it");
    });
    await flush();

    const status =
      Promise.withResolvers<
        Awaited<ReturnType<typeof client.getSessionStatus>>
      >();

    // SAFETY: renderChatPage has already replaced getSessionStatus with a spy.
    (
      client.getSessionStatus as Mock<typeof client.getSessionStatus>
    ).mockImplementationOnce(() => status.promise);

    wakeups = 1;
    await act(async () => {
      sessions.sends[0]!.reply.reject(
        new NakamaApiError(
          "A response is already in progress for this session.",
          409
        )
      );
    });
    await flush();
    await act(async () => {
      await chat.queryClient.refetchQueries({
        queryKey: queryKeys.sessionJobs("source"),
      });
    });
    await act(async () => status.resolve({ active: false }));
    await flush();
    await flush();
    await flush();

    expect(sessions.sends.map((entry) => entry.message)).toEqual([
      "fix it",
      "fix it",
    ]);

    await act(async () => sessions.sends[1]!.reply.resolve("reply"));
    await flush();
  } finally {
    await chat.restore();
    sessions.restore();
    getJobs.mockRestore();
    delete process.env.VITE_CODE_MODE;

    if (agent) {
      Object.defineProperty(globalThis, "navigator", agent);
    }
  }
});

test("queued messages keep the turn busy until the last reply ends", async () => {
  const sessions = createHeldSessions();

  const chat = await renderChatPage({
    initialEntry: "/chat/default/source",
    messagesFor: () => ({ channel: "web", messages: [] }),
  });

  try {
    await act(async () => {
      void chat.page.sendMessage("first");
    });
    await flush();
    await act(async () => chat.page.sendMessage("second"));
    await act(async () => chat.page.sendMessage("third"));

    expect(chat.page.queuedMessages.map((item) => item.text)).toEqual([
      "second",
      "third",
    ]);

    for (const [index, message] of ["first", "second", "third"].entries()) {
      expect(sessions.sends[index]?.message).toBe(message);
      expect(chat.page.busy).toBe(true);
      expect(chat.page.canStop).toBe(true);

      await act(async () => {
        sessions.sends[index]!.reply.resolve("reply");
      });
      await flush();
    }

    expect(sessions.sends).toHaveLength(3);
    expect(chat.page.queuedMessages).toEqual([]);
    expect(chat.page.busy).toBe(false);
    expect(chat.page.canStop).toBe(false);
    expect(chat.page.turnStartedAt).toBeNull();
  } finally {
    await chat.restore();
    sessions.restore();
  }
});

test("a reply resumed after a reload can be stopped", async () => {
  const subscribe = spyOn(client, "subscribeSessionStream").mockImplementation(
    (_id, _handlers, options) =>
      new Promise((_resolve, reject) => {
        options?.signal?.addEventListener("abort", () =>
          reject(new DOMException("Aborted", "AbortError"))
        );
      })
  );

  const stopTurn = spyOn(client, "stopSessionTurn").mockResolvedValue();

  const chat = await renderChatPage({
    activeTurn: true,
    initialEntry: "/chat/default/source",
    messagesFor: () => ({ channel: "web", messages: [] }),
  });

  try {
    await flush();

    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(chat.page.busy).toBe(true);
    expect(chat.page.canStop).toBe(true);
    expect(chat.page.turnStartedAt).not.toBeNull();

    await act(async () => chat.page.stopStreaming());
    await flush();

    expect(stopTurn).toHaveBeenCalledWith("source");
    expect(chat.page.busy).toBe(false);
    expect(chat.page.canStop).toBe(false);
    expect(chat.page.turnStartedAt).toBeNull();
  } finally {
    await chat.restore();
    subscribe.mockRestore();
    stopTurn.mockRestore();
  }
});

test("a stopped turn's changes are read again once the server ended it", async () => {
  const subscribe = spyOn(client, "subscribeSessionStream").mockImplementation(
    (_id, _handlers, options) =>
      new Promise((_resolve, reject) => {
        options?.signal?.addEventListener("abort", () =>
          reject(new DOMException("Aborted", "AbortError"))
        );
      })
  );

  const stopTurn = spyOn(client, "stopSessionTurn").mockResolvedValue();

  const chat = await renderChatPage({
    activeTurn: true,
    initialEntry: "/chat/default/source",
    messagesFor: () => ({ channel: "code", messages: [] }),
  });

  const status =
    Promise.withResolvers<
      Awaited<ReturnType<typeof client.getSessionStatus>>
    >();

  const key = queryKeys.codeSessionChanges("source");

  try {
    await flush();
    // SAFETY: renderChatPage has already replaced getSessionStatus with a spy.
    (
      client.getSessionStatus as Mock<typeof client.getSessionStatus>
    ).mockImplementation(() => status.promise);
    chat.queryClient.setQueryData(key, { turn: null });

    await act(async () => chat.page.stopStreaming());
    await flush();
    expect(chat.page.busy).toBe(false);
    expect(chat.queryClient.getQueryState(key)?.isInvalidated).toBe(false);

    await act(async () => status.resolve({ active: false }));
    await flush();
    expect(chat.queryClient.getQueryState(key)?.isInvalidated).toBe(true);
  } finally {
    await chat.restore();
    subscribe.mockRestore();
    stopTurn.mockRestore();
  }
});

test("a code chat's first task sends the document queued with it, once", async () => {
  const sessions = createHeldSessions();

  queueCodeTask("source", "Fix the build", undefined, [
    {
      filename: "description.md",
      mediaType: "text/markdown",
      type: "file",
      url: "data:text/markdown;base64,Qm9keQ==",
    },
  ]);

  const chat = await renderChatPage({
    initialEntry: "/chat/default/source",
    messagesFor: () => ({ channel: "web", messages: [] }),
  });

  try {
    await flush();

    expect(sessions.sends.map((entry) => entry.message)).toEqual([
      "Fix the build",
    ]);
    expect(sessions.sends[0]?.documents).toEqual([
      {
        data: "Qm9keQ==",
        filename: "description.md",
        mediaType: "text/markdown",
      },
    ]);
    expect(takeCodeFiles("source")).toEqual([]);

    await act(async () => {
      sessions.sends[0]!.reply.resolve("reply");
    });
  } finally {
    takeCodeTask("source");
    takeCodeFiles("source");
    await chat.restore();
    sessions.restore();
  }
});

test("a code chat shows its first task while the chat still loads", async () => {
  const sessions = createHeldSessions();
  const load = Promise.withResolvers<void>();
  queueCodeTask("source", "Fix the build");

  const chat = await renderChatPage({
    initialEntry: "/chat/default/source",
    messagesFor: () => ({ channel: "web", messages: [] }),
    waitFor: load.promise,
  });

  const shown = () =>
    chat.page.messages.map(({ content, role }) => ({ content, role }));

  const firstTurn = [
    { content: "Fix the build", role: "user" as const },
    { content: "", role: "assistant" as const },
  ];

  try {
    expect(sessions.sends).toEqual([]);
    expect(shown()).toEqual(firstTurn);
    expect(chat.page.isEmptyState).toBe(false);
    expect(chat.page.turnStartedAt).not.toBeNull();
    const key = chat.page.conversationKey;

    await act(async () => load.resolve());
    await flush();

    // The send takes the place of the preview: the task is there once.
    expect(sessions.sends.map((entry) => entry.message)).toEqual([
      "Fix the build",
    ]);
    expect(shown()).toEqual(firstTurn);
    expect(chat.page.conversationKey).toBe(key);

    await act(async () => sessions.sends[0]!.reply.resolve("reply"));
  } finally {
    load.resolve();
    takeCodeTask("source");
    await chat.restore();
    sessions.restore();
  }
});

test("a code chat that does not load shows no sent task", async () => {
  const sessions = createHeldSessions();
  queueCodeTask("source", "Fix the build");

  const chat = await renderChatPage({
    initialEntry: "/chat/default/source",
    messagesFor: () => {
      throw new Error("offline");
    },
  });

  try {
    await flush();

    expect(sessions.sends).toEqual([]);
    expect(chat.page.messages).toEqual([]);
    expect(chat.page.turnStartedAt).toBeNull();
    expect(chat.page.composerEntry.initialInput).toBe("Fix the build");
  } finally {
    takeCodeTask("source");
    await chat.restore();
    sessions.restore();
  }
});

test("a new chat keeps its conversation mounted when the first send makes its session", async () => {
  const sessions = createHeldSessions();

  const created =
    Promise.withResolvers<Awaited<ReturnType<typeof client.createSession>>>();

  const createSession = spyOn(client, "createSession").mockImplementation(
    () => created.promise
  );

  const chat = await renderChatPage({
    initialEntry: "/chat",
    messagesFor: () => ({ channel: "web", messages: [] }),
  });

  try {
    await flush();
    const key = chat.page.conversationKey;

    await act(async () => void chat.page.sendMessage("Hello"));
    expect(chat.page.messages[0]?.content).toBe("Hello");
    expect(chat.page.session).toBeNull();
    expect(chat.page.conversationKey).toBe(key);

    await act(async () =>
      created.resolve(client.createChatSession("fresh", "web"))
    );
    await flush();
    expect(chat.page.session?.id).toBe("fresh");
    expect(chat.page.conversationKey).toBe(key);

    // Another chat is another conversation.
    await act(async () => chat.navigate("/chat/default/other"));
    await flush();
    expect(chat.page.session?.id).toBe("other");
    expect(chat.page.conversationKey).not.toBe(key);

    await act(async () => sessions.sends[0]!.reply.resolve("reply"));
  } finally {
    await chat.restore();
    createSession.mockRestore();
    sessions.restore();
  }
});

test("a code chat's first task waits until the chat is idle, then sends", async () => {
  const sessions = createRetrySessions();

  const subscribe = spyOn(client, "subscribeSessionStream").mockImplementation(
    (_id, _handlers, options) =>
      new Promise((_resolve, reject) => {
        options?.signal?.addEventListener("abort", () =>
          reject(new DOMException("Aborted", "AbortError"))
        );
      })
  );

  const stopTurn = spyOn(client, "stopSessionTurn").mockResolvedValue();

  queueCodeTask("source", "Fix the build");

  const chat = await renderChatPage({
    activeTurn: true,
    initialEntry: "/chat/default/source",
    messagesFor: () => ({ channel: "web", messages: [] }),
  });

  try {
    await flush();

    // A reply still runs: the task is not taken into a queue a failed load
    // would clear.
    expect(chat.page.busy).toBe(true);
    expect(chat.page.queuedMessages).toEqual([]);
    expect(sessions.sent).toEqual([]);

    await act(async () => chat.page.stopStreaming());
    await flush();

    expect(sessions.sent).toEqual(["source"]);
    expect(takeCodeTask("source")).toBeUndefined();
  } finally {
    takeCodeTask("source");
    await chat.restore();
    sessions.restore();
    subscribe.mockRestore();
    stopTurn.mockRestore();
  }
});

test("a code chat's first task sends the image pasted in the new session box", async () => {
  const sessions = createHeldSessions();

  queueCodeTask("source", "Fix the build", undefined, [
    {
      mediaType: "image/png",
      type: "file",
      url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkAAIAAAoAAv/lxKUAAAAASUVORK5CYII=",
    },
  ]);

  const chat = await renderChatPage({
    initialEntry: "/chat/default/source",
    messagesFor: () => ({ channel: "web", messages: [] }),
  });

  try {
    await flush();

    expect(sessions.sends.map((entry) => entry.message)).toEqual([
      "Fix the build",
    ]);
    expect(sessions.sends[0]?.imageCount).toBe(1);

    await act(async () => {
      sessions.sends[0]!.reply.resolve("reply");
    });
  } finally {
    takeCodeTask("source");
    await chat.restore();
    sessions.restore();
  }
});

function healthWith(providerConfigured: boolean): HealthResponse {
  return {
    apiVersion: NAKAMA_API_VERSION,
    composioAvailable: false,
    composioConfigured: false,
    oidcConfigured: false,
    oidcProviderName: null,
    ok: true,
    onboardingEnabled: false,
    passwordLoginEnabled: true,
    providerConfigured,
    updateCheckEnabled: false,
    userConfigured: true,
    version: "test",
  };
}

function spyOnCodexAgent() {
  return [
    spyOn(client, "listCodingAgentProviders").mockResolvedValue({
      installedAgents: ["codex"],
      providers: [
        {
          acpAgent: { args: [], command: "codex-acp" },
          agent: "codex",
          createdAt: "",
          enabledModelIds: ["gpt-5"],
          label: "Codex",
          modelEfforts: {},
          models: [{ efforts: [], id: "gpt-5", name: "GPT-5" }],
        },
      ],
    }),
    spyOn(client, "getSessionAcpSettings").mockResolvedValue({
      settings: [
        {
          category: "model",
          currentValue: "gpt-5",
          id: "model",
          name: "Model",
          options: [{ name: "GPT-5", value: "gpt-5" }],
        },
      ],
    }),
    spyOn(client, "getSessionAcpCommands").mockResolvedValue({
      commands: [{ description: "Review the changes", name: "review" }],
    }),
  ];
}

test("a code chat on a coding agent takes its models from the agent", async () => {
  const spies = spyOnCodexAgent();

  const chat = await renderChatPage({
    initialEntry: "/chat/default/source",
    messagesFor: () => ({
      channel: "code",
      codingAgent: "codex",
      messages: [],
    }),
  });

  try {
    await flush();

    expect(spies[1]).toHaveBeenCalledWith("source");
    expect(
      chat.page.providerModelGroups.map((group) => [
        group.providerLabel,
        group.models.map((model) => model.id),
      ])
    ).toEqual([["Codex", ["gpt-5"]]]);
    expect(chat.page.agentCommands.map(({ name }) => name)).toEqual(["review"]);
  } finally {
    await chat.restore();

    for (const spy of spies) {
      spy.mockRestore();
    }
  }
});

test.each([
  { health: healthWith(false), hint: true, picker: false, state: "missing" },
  { health: healthWith(true), hint: false, picker: true, state: "configured" },
  { health: null, hint: false, picker: undefined, state: "loading" },
])(
  "switching from Codex to a native chat with the workspace provider $state",
  async ({ health, hint, picker }) => {
    const spies = spyOnCodexAgent();

    const chat = await renderChatPage({
      health,
      initialEntry: "/chat/default/agent",
      messagesFor: (id) =>
        id === "agent"
          ? { channel: "code", codingAgent: "codex", messages: [] }
          : { channel: "code", messages: [] },
    });

    try {
      await flush();

      expect(chat.page.showOfflineHint).toBe(false);
      expect(chat.page.providerConfigured).toBe(true);

      await chat.navigate("/chat/default/native");
      await flush();

      expect(chat.page.showOfflineHint).toBe(hint);
      expect(chat.page.providerConfigured).toBe(picker);
    } finally {
      await chat.restore();

      for (const spy of spies) {
        spy.mockRestore();
      }
    }
  }
);

test("a code chat on a coding agent the server no longer lists shows the offline hint", async () => {
  const spies = [
    spyOn(client, "listCodingAgentProviders").mockResolvedValue({
      installedAgents: [],
      providers: [],
    }),
  ];

  const chat = await renderChatPage({
    health: healthWith(true),
    initialEntry: "/chat/default/agent",
    messagesFor: () => ({
      channel: "code",
      codingAgent: "codex",
      messages: [],
    }),
  });

  try {
    await flush();

    expect(chat.page.providerConfigured).toBe(false);
    expect(chat.page.showOfflineHint).toBe(true);
  } finally {
    await chat.restore();

    for (const spy of spies) {
      spy.mockRestore();
    }
  }
});

test("stopping a branched retry targets the branched session", async () => {
  const sessions = createHeldSessions();

  const branchSession = spyOn(client, "branchSession").mockResolvedValue({
    channel: "web",
    sessionId: "branched",
  });

  const stopTurn = spyOn(client, "stopSessionTurn").mockResolvedValue();

  const chat = await renderChatPage({
    initialEntry: "/chat/default/source",
    messagesFor: () => ({ channel: "web", messages: RETRY_MESSAGES }),
  });

  try {
    let retry!: Promise<void>;

    await act(async () => {
      retry = chat.page.handleTryAgainMessage(replyAt(chat.page, 3));
    });
    await flush();

    expect(sessions.sends).toHaveLength(1);
    expect(sessions.sends[0]?.sessionId).toBe("branched");

    await act(async () => {
      chat.page.stopStreaming();
      sessions.sends[0]?.reply.reject(
        new DOMException("Aborted", "AbortError")
      );
      await retry;
    });
    await flush();

    expect(stopTurn).toHaveBeenCalledWith("branched");
  } finally {
    await chat.restore();
    sessions.restore();
    branchSession.mockRestore();
    stopTurn.mockRestore();
  }
});

test("a stopped reply can be tried again without a reload", async () => {
  const sessions = createHeldSessions();
  const stopTurn = spyOn(client, "stopSessionTurn").mockResolvedValue();

  const branchSession = spyOn(client, "branchSession").mockResolvedValue({
    channel: "web",
    sessionId: "branched",
  });

  let stored = RETRY_MESSAGES.slice(0, 2);

  const chat = await renderChatPage({
    initialEntry: "/chat/default/source",
    messagesFor: () => ({ channel: "web", messages: stored }),
  });

  try {
    let send!: Promise<void>;

    await act(async () => {
      send = chat.page.sendMessage("hello");
    });
    await flush();

    // The server saves the stopped turn; the page has only unsaved rows.
    stored = [
      ...stored,
      { content: "hello", role: "user" },
      { content: "partial", role: "assistant" },
    ];

    await act(async () => {
      chat.page.stopStreaming();
      sessions.sends[0]?.reply.reject(
        new DOMException("Aborted", "AbortError")
      );
      await send;
    });
    await flush();

    await act(async () => {
      void chat.page.handleTryAgainMessage(replyAt(chat.page, 3));
    });
    await flush();

    expect(chat.page.error).toBeNull();
    expect(branchSession).toHaveBeenCalledTimes(1);
    expect(sessions.sends[1]?.message).toBe("hello");
    expect(sessions.sends[1]?.sessionId).toBe("branched");
  } finally {
    await chat.restore();
    sessions.restore();
    stopTurn.mockRestore();
    branchSession.mockRestore();
  }
});

test("a resumed reply that fails with a code is marked failed with that code", async () => {
  const subscribe = spyOn(client, "subscribeSessionStream").mockRejectedValue(
    new NakamaApiError("Sign-in expired", 400, undefined, undefined, {
      code: "chatgpt_sign_in_expired",
    })
  );

  const chat = await renderChatPage({
    activeTurn: true,
    initialEntry: "/chat/default/source",
    messagesFor: () => ({
      channel: "web",
      messages: [{ content: "hello", role: "user" }],
    }),
  });

  try {
    await flush();

    expect(chat.page.busy).toBe(false);
    expect(chat.page.messages.at(-1)).toMatchObject({
      failed: true,
      failedCode: "chatgpt_sign_in_expired",
    });
    expect(readFailedChatTurn("source")).toMatchObject({
      code: "chatgpt_sign_in_expired",
      text: "hello",
    });
  } finally {
    clearFailedChatTurn("source");
    await chat.restore();
    subscribe.mockRestore();
  }
});

const timedOutToolTurn = (promptId: string | undefined): ChatMessage[] => [
  {
    content: [
      {
        attachmentId: "att_1",
        filename: "notes.txt",
        mediaType: "text/plain",
        size: 5,
        type: "document_ref",
      },
    ],
    promptId,
    role: "user",
  },
  {
    content: "",
    role: "assistant",
    toolCalls: [{ arguments: {}, id: "call_1", name: "read_file" }],
  },
  {
    content: JSON.stringify({
      error: "Turn cancelled before a result was received.",
    }),
    name: "read_file",
    role: "tool",
    toolCallId: "call_1",
  },
];

test("Retry after a turn cut off in its tool calls sends the file again", async () => {
  const { chat, sessions, source } = await renderSourceChat();

  try {
    let send!: Promise<void>;
    await act(async () => {
      send = chat.page.sendMessage("", [NOTES_FILE]);
    });
    await flush();

    await act(async () => {
      sessions.sends[0]!.reply.reject(
        new NakamaApiError("Chat timed out", 504)
      );
      await send;
    });

    source.history = timedOutToolTurn(sessions.sends[0]?.promptId);

    await act(async () => {
      void chat.page.handleTryAgainMessage(chat.page.messages.at(-1)!);
    });
    await flush();

    expect(sessions.sends).toHaveLength(2);
    expect(sessions.sends[1]?.documents.map((file) => file.filename)).toEqual([
      "notes.txt",
    ]);
    expect(sessions.sends[1]?.retryPromptId).toBeUndefined();
    expect(sessions.sends[1]?.promptId).not.toBe(sessions.sends[0]?.promptId);
  } finally {
    await source.restore();
  }
});

test("Retry of a saved prompt drops the failed turn's tool rows and keeps the prompt", async () => {
  const { chat, sessions, source } = await renderSourceChat();

  try {
    let send!: Promise<void>;
    await act(async () => {
      send = chat.page.sendMessage("", [NOTES_FILE]);
    });
    await flush();

    const call = { tool: "read_file", toolCallId: "call_1" };
    await act(async () => {
      sessions.sends[0]!.handlers?.onToolStart?.({ ...call, input: {} });
      sessions.sends[0]!.handlers?.onToolEnd?.({ ...call, result: "notes" });
      sessions.sends[0]!.reply.reject(new NakamaApiError("Rate limited", 429));
      await send;
    });
    expect(chat.page.messages.some((item) => item.role === "tool")).toBe(true);

    // The server rolls the tool calls back and leaves the prompt waiting.
    source.history = timedOutToolTurn(sessions.sends[0]?.promptId).slice(0, 1);

    await act(async () => {
      void chat.page.handleTryAgainMessage(chat.page.messages.at(-1)!);
    });
    await flush();

    expect(sessions.sends[1]?.retryPromptId).toBe(sessions.sends[0]?.promptId);
    expect(
      chat.page.messages.map(({ promptId, role }) => ({ promptId, role }))
    ).toEqual([
      { promptId: sessions.sends[0]?.promptId, role: "user" },
      { promptId: undefined, role: "assistant" },
    ]);
  } finally {
    await source.restore();
  }
});

test("a refused Retry keeps the failure when the prompt has no reply", async () => {
  const { chat, sessions, source } = await renderSourceChat();

  try {
    let send!: Promise<void>;
    await act(async () => {
      send = chat.page.sendMessage("", [NOTES_FILE]);
    });
    await flush();

    await act(async () => {
      sessions.sends[0]!.reply.reject(
        new NakamaApiError("Chat timed out", 504)
      );
      await send;
    });

    // Retry sees the prompt waiting; the server has moved on by the time it lands.
    source.history = timedOutToolTurn(sessions.sends[0]?.promptId).slice(0, 1);

    let retry!: Promise<void>;
    await act(async () => {
      retry = chat.page.handleTryAgainMessage(chat.page.messages.at(-1)!);
    });
    await flush();
    expect(sessions.sends[1]?.retryPromptId).toBe(sessions.sends[0]?.promptId);

    source.history = timedOutToolTurn(sessions.sends[0]?.promptId);
    await act(async () => {
      sessions.sends[1]!.reply.reject(
        new NakamaApiError(
          "This message is no longer waiting for a reply.",
          409,
          undefined,
          undefined,
          { code: CHAT_RETRY_PROMPT_UNAVAILABLE_CODE }
        )
      );
    });
    await flush();
    await retry;

    expect(chat.page.messages.at(-1)).toMatchObject({
      failed: true,
      failedCode: CHAT_RETRY_PROMPT_UNAVAILABLE_CODE,
    });
    expect(readFailedChatTurn("source")?.promptId).toBe(
      sessions.sends[0]?.promptId
    );
  } finally {
    await source.restore();
  }
});

test("a reload after a turn cut off in its tool calls keeps the failure", async () => {
  const sessions = createHeldSessions();

  window.localStorage.setItem(
    "nakama:failed-chat-turn:source",
    JSON.stringify({
      error: "Chat timed out",
      promptId: "notes-prompt",
      text: "",
    })
  );

  const chat = await renderChatPage({
    initialEntry: "/chat/default/source",
    messagesFor: (id) => ({
      channel: "web",
      messages: id === "source" ? timedOutToolTurn("notes-prompt") : [],
    }),
  });

  try {
    await flush();

    expect(chat.page.messages.at(-1)).toMatchObject({
      content: "Chat timed out",
      failed: true,
    });

    await act(async () => {
      await chat.page.handleTryAgainMessage(chat.page.messages.at(-1)!);
    });
    await flush();

    expect(sessions.sends).toHaveLength(0);
    expect(chat.page.error).not.toBeNull();
    expect(chat.page.messages.at(-1)?.failed).toBe(true);
  } finally {
    clearFailedChatTurn("source");
    await chat.restore();
    sessions.restore();
  }
});

const cutOffReplyTurn = (promptId: string | undefined): ChatMessage[] => [
  {
    content: [
      { text: "Summarize the notes", type: "text" },
      {
        attachmentId: "att_1",
        filename: "notes.txt",
        mediaType: "text/plain",
        size: 5,
        type: "document_ref",
      },
    ],
    promptId,
    role: "user",
  },
  { content: "The notes say", role: "assistant" },
];

test.each([
  { sends: 2, serverError: true },
  { sends: 1, serverError: false },
])(
  "Retry after a reply cut off partway (server error: $serverError)",
  async ({ sends, serverError }) => {
    const { chat, sessions, source } = await renderSourceChat();

    try {
      let send!: Promise<void>;
      await act(async () => {
        send = chat.page.sendMessage("Summarize the notes", [NOTES_FILE]);
      });
      await flush();

      await act(async () => {
        sessions.sends[0]!.handlers?.onChunk("The notes say");

        if (serverError) {
          sessions.sends[0]!.handlers?.onError?.("Chat timed out");
        }

        sessions.sends[0]!.reply.reject(new Error("Chat timed out"));
        await send;
      });

      expect(readFailedChatTurn("source")?.failedOnServer).toBe(
        serverError || undefined
      );

      // The server saved the text that streamed before the turn ended.
      source.history = cutOffReplyTurn(sessions.sends[0]?.promptId);

      await act(async () => {
        void chat.page.handleTryAgainMessage(chat.page.messages.at(-1)!);
      });
      await flush();

      expect(sessions.sends).toHaveLength(sends);

      if (serverError) {
        expect(sessions.sends[1]?.message).toBe("Summarize the notes");
        expect(
          sessions.sends[1]?.documents.map((file) => file.filename)
        ).toEqual(["notes.txt"]);
        expect(sessions.sends[1]?.retryPromptId).toBeUndefined();
        expect(sessions.sends[1]?.promptId).not.toBe(
          sessions.sends[0]?.promptId
        );
      }
    } finally {
      await source.restore();
    }
  }
);

test.each([true, false])(
  "a reload after a reply cut off partway (server error: %p)",
  async (failedOnServer) => {
    const sessions = createHeldSessions();

    window.localStorage.setItem(
      "nakama:failed-chat-turn:source",
      JSON.stringify({
        error: "Chat timed out",
        failedOnServer,
        promptId: "notes-prompt",
        text: "Summarize the notes",
      })
    );

    const chat = await renderChatPage({
      initialEntry: "/chat/default/source",
      messagesFor: (id) => ({
        channel: "web",
        messages: id === "source" ? cutOffReplyTurn("notes-prompt") : [],
      }),
    });

    try {
      await flush();

      expect(
        chat.page.messages.map(({ content, failed, role }) => ({
          content,
          failed,
          role,
        }))
      ).toEqual([
        { content: "Summarize the notes", failed: undefined, role: "user" },
        { content: "The notes say", failed: undefined, role: "assistant" },
        ...(failedOnServer
          ? [
              {
                content: "Chat timed out",
                failed: true,
                role: "assistant" as const,
              },
            ]
          : []),
      ]);

      if (failedOnServer) {
        // History has no file bytes, and the saved prompt already has a reply.
        await act(async () => {
          await chat.page.handleTryAgainMessage(chat.page.messages.at(-1)!);
        });
        await flush();

        expect(sessions.sends).toHaveLength(0);
        expect(chat.page.error).not.toBeNull();
        expect(chat.page.messages.at(-1)?.failed).toBe(true);
      }
    } finally {
      clearFailedChatTurn("source");
      await chat.restore();
      sessions.restore();
    }
  }
);

test("a reply cut off after the user opens another chat keeps its failure", async () => {
  const { chat, sessions, source } = await renderSourceChat();

  try {
    let send!: Promise<void>;
    await act(async () => {
      send = chat.page.sendMessage("Summarize the notes", [NOTES_FILE]);
    });
    await flush();
    await chat.navigate("/chat/default/other");
    await flush();

    await act(async () => {
      sessions.sends[0]!.handlers?.onChunk("The notes say");
      sessions.sends[0]!.handlers?.onError?.("Chat timed out");
      sessions.sends[0]!.reply.reject(new Error("Chat timed out"));
      await send;
    });

    source.history = cutOffReplyTurn(sessions.sends[0]?.promptId);
    await chat.navigate("/chat/default/source");
    await flush();

    expect(chat.page.messages.at(-2)?.content).toBe("The notes say");
    expect(chat.page.messages.at(-1)).toMatchObject({
      content: "Chat timed out",
      failed: true,
    });
  } finally {
    await source.restore();
  }
});

/** Every reply stream the page opens, held open until its signal aborts. */
function holdReplyStreams() {
  const open: string[] = [];

  const streams: (PromiseWithResolvers<{ reconnected: boolean }> & {
    handlers?: StreamHandlers;
    id: string;
  })[] = [];

  const subscribe = spyOn(client, "subscribeSessionStream").mockImplementation(
    (id, handler, options) => {
      const end = Promise.withResolvers<{ reconnected: boolean }>();
      open.push(id);
      streams.push({
        ...end,
        handlers: handler instanceof Function ? undefined : handler,
        id,
      });

      options?.signal?.addEventListener("abort", () => {
        open.splice(open.indexOf(id), 1);
        end.reject(new DOMException("Aborted", "AbortError"));
      });

      return end.promise;
    }
  );

  return { open, restore: () => subscribe.mockRestore(), streams };
}

test("switching between running chats keeps one open stream for each", async () => {
  const streams = holdReplyStreams();

  const chat = await renderChatPage({
    activeTurn: true,
    initialEntry: "/chat/default/one",
    messagesFor: (id) => ({
      channel: "code",
      messages: [{ content: `task ${id}`, role: "user" }],
    }),
  });

  try {
    await flush();

    for (const id of ["two", "three", "one", "two", "three", "one"]) {
      await chat.navigate(`/chat/default/${id}`);
      await flush();

      expect(chat.page.messages[0]?.content).toBe(`task ${id}`);
    }

    expect(streams.open.toSorted()).toEqual(["one", "three", "two"]);
  } finally {
    await chat.restore();
    streams.restore();
  }
});

test("reopening a chat replaces the stream its message was sent on", async () => {
  const streams = holdReplyStreams();
  const { chat, sessions, source } = await renderSourceChat();

  try {
    let send!: Promise<void>;
    await act(async () => {
      send = chat.page.sendMessage("hello");
    });
    await flush();

    await chat.navigate("/chat/default/other");
    await flush();

    // Another chat being opened does not end the turn.
    expect(sessions.sends[0]?.signal?.aborted).toBe(false);

    const status = spyOn(client, "getSessionStatus").mockResolvedValue({
      active: true,
    });

    try {
      await chat.navigate("/chat/default/source");
      await act(async () => send);
      await flush();
    } finally {
      status.mockRestore();
    }

    expect(sessions.sends[0]?.signal?.aborted).toBe(true);
    expect(streams.open).toEqual(["source"]);
    expect(chat.page.busy).toBe(true);
    expect(readFailedChatTurn("source")).toBeNull();
  } finally {
    await source.restore();
    streams.restore();
  }
});

/** "hello" sent in the source chat, which was left, reopened and left again. */
async function leaveReopenedChat() {
  const streams = holdReplyStreams();
  const { chat, sessions, source } = await renderSourceChat();
  const status = spyOn(client, "getSessionStatus");
  status.mockResolvedValue({ active: false });

  let send!: Promise<void>;
  await act(async () => {
    send = chat.page.sendMessage("hello");
  });
  await flush();
  await chat.navigate("/chat/default/other");
  await flush();

  source.history = [{ content: "hello", role: "user" }];
  status.mockImplementation(async (id) => ({ active: id === "source" }));
  await chat.navigate("/chat/default/source");
  await act(async () => send);
  await flush();
  await chat.navigate("/chat/default/other");
  await flush();

  return {
    chat,
    restore: async () => {
      status.mockRestore();
      await source.restore();
      streams.restore();
    },
    sessions,
    stream: streams.streams.at(-1)!,
  };
}

test("a reply that fails after its chat was reopened and left keeps its failure", async () => {
  const { restore, stream } = await leaveReopenedChat();

  try {
    expect(stream.id).toBe("source");

    await act(async () => {
      stream.handlers?.onError?.("Chat timed out");
      stream.reject(new Error("Chat timed out"));
    });
    await flush();

    expect(readFailedChatTurn("source")).toMatchObject({
      error: "Chat timed out",
      text: "hello",
    });
  } finally {
    await restore();
  }
});

test("a turn followed by a new stream refreshes the lists when it ends", async () => {
  const { chat, restore, stream } = await leaveReopenedChat();

  try {
    chat.queryClient.setQueryData(["artifacts", "default"], []);

    const stale = () =>
      chat.queryClient.getQueryState(["artifacts", "default"])?.isInvalidated;

    expect(stale()).toBe(false);

    await act(async () => stream.resolve({ reconnected: true }));
    await flush();

    expect(stale()).toBe(true);
  } finally {
    await restore();
  }
});

test("a message the server takes clears the failure before it", async () => {
  const { chat, sessions, source } = await renderSourceChat();

  try {
    storeFailedChatTurn("source", { error: "Chat timed out", text: "hello" });
    let send!: Promise<void>;
    await act(async () => {
      send = chat.page.sendMessage("hello");
    });
    await flush();

    expect(readFailedChatTurn("source")).toBeNull();

    await act(async () => {
      sessions.sends[0]!.reply.resolve("reply");
      await send;
    });
  } finally {
    await source.restore();
  }
});

test("reopening a chat does not drop a message that waits behind a running turn", async () => {
  const streams = holdReplyStreams();
  const { chat, sessions, source } = await renderSourceChat();
  const status = spyOn(client, "getSessionStatus");
  sessions.server.busy = true;

  try {
    let send!: Promise<void>;
    await act(async () => {
      send = chat.page.sendMessage("hello");
    });
    await flush();
    await chat.navigate("/chat/default/other");
    await flush();

    status.mockResolvedValue({ active: true });
    await chat.navigate("/chat/default/source");
    await flush();

    expect(sessions.sends[0]?.signal?.aborted).toBe(false);

    await act(async () => {
      sessions.sends[0]!.reply.reject(
        new Error("A response is already in progress for this session.")
      );
      await send;
    });

    expect(readFailedChatTurn("source")?.text).toBe("hello");
  } finally {
    status.mockRestore();
    await source.restore();
    streams.restore();
  }
});

test("a turn that fails after the limit closed its stream shows its failure", async () => {
  const { chat, sessions, source } = await renderSourceChat();

  const status = spyOn(client, "getSessionStatus").mockResolvedValue({
    active: false,
  });

  try {
    const sends: Promise<void>[] = [];

    for (const id of ["source", "l1", "l2", "l3"]) {
      await chat.navigate(`/chat/default/${id}`);
      await flush();
      await act(async () => {
        sends.push(chat.page.sendMessage(`task ${id}`));
      });
      await flush();
    }

    await chat.navigate("/chat/default/other");
    await act(async () => sends[0]);
    await flush();

    expect(sessions.sends.map((entry) => entry.signal?.aborted)).toEqual([
      true,
      false,
      false,
      false,
    ]);
    expect(readFailedChatTurn("source")).toBeNull();

    source.history = [{ content: "task source", role: "user" }];
    status.mockResolvedValue({
      active: false,
      failure: { error: "Chat timed out" },
    });
    await chat.navigate("/chat/default/source");
    await flush();

    expect(chat.page.messages.at(-1)).toMatchObject({
      content: "Chat timed out",
      failed: true,
    });

    await act(async () => {
      for (const entry of sessions.sends) {
        entry.reply.resolve("reply");
      }

      await Promise.all(sends);
    });
  } finally {
    status.mockRestore();
    await source.restore();
  }
});

test("a preview stays open until the turn ends, not until its stream closes", async () => {
  const previousDesktop = window.nakamaDesktop;
  const commands: string[] = [];

  window.nakamaDesktop = {
    codeBrowser: async (action, id) => {
      commands.push(`${action} ${id}`);

      return null;
    },
    pickFolder: async () => null,
    showInFolder: async () => undefined,
  };

  const streams = holdReplyStreams();
  const sessions = createHeldSessions();

  const chat = await renderChatPage({
    initialEntry: "/chat/default/preview",
    messagesFor: () => ({ channel: "code", messages: [] }),
  });

  const status = spyOn(client, "getSessionStatus");

  try {
    await flush();
    let send!: Promise<void>;
    await act(async () => {
      send = chat.page.sendMessage("hello", [], {
        codeBrowserPreview: "http://127.0.0.1:3000",
      });
    });
    await flush();
    await chat.navigate("/chat/default/other");
    await flush();

    status.mockImplementation(async (id) => ({ active: id === "preview" }));
    await chat.navigate("/chat/default/preview");
    await act(async () => send);
    await flush();

    expect(sessions.sends[0]?.signal?.aborted).toBe(true);
    expect(streams.open).toEqual(["preview"]);
    expect(commands).toEqual(["open preview"]);

    await act(async () =>
      streams.streams.at(-1)!.resolve({ reconnected: true })
    );
    await flush();

    expect(commands).toEqual(["open preview", "close preview"]);
  } finally {
    status.mockRestore();
    await chat.restore();
    sessions.restore();
    streams.restore();
    window.nakamaDesktop = previousDesktop;
  }
});

test("many running chats leave connections free to load the next one", async () => {
  const streams = holdReplyStreams();

  const chat = await renderChatPage({
    activeTurn: true,
    initialEntry: "/chat/default/c0",
    messagesFor: () => ({ channel: "code", messages: [] }),
  });

  try {
    await flush();

    for (let index = 1; index < 10; index += 1) {
      await chat.navigate(`/chat/default/c${index}`);
      await flush();
    }

    // The open chat, and the three left most recently.
    expect(streams.open).toEqual(["c6", "c7", "c8", "c9"]);
  } finally {
    await chat.restore();
    streams.restore();
  }
});

test("a resumed reply cut off with a coded error keeps its failure on Retry", async () => {
  const sessions = createHeldSessions();
  let history = cutOffReplyTurn("notes-prompt").slice(0, 1);

  const subscribe = spyOn(client, "subscribeSessionStream").mockImplementation(
    async (_id, handler) => {
      if (!(handler instanceof Function)) {
        handler.onChunk("The notes say");
        handler.onError?.("Sign-in expired");
      }

      history = cutOffReplyTurn("notes-prompt");

      throw new NakamaApiError("Sign-in expired", 400, undefined, undefined, {
        code: "chatgpt_sign_in_expired",
      });
    }
  );

  const chat = await renderChatPage({
    activeTurn: true,
    initialEntry: "/chat/default/source",
    messagesFor: (id) => ({
      channel: "web",
      messages: id === "source" ? history : [],
    }),
  });

  try {
    await flush();

    expect(readFailedChatTurn("source")?.failedOnServer).toBe(true);

    // History has no file bytes, and the saved prompt already has a reply.
    await act(async () => {
      await chat.page.handleTryAgainMessage(chat.page.messages.at(-1)!);
    });
    await flush();

    expect(sessions.sends).toHaveLength(0);
    expect(chat.page.error).not.toBeNull();
    expect(chat.page.messages.at(-1)?.failed).toBe(true);
  } finally {
    clearFailedChatTurn("source");
    await chat.restore();
    subscribe.mockRestore();
    sessions.restore();
  }
});

test("Retry reports an error thrown after its send starts", async () => {
  const { chat, sessions, source } = await renderSourceChat();

  const storage = window.localStorage;

  try {
    let send!: Promise<void>;
    await act(async () => {
      send = chat.page.sendMessage("", [NOTES_FILE]);
    });
    await flush();

    await act(async () => {
      sessions.sends[0]!.reply.reject(
        new NakamaApiError("Chat timed out", 504)
      );
      await send;
    });

    source.history = timedOutToolTurn(sessions.sends[0]?.promptId).slice(0, 1);

    let retry!: Promise<void>;
    await act(async () => {
      retry = chat.page.handleTryAgainMessage(chat.page.messages.at(-1)!);
    });
    await flush();

    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        clear: () => storage.clear(),
        getItem: (key: string) => storage.getItem(key),
        key: (index: number) => storage.key(index),
        get length() {
          return storage.length;
        },
        removeItem: (key: string) => storage.removeItem(key),
        setItem: (key: string, value: string) => {
          if (key.startsWith("nakama:failed-chat-turn:")) {
            throw new Error("Storage is full");
          }

          storage.setItem(key, value);
        },
      },
    });

    await act(async () => {
      sessions.sends[1]!.reply.reject(
        new NakamaApiError("Chat timed out", 504)
      );
      await retry;
    });

    expect(chat.page.error).not.toBeNull();
  } finally {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: storage,
    });
    await source.restore();
  }
});

test.each([
  { acp: false, expected: undefined, saved: "gone::old-model" },
  {
    acp: false,
    expected: "or1::google/gemini-3.6-flash",
    saved: "or1::google/gemini-3.6-flash",
  },
  // An ACP agent picks its own model, so even a known pick is not sent.
  { acp: true, expected: undefined, saved: "or1::google/gemini-3.6-flash" },
])(
  "a new chat asks only for a saved model the workspace has (ACP: $acp, saved: $saved)",
  async ({ acp, expected, saved }) => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    const previousStorage = Object.getOwnPropertyDescriptor(
      globalThis,
      "localStorage"
    );

    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: window.localStorage,
    });
    window.localStorage.setItem(lastChatModelStorageKey("profileA"), saved);
    const previousProfile = useActiveChatProfileStore.getState();
    useActiveChatProfileStore.setState({
      orgId: "orgA",
      profileId: "profileA",
    });

    const profile = {
      acpAgent: acp ? { args: [], command: "agent" } : null,
      id: "profileA",
      name: "A",
    };

    const streamMocks: ReturnType<typeof spyOn>[] = [];

    const createSession = spyOn(client, "createSession").mockImplementation(
      async () => {
        const chat = client.createChatSession("created", "web");
        streamMocks.push(
          spyOn(chat, "sendStream").mockImplementation(async () => "reply")
        );

        return chat;
      }
    );

    const spies = [
      // SAFETY: These fixture fields cover the session view used by this test.
      spyOn(client, "getSessionMessages").mockResolvedValue({
        channel: "web",
        messageMeta: [],
        messages: [],
        model: null,
        questionnaire: null,
        todos: [],
      } as never),
      // SAFETY: The page reads only `active` from this session status fixture.
      spyOn(client, "getSessionStatus").mockResolvedValue({
        active: false,
      } as never),
      // SAFETY: The test does not use thinking settings.
      spyOn(client, "getThinkingSettings").mockResolvedValue({} as never),
      // SAFETY: The models query waits only for providerConfigured.
      spyOn(client, "health").mockResolvedValue({
        ok: true,
        providerConfigured: true,
      } as never),
      // SAFETY: The page reads only the model list and provider id here.
      spyOn(client, "getModels").mockResolvedValue({
        currentProviderId: "or1",
        models: [
          {
            id: "google/gemini-3.6-flash",
            name: "Gemini 3.6 Flash",
            provider: "openrouter",
            providerId: "or1",
          },
        ],
      } as never),
      spyOn(client, "getProfileAcpSettings").mockResolvedValue({
        settings: [],
      }),
      // SAFETY: The test reads only profile id and skills from this fixture.
      spyOn(client, "getProfile").mockResolvedValue({
        profile: { id: "profileA", skills: [] },
      } as never),
      // SAFETY: The page reads only profile id, name and agent here.
      spyOn(client, "listProfiles").mockResolvedValue({
        profiles: [profile],
      } as never),
    ];

    const container = document.createElement("div");
    const root = createRoot(container);
    let page!: ChatPageState;

    function Probe() {
      page = useChatPage();

      return null;
    }

    // Until the model list loads, the page keeps a pick it cannot check yet.
    const loaded = () =>
      page.activeProfile?.id === "profileA" &&
      (acp || page.providerModelGroups.length > 0);

    try {
      await act(async () =>
        root.render(
          <MemoryRouter initialEntries={["/chat?new=1&profile=profileA"]}>
            <QueryClientProvider client={queryClient}>
              <AuthContext.Provider
                value={
                  /* SAFETY: The test supplies every auth value read by this page. */
                  {
                    activeOrg: { id: "orgA", name: "orgA" },
                    isAuthenticated: true,
                    isLoading: false,
                    user: { activeOrgId: "orgA", id: "user", orgId: "orgA" },
                  } as never
                }
              >
                <AppProvider>
                  <Routes>
                    <Route
                      element={<Probe />}
                      path="/chat/:profileId?/:sessionId?"
                    />
                  </Routes>
                </AppProvider>
              </AuthContext.Provider>
            </QueryClientProvider>
          </MemoryRouter>
        )
      );

      for (let tries = 0; tries < 400 && !loaded(); tries++) {
        await act(() => Bun.sleep(10));
      }

      expect(loaded()).toBe(true);

      await act(async () => page.sendMessage("hello"));

      expect(createSession).toHaveBeenCalledTimes(1);
      expect(createSession.mock.calls[0]?.[1]?.model).toBe(expected);
    } finally {
      await act(async () => root.unmount());
      createSession.mockRestore();

      for (const spy of [...spies, ...streamMocks]) {
        spy.mockRestore();
      }

      queryClient.clear();
      useActiveChatProfileStore.setState(previousProfile);
      window.localStorage.clear();

      if (previousStorage) {
        Object.defineProperty(globalThis, "localStorage", previousStorage);
      } else {
        Reflect.deleteProperty(globalThis, "localStorage");
      }
    }
  }
);

test("text sent at a waiting call answers it, and goes in the queue when the answer fails", async () => {
  const sessions = createHeldSessions();

  const answer = spyOn(client, "answerPermission").mockResolvedValue();

  const chat = await renderChatPage({
    initialEntry: "/chat/default/source",
    messagesFor: () => ({ channel: "code", messages: [] }),
  });

  try {
    let send!: Promise<void>;
    await act(async () => {
      send = chat.page.submitComposer("fix it", []);
    });
    await flush();

    const waitForUser = (id: string) =>
      act(async () => {
        sessions.sends[0]!.handlers?.onPermissionUpdated?.({
          always: "git push",
          command: "git push",
          id,
          kind: "command",
        });
      });

    await waitForUser("req-1");
    expect(chat.page.permissionRequest?.id).toBe("req-1");

    await act(async () => chat.page.submitComposer("run the tests first", []));
    expect(answer.mock.calls).toEqual([
      [
        "source",
        {
          decision: "deny",
          message: "run the tests first",
          requestId: "req-1",
        },
      ],
    ]);
    expect(chat.page.queuedMessages).toEqual([]);

    await waitForUser("req-2");
    answer.mockRejectedValue(new Error("offline"));
    await act(async () => chat.page.submitComposer("stop there", []));

    expect(chat.page.queuedMessages.map((item) => item.text)).toEqual([
      "stop there",
    ]);
    expect(chat.page.error).toBe("offline");

    // The turn ends with no word that the wait is over, as after a stop.
    await act(async () => {
      chat.page.removeQueuedMessage(chat.page.queuedMessages[0]!.id);
      sessions.sends[0]!.reply.resolve("reply");
      await send;
    });
    expect(chat.page.permissionRequest).toBeNull();
  } finally {
    answer.mockRestore();
    await chat.restore();
    sessions.restore();
  }
});

test("a permission mode the server refuses goes back to the last one", async () => {
  const update = spyOn(client, "updateSession").mockRejectedValue(
    new Error("refused")
  );

  const chat = await renderChatPage({
    initialEntry: "/chat/default/source",
    messagesFor: () => ({
      channel: "code",
      messages: [],
      permissionMode: "ask",
    }),
  });

  try {
    await flush();
    expect(chat.page.permission.mode).toBe("ask");

    await act(async () => chat.page.permission.onChange("full"));

    expect(update).toHaveBeenCalledWith("source", { permissionMode: "full" });
    expect(chat.page.permission.mode).toBe("ask");
    expect(chat.page.error).toBe("refused");
  } finally {
    update.mockRestore();
    await chat.restore();
  }
});

const BUILD_REVIEW: SessionPlanReview = {
  approvedPromptId: null,
  mode: "build",
  ready: false,
  revision: 0,
};

test("/plan with a task sends a plan turn, and a queued one stays a plan turn", async () => {
  const sessions = createHeldSessions();

  const chat = await renderChatPage({
    initialEntry: "/chat/default/source",
    messagesFor: () => ({
      channel: "code",
      messages: [],
      planReview: BUILD_REVIEW,
    }),
  });

  try {
    await act(async () => {
      expect(chat.page.startPlan("fix the login", [])).toBe(true);
    });
    await flush();

    expect(sessions.sends[0]).toMatchObject({
      message: "fix the login",
      planMode: true,
    });
    // The chip shows during the turn, before the page reads the mode back.
    expect(chat.page.planMode).toBe(true);

    await act(async () => {
      expect(chat.page.startPlan("", [])).toBe(false);
      chat.page.startPlan("then the logout", []);
    });
    expect(sessions.sends).toHaveLength(1);

    await act(async () => sessions.sends[0]!.reply.resolve("reply"));
    await flush();

    expect(sessions.sends[1]).toMatchObject({
      message: "then the logout",
      planMode: true,
    });
    await act(async () => sessions.sends[1]!.reply.resolve("reply"));
  } finally {
    await chat.restore();
    sessions.restore();
  }
});

test("a bare /plan turns plan mode on and sends nothing", async () => {
  const sessions = createHeldSessions();

  const enterMode = spyOn(client, "enterSessionPlanMode").mockResolvedValue({
    ...BUILD_REVIEW,
    mode: "plan",
  });

  const chat = await renderChatPage({
    initialEntry: "/chat/default/source",
    messagesFor: () => ({
      channel: "code",
      messages: [],
      planReview: BUILD_REVIEW,
    }),
  });

  try {
    await act(async () => {
      expect(chat.page.startPlan("", [])).toBe(true);
    });

    expect(enterMode).toHaveBeenCalledWith("source");
    expect(chat.page.planMode).toBe(true);
    expect(sessions.sends).toHaveLength(0);
  } finally {
    await chat.restore();
    sessions.restore();
    enterMode.mockRestore();
  }
});

test("Try again on a failed /plan plans again, though the server never got it", async () => {
  const sessions = createHeldSessions();

  const chat = await renderChatPage({
    initialEntry: "/chat/default/source",
    messagesFor: () => ({
      channel: "code",
      messages: [],
      planReview: BUILD_REVIEW,
    }),
  });

  try {
    await act(async () => {
      chat.page.startPlan("fix the login", []);
    });
    await flush();
    await act(async () =>
      sessions.sends[0]!.reply.reject(new Error("offline"))
    );
    await flush();

    // The server is still in build mode, and the page says so.
    expect(chat.page.planMode).toBe(false);

    const failed = chat.page.messages.find((message) => message.failed);
    await act(async () => {
      void chat.page.handleTryAgainMessage(failed!);
    });
    await flush();

    expect(sessions.sends[1]).toMatchObject({
      message: "fix the login",
      planMode: true,
    });
    await act(async () => sessions.sends[1]!.reply.resolve("reply"));
  } finally {
    clearFailedChatTurn("source");
    await chat.restore();
    sessions.restore();
  }
});

test("approving a plan leaves plan mode at once, and a failed approval restores it", async () => {
  const sessions = createHeldSessions();

  const chat = await renderChatPage({
    initialEntry: "/chat/default/source",
    messagesFor: () => ({
      channel: "code",
      messages: [],
      planReview: { ...BUILD_REVIEW, mode: "plan", ready: true, revision: 1 },
    }),
  });

  try {
    await flush();
    expect(chat.page.planMode).toBe(true);

    await act(async () => chat.page.approveAgentPlan(1));
    await flush();

    expect(sessions.sends).toHaveLength(1);
    expect(chat.page.planMode).toBe(false);

    await act(async () =>
      sessions.sends[0]!.reply.reject(new Error("offline"))
    );
    await flush();

    // The server never got the approval, so the plan still waits for one.
    expect(chat.page.planMode).toBe(true);
    expect(chat.page.planReview?.ready).toBe(true);
  } finally {
    clearFailedChatTurn("source");
    await chat.restore();
    sessions.restore();
  }
});
