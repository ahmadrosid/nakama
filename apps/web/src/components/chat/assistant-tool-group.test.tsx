import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { CHATGPT_SIGN_IN_EXPIRED_CODE } from "@nakama/core/api-error";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { ChatAttachmentPanelProvider } from "@/context/chat-attachment-panel-context";
import { ThemeProvider } from "@/context/theme-context";
import { useChatAttachmentPanel } from "@/context/use-chat-attachment-panel";
import type { ChatListItem } from "@/lib/chat-history";
import { client } from "@/lib/client";
import { AssistantTurnSegmentView } from "./assistant-tool-group";
import { SubAgentsButton } from "./sub-agent-panel";

const spies: { mockRestore: () => void }[] = [];

afterEach(() => {
  for (const spy of spies.splice(0)) {
    spy.mockRestore();
  }
});

async function waitForText(container: HTMLElement, text: string) {
  for (let i = 0; i < 400 && !container.textContent?.includes(text); i++) {
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
  }
}

function clickButton(container: HTMLElement, text: string) {
  const button = [...container.querySelectorAll("button")].findLast((item) =>
    item.textContent?.includes(text)
  );

  if (!button) {
    throw new Error(`no button with ${text}`);
  }

  act(() => button.click());
}

const subAgent = (
  id: string,
  task: string,
  extra: Partial<ChatListItem> = {}
): ChatListItem => ({
  content: "",
  id,
  role: "tool",
  tool: "sub_agent",
  toolInput: { task },
  toolResult: {
    output: `${task} done.`,
    status: "success",
    summary: `${task} done.`,
  },
  toolStatus: "done",
  ...extra,
});

/** Like the chat page: it re-renders on each panel change and builds new message objects. */
function PanelAwareTurn({ tools }: { tools: ChatListItem[] }) {
  useChatAttachmentPanel();

  return (
    <AssistantTurnSegmentView
      profileId="p1"
      segment={{
        active: false,
        kind: "work",
        tools: tools.map((tool) => ({ ...tool })),
      }}
    />
  );
}

function renderSubAgents(tools: ChatListItem[]) {
  const container = document.createElement("div");
  const root = createRoot(container);

  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <ThemeProvider>
          <MemoryRouter>
            <ChatAttachmentPanelProvider>
              <PanelAwareTurn tools={tools} />
            </ChatAttachmentPanelProvider>
          </MemoryRouter>
        </ThemeProvider>
      </QueryClientProvider>
    )
  );

  return { container, root };
}

