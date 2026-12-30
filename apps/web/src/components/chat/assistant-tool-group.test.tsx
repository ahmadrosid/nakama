import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { PROVIDER_UNAVAILABLE_CODE } from "@nakama/core/api-error";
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
import {
  AssistantTurnSegmentView,
  FailedTurnCard,
} from "./assistant-tool-group";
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

test("shell steps read without their cd prefix, and the running line leaves the command to the open list", async () => {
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

    const header = container.querySelector(
      '[aria-label="Toggle activity"]'
    )?.textContent;

    expect(header).toContain("3 steps");
    expect(header).not.toContain("xcodebuild");
  } finally {
    act(() => root.unmount());
  }
});

test("a running shell step that writes a file names the file, not the rest of the command", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);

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
                  {
                    content: "",
                    id: "b1",
                    role: "tool",
                    tool: "bash",
                    toolInput: {
                      command:
                        "cat > App.swift <<'EOF'\nimport SwiftUI\nEOF\nxcodebuild",
                    },
                    toolStatus: "running",
                  },
                ],
              }}
            />
          </MemoryRouter>
        </QueryClientProvider>
      )
    );

    const header = container.querySelector(
      '[aria-label="Toggle activity"]'
    )?.textContent;

    expect(header).toContain("App.swift");
    expect(header).not.toContain("xcodebuild");
  } finally {
    act(() => root.unmount());
  }
});

test.each<{
  command: string;
  more?: string[];
  result?: { exitCode: number; stdout: string };
  shown: string[];
}>([
  {
    command: "git status\ngit push -u origin HEAD",
    shown: ["git status\ngit push -u origin HEAD", "ok"],
  },
  // A narrow window can cut any command in the header.
  { command: "ls -la", shown: ["ls -la", "ok"] },
  // A long output shows 3 lines, then all of it on request.
  {
    command: "seq 6",
    more: ["seq 6", "1\n2\n3\n4\n5\n6"],
    result: { exitCode: 0, stdout: "1\n2\n3\n4\n5\n6" },
    shown: ["seq 6", "1\n2\n3"],
  },
  // A failed step keeps its last lines in view.
  {
    command: "seq 6",
    result: { exitCode: 1, stdout: "1\n2\n3\n4\n5\n6" },
    shown: ["seq 6", "1\n2\n3\n4\n5\n6\n\n[exit code 1]"],
  },
])(
  "a finished lone shell step shows $shown when expanded",
  async ({ command, more, result = { exitCode: 0, stdout: "ok" }, shown }) => {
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
                      toolResult: result,
                      toolStatus: "done",
                    },
                  ],
                }}
              />
            </MemoryRouter>
          </QueryClientProvider>
        )
      );

      const pres = () =>
        [...container.querySelectorAll("pre")].map((pre) => pre.textContent);

      expect(pres()).toEqual(shown);

      if (more) {
        clickButton(container, "+3 lines");
        expect(pres()).toEqual(more);
      }

      // The command is one line until the reader opens it.
      const commandButton = container.querySelector<HTMLElement>(
        '[aria-label="Toggle command"]'
      );

      // Without a layout, only a second line keeps a command from fitting.
      expect(commandButton?.getAttribute("aria-expanded")).toBe(
        command.includes("\n") ? "false" : undefined
      );

      if (commandButton) {
        act(() => commandButton.click());
        expect(commandButton.getAttribute("aria-expanded")).toBe("true");
      }

      // Text inside a button cannot be selected.
      expect(container.querySelector("button pre, pre button")).toBeNull();

      // Tab must not reach the controls of a closed step.
      const header = container.querySelector<HTMLElement>(
        '[aria-label="Toggle activity"]'
      );

      const detail = container.querySelector("pre");

      expect(detail?.closest("[inert]")).not.toBeNull();
      act(() => header?.click());
      expect(detail?.closest("[inert]")).toBeNull();
    } finally {
      act(() => root.unmount());
    }
  }
);

test("a one-line command gets a toggle only when the row cuts it", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const prePrototype = Object.getPrototypeOf(document.createElement("pre"));
  let scrollWidth = 0;

  // Shadows the inherited getter, so a delete restores it.
  Object.defineProperty(prePrototype, "scrollWidth", {
    configurable: true,
    get: () => scrollWidth,
  });

  spies.push({
    mockRestore: () => {
      Reflect.deleteProperty(prePrototype, "scrollWidth");
    },
  });

  const toggle = () =>
    container.querySelector<HTMLElement>('[aria-label="Toggle command"]');

  const render = (command: string) =>
    act(async () =>
      root.render(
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
      )
    );

  try {
    await render("ls -la");
    expect(toggle()).toBeNull();

    scrollWidth = 500;
    await render("ls -la apps/web/src/components/chat");
    expect(toggle()?.getAttribute("aria-expanded")).toBe("false");

    // An open command wraps, so it must keep the control that closes it.
    scrollWidth = 0;
    act(() => toggle()?.click());
    expect(toggle()?.getAttribute("aria-expanded")).toBe("true");
  } finally {
    act(() => root.unmount());
  }
});

test("a failed reply shows its error and model above the composer, not in the chat", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);

  // SAFETY: the failed-turn card reads only `user` from auth.
  const auth = { user: {} } as AuthContextValue;

  const message: ChatListItem = {
    content: "At most 5 images per message.",
    failed: true,
    id: "failed",
    role: "assistant",
  };

  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <AuthContext.Provider value={auth}>
            <MemoryRouter>
              <main>
                <AssistantTurnSegmentView segment={{ kind: "text", message }} />
              </main>
              <FailedTurnCard
                disabled={false}
                message={message}
                modelLabel="DeepSeek V4.1 Flash"
                onRetry={() => undefined}
                switchModel={null}
              />
            </MemoryRouter>
          </AuthContext.Provider>
        </QueryClientProvider>
      )
    );

    const card = container.querySelector('[role="alert"]')?.textContent;

    expect(card).toContain("DeepSeek V4.1 Flash");
    expect(card).toContain(message.content);
    expect(container.querySelector("main")?.textContent).not.toContain(
      message.content
    );
  } finally {
    act(() => root.unmount());
  }
});

test("an unavailable provider keeps its technical error under Details", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const error = "Netra Runtime sent nothing for 120s.";
  const onRetry = mock(() => undefined);

  // SAFETY: the failed-turn card reads only `user` from auth.
  const auth = { user: {} } as AuthContextValue;

  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <AuthContext.Provider value={auth}>
            <MemoryRouter>
              <FailedTurnCard
                disabled={false}
                message={{
                  content: error,
                  failed: true,
                  failedCode: PROVIDER_UNAVAILABLE_CODE,
                  id: "failed",
                  role: "assistant",
                }}
                modelLabel="DeepSeek V4.1 Flash"
                onRetry={onRetry}
                switchModel={null}
              />
            </MemoryRouter>
          </AuthContext.Provider>
        </QueryClientProvider>
      )
    );

    const details = container.querySelector("details");

    expect(details?.open).toBe(false);
    expect(details?.textContent).toContain(error);
    details?.remove();
    expect(container.textContent).not.toContain(error);

    await act(async () => container.querySelector("button")?.click());
    expect(onRetry).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
  }
});
