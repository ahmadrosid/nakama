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
import { useChatAttachmentPanel } from "@/context/use-chat-attachment-panel";
import type { ChatListItem } from "@/lib/chat-history";
import { client } from "@/lib/client";
import { AssistantTurnSegmentView } from "./assistant-tool-group";

const spies: { mockRestore: () => void }[] = [];

afterEach(() => {
  for (const spy of spies.splice(0)) {
    spy.mockRestore();
  }
});

async function waitForText(container: HTMLElement, text: string) {
  for (let i = 0; i < 20 && !container.textContent?.includes(text); i++) {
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
        <MemoryRouter>
          <ChatAttachmentPanelProvider>
            <PanelAwareTurn tools={tools} />
          </ChatAttachmentPanelProvider>
        </MemoryRouter>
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

test("searches of one tool in a row collapse into one row", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);

  const search = (tool: string, id: string, query: string) => ({
    content: "",
    id,
    role: "tool" as const,
    tool,
    toolInput: { query },
    toolResult: { output: "ok" },
    toolStatus: "done" as const,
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
                  search("web_search", "s1", "citilink check-in"),
                  search("web_search", "s2", "citilink baggage"),
                  search("search_files", "f1", "TODO"),
                  search("search_files", "f2", "FIXME"),
                  search("ripgrep", "g1", "useState"),
                  search("ripgrep", "g2", "useEffect"),
                  search("knowledge_base_search", "k1", "refund policy"),
                  search("knowledge_base_search", "k2", "baggage policy"),
                ],
              }}
            />
          </MemoryRouter>
        </QueryClientProvider>
      )
    );

    const buttons = () => [...container.querySelectorAll("button")];

    // The work header, then one row per run: web, files, ripgrep, knowledge base.
    expect(buttons()).toHaveLength(5);

    await act(async () => buttons().at(-1)?.click());

    // The opened knowledge base group shows its two searches.
    expect(buttons()).toHaveLength(7);
  } finally {
    await act(async () => root.unmount());
  }
});

test("fetches in a row collapse into one row that opens to the pages", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);

  const fetch = (id: string, url: string) => ({
    content: "",
    id,
    role: "tool" as const,
    tool: "web_fetch",
    toolInput: { url },
    toolResult: { output: "ok" },
    toolStatus: "done" as const,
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
                  fetch("f1", "https://example.com/a"),
                  fetch("f2", "https://example.org/b"),
                  fetch("f3", "https://example.net/c"),
                ],
              }}
            />
          </MemoryRouter>
        </QueryClientProvider>
      )
    );

    const buttons = () =>
      [...container.querySelectorAll("button")].map((b) => b.textContent);

    expect(buttons()).toContain("Fetched 3 pages");
    expect(container.textContent).not.toContain("example.org/b");

    const group = [...container.querySelectorAll("button")].find(
      (b) => b.textContent === "Fetched 3 pages"
    );

    await act(async () => group?.click());

    expect(container.textContent).toContain("example.org/b");
  } finally {
    await act(async () => root.unmount());
  }
});

test("reads, writes or edits in a row collapse into one row that opens to the file names", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);

  const file = (tool: string, id: string, path: string) => ({
    content: "",
    id,
    role: "tool" as const,
    tool,
    toolInput: { path },
    toolResult: { output: "ok" },
    toolStatus: "done" as const,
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
                  file("read_file", "r1", "plugin/ui.jsx"),
                  file("read_file", "r2", "plugin/ui.css"),
                  {
                    content: "",
                    id: "b1",
                    role: "tool",
                    tool: "bash",
                    toolInput: { command: "ls" },
                    toolResult: { output: "ok" },
                    toolStatus: "done",
                  },
                  file("read_file", "r3", "BUILD.md"),
                  file("write_file", "w1", "plugin/001.sql"),
                  file("write_file", "w2", "plugin/ui.css"),
                  file("edit_file", "e1", "plugin/ui.jsx"),
                  file("edit_file", "e2", "plugin/ui.css"),
                ],
              }}
            />
          </MemoryRouter>
        </QueryClientProvider>
      )
    );

    const buttons = () =>
      [...container.querySelectorAll("button")].map((b) => b.textContent);

    expect(buttons()).toContain("Read 2 files");
    expect(buttons()).toContain("Read BUILD.md");
    expect(buttons()).toContain("Wrote 2 files");
    expect(buttons()).toContain("Edited 2 files");
    expect(buttons()).not.toContain("ui.jsx");

    const group = [...container.querySelectorAll("button")].find(
      (b) => b.textContent === "Read 2 files"
    );

    await act(async () => group?.click());

    expect(buttons()).toContain("ui.jsx");
    expect(buttons()).toContain("ui.css");

    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter>
            <AssistantTurnSegmentView
              segment={{
                active: false,
                kind: "work",
                tools: [
                  file("write_file", "w3", "plugin/a.sql"),
                  {
                    ...file("write_file", "w4", "plugin/b.sql"),
                    toolResult: { error: "EACCES" },
                  },
                ],
              }}
            />
          </MemoryRouter>
        </QueryClientProvider>
      )
    );

    // A failed write shows in the error color while the group is closed.
    expect(container.querySelector("button .text-red-600")).not.toBeNull();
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
  for (let i = 0; i < 50 && !done(); i++) {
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