test("sub_agent calls in a row read as one line that opens each agent in the Agents panel", async () => {
  const statusSpy = spyOn(client, "getSessionStatus").mockResolvedValue({
    active: false,
  });

  const messagesSpy = spyOn(client, "getSessionMessages").mockResolvedValue({
    channel: "web",
    messageMeta: [],
    messages: [
      {
        content: "",
        role: "assistant",
        toolCalls: [
          {
            arguments: { path: "apps/platform/whatsapp/connect.ts" },
            id: "c1",
            name: "read_file",
          },
        ],
      },
    ],
    model: null,
    questionnaire: null,
    todos: [],
  });

  spies.push(statusSpy, messagesSpy);

  const { container, root } = renderSubAgents([
    subAgent("a1", "Find the retry loop"),
    subAgent("a2", "Research pricing", {
      toolInput: { background: true, task: "Research pricing" },
      toolResult: {
        output: "Started in a new chat.",
        sessionId: "child-1",
        status: "success",
        summary: "Started in a new chat.",
      },
    }),
    subAgent("a3", "Write tests"),
  ]);

  try {
    // Open the panel from the line.
    expect(container.textContent).toContain("3 subagents");
    expect(container.textContent).not.toContain("Open chat");
    clickButton(container, "3 subagents");

    // Open one agent from the list.
    clickButton(container, "Research pricing");
    await waitForText(container, "connect.ts");

    const link = container.querySelector<HTMLAnchorElement>(
      'a[href="/chat/p1/child-1"]'
    );

    expect(link?.textContent).toContain("Open chat");
    expect(statusSpy).toHaveBeenCalledWith("child-1");
    expect(messagesSpy.mock.calls[0]?.[0]).toBe("child-1");
    expect(container.textContent).toContain("Finished");

    // Go back to the list.
    clickButton(container, "All agents");
    expect(container.textContent).toContain("Write tests");
    expect(container.querySelector('a[href="/chat/p1/child-1"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});

test("a sub_agent's reply shows as formatted markdown in the Agents panel", async () => {
  const messagesSpy = spyOn(client, "getSessionMessages").mockResolvedValue({
    channel: "web",
    messageMeta: [],
    messages: [],
    model: null,
    questionnaire: null,
    todos: [],
  });

  spies.push(messagesSpy);

  const reply = "Added it:\n\n```js\nexport const one = 1;\n```";

  const { container, root } = renderSubAgents([
    subAgent("a1", "Add a constant", {
      toolResult: {
        output: reply,
        sessionId: "child-1",
        status: "success",
        summary: reply,
      },
    }),
  ]);

  try {
    clickButton(container, "Add a constant");

    for (let i = 0; i < 400 && !container.querySelector("pre code"); i++) {
      await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    }

    // The code block is a code element, not text with its fence marks.
    expect(container.querySelector("pre code")).not.toBeNull();
    expect(container.textContent?.includes("```")).toBe(false);
  } finally {
    await act(async () => root.unmount());
  }
});

test("a desktop code chat's Agents button lists every sub_agent call of the chat", async () => {
  const savedAgent = Object.getOwnPropertyDescriptor(globalThis, "navigator");

  process.env.VITE_CODE_MODE = "1";
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { ...navigator, userAgent: "Mozilla/5.0 Electron/45.0.0" },
  });

  const messages: ChatListItem[] = [
    subAgent("a1", "Find the retry loop"),
    { content: "", id: "r1", role: "tool", tool: "read_file" },
    { content: "Next step.", id: "m1", role: "assistant" },
    subAgent("a2", "Write tests"),
  ];

  const container = document.createElement("div");
  const root = createRoot(container);

  const render = (channel: "code" | "web") =>
    act(() =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter>
            <ChatAttachmentPanelProvider>
              <SubAgentsButton
                channel={channel}
                messages={messages}
                profileId="p1"
              />
            </ChatAttachmentPanelProvider>
          </MemoryRouter>
        </QueryClientProvider>
      )
    );

  try {
    render("web");
    expect(container.querySelector('[aria-label^="Agents"]')).toBeNull();

    render("code");

    const button = container.querySelector<HTMLButtonElement>(
      '[aria-label="Agents (2)"]'
    );

    expect(button).not.toBeNull();
    act(() => button?.click());
    // The panel lists both calls, and not the other tool.
    expect(container.querySelectorAll("li")).toHaveLength(2);
    expect(button?.getAttribute("aria-pressed")).toBe("true");
  } finally {
    await act(async () => root.unmount());
    delete process.env.VITE_CODE_MODE;

    if (savedAgent) {
      Object.defineProperty(globalThis, "navigator", savedAgent);
    }
  }
});

test("a running sub_agent with a chat can be stopped from the Agents panel", async () => {
  const stopSpy = spyOn(client, "stopSessionTurn").mockResolvedValue();

  const messagesSpy = spyOn(client, "getSessionMessages").mockResolvedValue({
    channel: "web",
    messageMeta: [],
    messages: [],
    model: null,
    questionnaire: null,
    todos: [],
  });

  spies.push(stopSpy, messagesSpy);

  const { container, root } = renderSubAgents([
    subAgent("a1", "Write tests", {
      subAgentActivity: "Running bun test",
      subAgentSessionId: "child-2",
      toolResult: undefined,
      toolStatus: "running",
    }),
  ]);

  try {
    clickButton(container, "Write tests");
    clickButton(container, "Stop");
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)));

    expect(stopSpy).toHaveBeenCalledWith("child-2");
  } finally {
    await act(async () => root.unmount());
  }
});

test("shell steps read without their cd prefix, and the running step names its command", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);

  const bash = (
    id: string,
    command: string,
    toolStatus: "done" | "running" = "done"
  ): ChatListItem => ({
    content: "",
    id,
    role: "tool",
    tool: "bash",
    toolInput: { command },
    toolResult: toolStatus === "done" ? { output: "ok" } : undefined,
    toolStatus,
  });

  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter>
            <AssistantTurnSegmentView
              segment={{
                active: true,
                kind: "work",
                tools: [
                  bash("b1", "cd /Users/ada/code/scratch && ls -la"),
                  bash(
                    "b2",
                    "cd /Users/ada/code/scratch/EPLTable && cat > EPLTableApp.swift <<'EOF'\nimport SwiftUI\nEOF"
                  ),
                  bash(
                    "b3",
                    'cd "/Users/ada/my code" && xcodebuild',
                    "running"
                  ),
                ],
              }}
            />
          </MemoryRouter>
        </QueryClientProvider>
      )
    );

    const buttons = [...container.querySelectorAll("button")].map(
      (b) => b.textContent
    );

    expect(buttons.filter((label) => label?.includes("cd "))).toEqual([]);
    expect(buttons).toContain("Wrote EPLTableApp.swift");
    expect(buttons).toContain("Ran xcodebuild");
    expect(
      container.querySelector('[aria-label="Toggle activity"]')?.textContent
    ).toStartWith("Running xcodebuild· 3 steps");
  } finally {
    act(() => root.unmount());
  }
});

