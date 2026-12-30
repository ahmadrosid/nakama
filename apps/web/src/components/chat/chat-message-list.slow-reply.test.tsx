import { afterEach, expect, spyOn, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { VirtuosoMockContext } from "react-virtuoso";
import { ChatMessageList } from "@/components/chat/chat-message-list";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { ThemeProvider } from "@/context/theme-context";
import type { ChatListItem } from "@/lib/chat-history";
import { buildStreamHandlers } from "@/lib/chat-stream";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

/** A chat that waits for its first reply, and the handlers of its stream. */
async function renderWaitingChat() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  let handlers!: ReturnType<typeof buildStreamHandlers>;

  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  function Chat() {
    const [messages, setMessages] = useState<ChatListItem[]>([
      { content: "Hi", id: "u1", role: "user" },
      { content: "", id: "a1", role: "assistant", streaming: true },
    ]);

    handlers = buildStreamHandlers(setMessages);

    return <ChatMessageList messages={messages} sessionId="s1" streamActive />;
  }

  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <ThemeProvider>
            <AuthContext.Provider
              value={
                /* SAFETY: the list reads only the active org and user. */
                {
                  activeOrg: { role: "member" },
                  user: { id: "u", isPlatformAdmin: false },
                } as AuthContextValue
              }
            >
              <VirtuosoMockContext.Provider
                value={{ itemHeight: 100, viewportHeight: 2000 }}
              >
                <Chat />
              </VirtuosoMockContext.Provider>
            </AuthContext.Provider>
          </ThemeProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );
  });

  return {
    handlers: () => handlers,
    notice: () => container.querySelector('p[role="status"]')?.textContent,
  };
}

test("a silent model gets a notice only after a while", async () => {
  const timeouts = spyOn(window, "setTimeout");

  try {
    const { notice } = await renderWaitingChat();
    expect(notice()).toBe("");

    const slow = timeouts.mock.calls.find(([, delay]) => delay === 15_000)?.[0];

    // SAFETY: the notice sets its timer with a function.
    await act(async () => (slow as () => void)());
    expect(notice()).toBeTruthy();
  } finally {
    timeouts.mockRestore();
  }
});

test("a second request shows a notice until the reply arrives", async () => {
  const { handlers, notice } = await renderWaitingChat();

  await act(async () => handlers().onProviderRetry?.());
  expect(notice()).toBeTruthy();

  await act(async () => handlers().onChunk("Hello"));
  expect(notice()).toBeUndefined();
});

test("the retry notice goes away when the request ends with an empty reply", async () => {
  const { handlers, notice } = await renderWaitingChat();

  await act(async () => handlers().onProviderRetry?.());
  expect(notice()).toBeTruthy();

  await act(async () =>
    handlers().onUsage?.({ inputTokens: 1, outputTokens: 0, totalTokens: 1 })
  );
  expect(notice()).toBe("");
});
