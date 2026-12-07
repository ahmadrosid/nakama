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
import { client } from "@/lib/client";
import { AssistantTurnSegmentView } from "./assistant-tool-group";

const spies: { mockRestore: () => void }[] = [];

afterEach(() => {
  for (const spy of spies.splice(0)) {
    spy.mockRestore();
  }
});

test("a background sub_agent row links its chat and shows when it finished", async () => {
  const statusSpy = spyOn(client, "getSessionStatus").mockResolvedValue({
    active: false,
  });

  spies.push(statusSpy);

  const container = document.createElement("div");
  const root = createRoot(container);

  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter>
            <AssistantTurnSegmentView
              profileId="p1"
              segment={{
                active: false,
                kind: "work",
                tools: [
                  {
                    content: "",
                    id: "tool",
                    role: "tool",
                    tool: "sub_agent",
                    toolInput: { background: true, task: "Research pricing" },
                    toolResult: {
                      output: "Started in a new chat.",
                      sessionId: "child-1",
                      status: "success",
                      summary: "Started in a new chat.",
                    },
                    toolStatus: "done",
                  },
                ],
              }}
            />
          </MemoryRouter>
        </QueryClientProvider>
      )
    );

    const link = container.querySelector<HTMLAnchorElement>(
      'a[href="/chat/p1/child-1"]'
    );

    expect(link?.textContent).toContain("Open chat");
    expect(statusSpy).toHaveBeenCalledWith("child-1");

    // The status query resolves after the first render.
    for (
      let i = 0;
      i < 20 && !container.textContent?.includes("Finished");
      i++
    ) {
      await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    }

    expect(container.textContent).toContain("Finished");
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