test.each<{ command: string; shown: string[] }>([
  {
    command: "git status\ngit push -u origin HEAD",
    shown: ["git status\ngit push -u origin HEAD", "ok"],
  },
  // A narrow window can cut any command in the header.
  { command: "ls -la", shown: ["ls -la", "ok"] },
])(
  "a finished lone shell step shows $shown when expanded",
  async ({ command, shown }) => {
    const container = document.createElement("div");
    const root = createRoot(container);

    try {
      await act(async () =>
        root.render(
          <QueryClientProvider client={new QueryClient()}>
            <MemoryRouter>
              <AssistantTurnSegmentView
                segment={{
                  active: false,
                  kind: "work",
                  tools: [
                    {
                      content: "",
                      id: "b1",
                      role: "tool",
                      tool: "bash",
                      toolInput: { command },
                      toolResult: { exitCode: 0, stdout: "ok" },
                      toolStatus: "done",
                    },
                  ],
                }}
              />
            </MemoryRouter>
          </QueryClientProvider>
        )
      );

      expect(
        [...container.querySelectorAll("pre")].map((pre) => pre.textContent)
      ).toEqual(shown);
    } finally {
      act(() => root.unmount());
    }
  }
);

test("a lone shell step shows three output lines until its rest is opened", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);

  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter>
            <AssistantTurnSegmentView
              segment={{
                active: false,
                kind: "work",
                tools: [
                  {
                    content: "",
                    id: "b1",
                    role: "tool",
                    tool: "bash",
                    toolInput: { command: "git log" },
                    toolResult: { exitCode: 0, stdout: "a\nb\nc\nd\ne" },
                    toolStatus: "done",
                  },
                ],
              }}
            />
          </MemoryRouter>
        </QueryClientProvider>
      )
    );

    const outputs = () =>
      [...container.querySelectorAll("pre")].map((pre) => pre.textContent);

    expect(outputs()).toEqual(["git log", "a\nb\nc"]);

    clickButton(container, "+2");

    expect(outputs()).toEqual(["git log", "a\nb\nc\nd\ne"]);
  } finally {
    act(() => root.unmount());
  }
});

test("a failed reply shows its error without opening Details", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);

  // SAFETY: the failed-reply card reads only `user` from auth.
  const auth = { user: {} } as AuthContextValue;

  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <AuthContext.Provider value={auth}>
            <MemoryRouter>
              <AssistantTurnSegmentView
                modelLabel="deepseek/deepseek-v4.1-flash"
                profileId="p1"
                segment={{
                  kind: "text",
                  message: {
                    content: "At most 5 images per message.",
                    failed: true,
                    id: "failed",
                    role: "assistant",
                  },
                }}
              />
            </MemoryRouter>
          </AuthContext.Provider>
        </QueryClientProvider>
      )
    );

    const details = container.querySelector("button[aria-expanded]");

    expect(details?.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector("dl")).not.toBeNull();
  } finally {
    act(() => root.unmount());
  }
});

async function renderExpiredSignIn(
  isPlatformAdmin: boolean,
  onRetryMessage: () => void,
  retryDisabled = false
) {
  const container = document.createElement("div");
  const root = createRoot(container);

  // SAFETY: the failed-reply card reads only `user` from auth.
  const auth = { user: { isPlatformAdmin } } as AuthContextValue;

  await act(async () =>
    root.render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <AuthContext.Provider value={auth}>
          <MemoryRouter>
            <AssistantTurnSegmentView
              onRetryMessage={onRetryMessage}
              retryDisabled={retryDisabled}
              segment={{
                kind: "text",
                message: {
                  content: "ChatGPT sign-in expired.",
                  failed: true,
                  failedCode: CHATGPT_SIGN_IN_EXPIRED_CODE,
                  id: "failed",
                  role: "assistant",
                },
              }}
            />
          </MemoryRouter>
        </AuthContext.Provider>
      </QueryClientProvider>
    )
  );

  return { container, root };
}

