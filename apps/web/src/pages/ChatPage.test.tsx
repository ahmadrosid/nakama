import { afterEach, expect, spyOn, test } from "bun:test";
import type {
  ChatMessage,
  SessionMessagesResponse,
} from "@nakama/core/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { VirtuosoMockContext } from "react-virtuoso";
import { AppProvider } from "@/context/app-context";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { ThemeProvider } from "@/context/theme-context";
import { useDeleteSessionMutation } from "@/hooks/use-resource-mutations";
import { client } from "@/lib/client";
import { ChatPage } from "@/pages/ChatPage";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

function chat(id: string, ...extra: ChatMessage[]): SessionMessagesResponse {
  const messages: ChatMessage[] = [
    { content: `question in ${id}`, role: "user" },
    { content: `answer in ${id}`, role: "assistant" },
    ...extra,
  ];

  return {
    channel: "web",
    messageMeta: messages.map((_, seq) => ({
      createdAt: "2026-12-24T10:00:00.000Z",
      id: `${id}-${seq}`,
      seq,
    })),
    messages,
    model: null,
    questionnaire: null,
    todos: [],
  };
}

const settle = () => act(() => Bun.sleep(30));

/** The real chat page, with a server that answers only when a test says so. */
async function openChatPage() {
  const previousStorage = Object.getOwnPropertyDescriptor(
    globalThis,
    "localStorage"
  );

  window.localStorage.clear();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: window.localStorage,
  });

  const replies = new Map<
    string,
    PromiseWithResolvers<SessionMessagesResponse>
  >();

  const spies = [
    // SAFETY: the page reads only these fields of the health response.
    spyOn(client, "health").mockResolvedValue({
      providerConfigured: false,
      userConfigured: true,
    } as never),
    // SAFETY: the page reads only the id, name and skills of a profile.
    spyOn(client, "listProfiles").mockResolvedValue({
      profiles: [{ id: "p1", name: "P1" }],
    } as never),
    // SAFETY: as above.
    spyOn(client, "getProfile").mockResolvedValue({
      profile: { id: "p1", name: "P1", skills: [] },
    } as never),
    spyOn(client, "getThinkingSettings").mockResolvedValue({
      effort: "medium",
      enabled: false,
    }),
    spyOn(client, "getSessionStatus").mockResolvedValue({ active: false }),
    spyOn(client, "deleteSession").mockResolvedValue(undefined),
    spyOn(client, "getSessionMessages").mockImplementation((id) => {
      const reply = Promise.withResolvers<SessionMessagesResponse>();
      replies.set(id, reply);

      return reply.promise;
    }),
  ];

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  let navigate!: ReturnType<typeof useNavigate>;
  let deleteSession!: ReturnType<typeof useDeleteSessionMutation>;

  function Controls() {
    navigate = useNavigate();
    deleteSession = useDeleteSessionMutation();

    return null;
  }

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
    queryClient.clear();

    for (const spy of spies) {
      spy.mockRestore();
    }

    if (previousStorage) {
      Object.defineProperty(globalThis, "localStorage", previousStorage);
    } else {
      Reflect.deleteProperty(globalThis, "localStorage");
    }
  });

  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={["/chat/p1/a"]}>
        <QueryClientProvider client={queryClient}>
          <ThemeProvider>
            <AuthContext.Provider
              value={
                /* SAFETY: the page reads only the active org and the user. */
                {
                  activeOrg: { id: "org1", name: "Org", role: "member" },
                  isAuthenticated: true,
                  isLoading: false,
                  user: { id: "u1", isPlatformAdmin: false },
                } as AuthContextValue
              }
            >
              <AppProvider>
                <VirtuosoMockContext.Provider
                  value={{ itemHeight: 100, viewportHeight: 2000 }}
                >
                  <Controls />
                  <Routes>
                    <Route element={<ChatPage />} path="/chat" />
                    <Route
                      element={<ChatPage />}
                      path="/chat/:profileId/:sessionId"
                    />
                  </Routes>
                </VirtuosoMockContext.Provider>
              </AppProvider>
            </AuthContext.Provider>
          </ThemeProvider>
        </QueryClientProvider>
      </MemoryRouter>
    )
  );
  await settle();

  return {
    container,
    deleteChat: (id: string) => act(() => deleteSession.mutateAsync(id)),
    open: async (id: string) => {
      await act(async () => navigate(`/chat/p1/${id}`));
      await settle();
    },
    queryClient,
    reply: async (id: string, response: SessionMessagesResponse) => {
      await act(async () => replies.get(id)!.resolve(response));
      await settle();
    },
    text: () => container.textContent ?? "",
  };
}

