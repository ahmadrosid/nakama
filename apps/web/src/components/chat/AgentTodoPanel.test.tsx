import { afterEach, expect, test } from "bun:test";
import type { AgentTodo } from "@nakama/core/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { VirtuosoMockContext } from "react-virtuoso";
import { AgentTodoPanel } from "@/components/chat/AgentTodoPanel";
import { ChatMessageList } from "@/components/chat/chat-message-list";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { ThemeProvider } from "@/context/theme-context";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

async function renderTurn(todos: AgentTodo[]) {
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
                  lastWorkFooter={<AgentTodoPanel todos={todos} />}
                  messages={[
                    {
                      content: "Fix the retry loop",
                      historyIndex: 0,
                      id: "u1",
                      role: "user",
                    },
                    {
                      content: "",
                      id: "t1",
                      role: "tool",
                      tool: "todo_write",
                      toolCallId: "call-1",
                    },
                    {
                      content: "I found the loop.",
                      historyIndex: 1,
                      id: "a1",
                      role: "assistant",
                    },
                  ]}
                  sessionId="s1"
                  streamActive
                />
              </VirtuosoMockContext.Provider>
            </AuthContext.Provider>
          </ThemeProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );
  });

  return container;
}

test("the last agent turn lists each task with its status", async () => {
  const container = await renderTurn([
    { content: "Read the retry code", id: "1", status: "completed" },
    { content: "Remember refused versions", id: "2", status: "in_progress" },
    { content: "Run the worker tests", id: "3", status: "pending" },
  ]);

  const plan = container.querySelector('ol[aria-label="Agent task plan"]');
  expect(plan).not.toBeNull();

  const rows = [...plan!.querySelectorAll("li")].map((row) => ({
    status: row.querySelector("[role=img]")?.getAttribute("aria-label"),
    text: row.textContent,
  }));

  expect(rows).toEqual([
    { status: "Completed", text: "Read the retry code" },
    { status: "In progress", text: "Remember refused versions" },
    { status: "Pending", text: "Run the worker tests" },
  ]);
});

test("the plan leaves the turn once every task is done", async () => {
  const container = await renderTurn([
    { content: "Read the retry code", id: "1", status: "completed" },
    { content: "Run the worker tests", id: "2", status: "cancelled" },
  ]);

  expect(container.childElementCount).toBeGreaterThan(0);
  expect(
    container.querySelector('ol[aria-label="Agent task plan"]')
  ).toBeNull();
});