function findButton(scope: ParentNode, label: string) {
  return [...scope.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === label
  );
}

async function waitFor(done: () => boolean) {
  for (let i = 0; i < 400 && !done(); i++) {
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
  }
}

const oauth = {
  accessToken: "access",
  accountId: "account",
  expiresAt: "2030-01-01T00:00:00.000Z",
  refreshToken: "refresh",
};

function chatgptProviders(ids: string[]) {
  // SAFETY: the reconnect button reads only `id`, `type` and `hasApiKey`.
  return {
    defaultProviderId: ids[0] ?? null,
    providers: ids.map((id) => ({ hasApiKey: true, id, type: "chatgpt" })),
  } as Awaited<ReturnType<typeof client.listProviders>>;
}

/** Signs in through the dialog; resolves when the provider update is sent. */
async function reconnectFromChat(retryDisabled: boolean) {
  // SAFETY: the mutation does not read the update response.
  const updated = {} as Awaited<ReturnType<typeof client.updateProvider>>;
  const updateSpy = spyOn(client, "updateProvider").mockResolvedValue(updated);

  spies.push(
    spyOn(client, "listProviders").mockResolvedValue(
      chatgptProviders(["prov_1"])
    ),
    spyOn(client, "startChatgptOAuthDevice").mockResolvedValue({
      intervalSeconds: 1,
      sessionId: "device_1",
      userCode: "ABCD-1234",
      verificationUri: "https://auth.openai.com/codex/device",
    }),
    spyOn(client, "completeChatgptOAuthDevice").mockResolvedValue({
      chatgptOAuth: oauth,
      models: [],
    }),
    updateSpy,
    spyOn(window, "open").mockReturnValue(null)
  );

  const onRetry = mock(() => undefined);

  const { container, root } = await renderExpiredSignIn(
    true,
    onRetry,
    retryDisabled
  );

  const enabledReconnect = () => {
    const button = findButton(container, "Reconnect ChatGPT");

    return button && !button.disabled ? button : undefined;
  };

  await waitFor(() => Boolean(enabledReconnect()));
  await act(async () => enabledReconnect()?.click());
  await act(async () => findButton(document.body, "Reconnect")?.click());
  // The dialog closes in the same step that starts the retry, if any.
  await waitFor(() => !findButton(document.body, "Cancel"));

  return { onRetry, root, updateSpy };
}

test.each([
  ["then retries the turn", false, 1],
  ["and does not retry while retry is disabled", true, 0],
])(
  "a platform admin reconnects ChatGPT from an expired sign-in, %s",
  async (_name, retryDisabled, retries) => {
    const { onRetry, root, updateSpy } = await reconnectFromChat(retryDisabled);

    try {
      expect(updateSpy).toHaveBeenCalledWith("prov_1", { chatgptOAuth: oauth });
      expect(onRetry).toHaveBeenCalledTimes(retries);
    } finally {
      await act(async () => root.unmount());
    }
  }
);

test.each([
  [
    "two ChatGPT providers",
    () => Promise.resolve(chatgptProviders(["a", "b"])),
  ],
  ["a provider list that fails", () => Promise.reject(new Error("offline"))],
])(
  "with %s, reconnect sends the admin to provider settings",
  async (_name, list) => {
    const startSpy = spyOn(client, "startChatgptOAuthDevice");

    spies.push(
      spyOn(client, "listProviders").mockImplementation(list),
      startSpy
    );

    const { container, root } = await renderExpiredSignIn(
      true,
      () => undefined
    );

    const settingsLink = () =>
      container.querySelector<HTMLAnchorElement>(
        'a[href="/settings/providers"]'
      );

    try {
      await waitFor(() => Boolean(settingsLink()));

      expect(settingsLink()?.textContent).toContain("Reconnect ChatGPT");
      expect(startSpy).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
    }
  }
);

test("a member gets no reconnect button on an expired sign-in", async () => {
  const listSpy = spyOn(client, "listProviders");

  spies.push(listSpy);

  const { container, root } = await renderExpiredSignIn(false, () => undefined);

  try {
    expect(findButton(container, "Retry")).toBeDefined();
    expect(findButton(container, "Reconnect ChatGPT")).toBeUndefined();
    expect(listSpy).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});