test("a click on another chat does not mount the old transcript again", async () => {
  const page = await openChatPage();
  await page.reply("a", chat("a"));

  const transcript = page.container.querySelector("[data-virtuoso-scroller]");
  expect(transcript).not.toBeNull();

  await page.open("b");
  expect(page.container.querySelector("[data-virtuoso-scroller]")).toBe(
    transcript
  );

  await page.reply("b", chat("b"));
  expect(page.text()).toContain("answer in b");
  expect(page.text()).not.toContain("answer in a");
});

test("each chat keeps its own draft in the composer", async () => {
  const page = await openChatPage();
  await page.reply("a", chat("a"));

  const input = () =>
    page.container.querySelector<HTMLTextAreaElement>(
      "[data-chat-composer-input]"
    )!;

  const type = (value: string) =>
    act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(
        Object.getPrototypeOf(input()),
        "value"
      )?.set;

      setValue?.call(input(), value);
      input().dispatchEvent(new window.Event("input", { bubbles: true }));
    });

  await type("draft for a");
  await page.open("b");
  expect(input().value).toBe("");

  await page.reply("b", chat("b"));
  await page.open("a");
  expect(input().value).toBe("draft for a");
});

test("a chat opened again shows before the server replies, then takes its newer messages", async () => {
  const page = await openChatPage();
  await page.reply("a", chat("a"));
  await page.open("b");
  await page.reply("b", chat("b"));

  await page.open("a");
  expect(page.text()).toContain("answer in a");
  expect(page.text()).not.toContain("answer in b");

  await page.reply(
    "a",
    chat("a", { content: "added elsewhere", role: "assistant" })
  );
  expect(page.text()).toContain("added elsewhere");
  expect(page.text().split("question in a")).toHaveLength(2);
});

test("a chat from memory has its reply buttons at once, disabled until the server confirms it", async () => {
  const page = await openChatPage();
  await page.reply("a", chat("a"));
  await page.open("b");
  await page.reply("b", chat("b"));
  await page.open("a");

  const retry = () =>
    page.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Try again"]'
    );

  const edit = () =>
    page.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Edit message"]'
    );

  expect(retry()?.disabled).toBe(true);
  expect(edit()?.disabled).toBe(true);
  await page.reply("a", chat("a"));
  expect(retry()?.disabled).toBe(false);
  expect(edit()?.disabled).toBe(false);
});

test("a late reply for a chat the user left does not change the page", async () => {
  const page = await openChatPage();
  await page.reply("a", chat("a"));
  await page.open("b");
  await page.open("a");
  await page.reply("b", chat("b"));

  expect(page.text()).toContain("answer in a");
  expect(page.text()).not.toContain("answer in b");
});

test("a deleted chat, or a cleared session, shows nothing from memory", async () => {
  const page = await openChatPage();
  await page.reply("a", chat("a"));
  await page.open("b");
  await page.reply("b", chat("b"));

  await page.deleteChat("a");
  await page.open("a");
  expect(page.text()).not.toContain("answer in a");

  await page.reply("a", chat("a"));
  // Logout and an org switch clear the query cache.
  page.queryClient.clear();
  await page.open("b");
  expect(page.text()).not.toContain("answer in b");
});
