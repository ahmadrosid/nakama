import { afterEach, expect, mock, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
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

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

async function waitFor<T>(find: () => T | null | undefined): Promise<T> {
  for (let attempt = 0; attempt < 400 && !find(); attempt += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }

  const found = find();
  expect(found).toBeTruthy();

  return found!;
}

test("a reply branches from its own button and shows when it was sent", async () => {
  const onBranchMessage = mock((_message: ChatListItem) => {});
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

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
                <ChatMessageList
                  messages={[
                    {
                      content: "Why did it fail?",
                      historyIndex: 0,
                      id: "u1",
                      role: "user",
                    },
                    {
                      content: "The health check timed out.",
                      createdAt: "2026-12-26T04:24:00.000Z",
                      historyIndex: 1,
                      id: "a1",
                      role: "assistant",
                    },
                    {
                      content: "And now?",
                      historyIndex: 2,
                      id: "u2",
                      role: "user",
                    },
                    {
                      content: "It passes.",
                      createdAt: "2026-12-26T04:30:00.000Z",
                      historyIndex: 3,
                      id: "a2",
                      role: "assistant",
                    },
                  ]}
                  onBranchMessage={onBranchMessage}
                  sessionId="s1"
                />
              </VirtuosoMockContext.Provider>
            </AuthContext.Provider>
          </ThemeProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );
  });

  const branches = await waitFor(() => {
    const found = container.querySelectorAll<HTMLButtonElement>(
      'button[aria-label="Branch in new chat"]'
    );

    return found.length === 2 ? found : null;
  });

  await act(async () => branches[0]!.click());

  expect(onBranchMessage).toHaveBeenCalledTimes(1);
  expect(onBranchMessage.mock.calls[0]![0].id).toBe("a1");
  expect(
    [...container.querySelectorAll("time")].map((time) => time.dateTime)
  ).toEqual(["2026-12-26T04:24:00.000Z", "2026-12-26T04:30:00.000Z"]);
});
