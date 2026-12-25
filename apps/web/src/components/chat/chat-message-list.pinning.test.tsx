import { afterEach, expect, test } from "bun:test";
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

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

/** happy-dom has no layout, so the scroller's sizes come from the test. */
function scrollerSizes(scrollHeight: number, clientHeight: number) {
  const { prototype } = HTMLElement;

  for (const [name, value] of Object.entries({ clientHeight, scrollHeight })) {
    const previous = Object.getOwnPropertyDescriptor(prototype, name);
    Object.defineProperty(prototype, name, { configurable: true, value });
    cleanups.push(() => {
      if (previous) {
        Object.defineProperty(prototype, name, previous);
      } else {
        Reflect.deleteProperty(prototype, name);
      }
    });
  }
}

/** Every visibility the list had while it opened, with its scroll position. */
async function openList(turns: number) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const queryClient = new QueryClient();

  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
    queryClient.clear();
  });

  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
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
                value={{ itemHeight: 100, viewportHeight: 500 }}
              >
                <ChatMessageList
                  messages={Array.from({ length: turns }, (_, index) => ({
                    content: `message ${index}`,
                    id: `m${index}`,
                    role: "user" as const,
                  }))}
                  sessionId="s1"
                />
              </VirtuosoMockContext.Provider>
            </AuthContext.Provider>
          </ThemeProvider>
        </MemoryRouter>
      </QueryClientProvider>
    )
  );

  const scroller = container.querySelector<HTMLElement>(
    "[data-virtuoso-scroller]"
  )!;

  return scroller;
}

test("a long chat draws its first and its latest turns, not the ones between", async () => {
  scrollerSizes(5000, 500);
  const drawn = new Set<number>();

  const observer = new MutationObserver((records) => {
    for (const { addedNodes } of records) {
      for (const node of addedNodes) {
        if (node instanceof HTMLElement) {
          for (const row of [
            node,
            ...node.querySelectorAll<HTMLElement>("[data-item-index]"),
          ]) {
            if (row.dataset.itemIndex) {
              drawn.add(Number(row.dataset.itemIndex));
            }
          }
        }
      }
    }
  });

  observer.observe(document.body, { childList: true, subtree: true });
  cleanups.push(() => observer.disconnect());

  await openList(50);

  await act(() => Bun.sleep(50));
  expect(drawn.has(0)).toBe(true);
  expect([...drawn].filter((turn) => turn > 0 && turn < 30)).toEqual([]);
});

test("a long chat stays hidden until it is at the latest message", async () => {
  scrollerSizes(5000, 500);
  const scroller = await openList(50);

  expect(scroller.style.visibility).toBe("hidden");

  for (let tries = 0; tries < 400 && scroller.style.visibility; tries += 1) {
    await act(() => Bun.sleep(10));
  }

  expect(scroller.style.visibility).toBe("");
  expect(scroller.scrollTop).toBeGreaterThanOrEqual(4498);
});

test("a chat that can never reach its end still shows", async () => {
  scrollerSizes(5000, 500);
  const scroller = await openList(50);

  Object.defineProperty(scroller, "scrollTop", {
    configurable: true,
    get: () => 0,
    set: () => undefined,
  });

  for (let tries = 0; tries < 200 && scroller.style.visibility; tries += 1) {
    await act(() => Bun.sleep(10));
  }

  expect(scroller.style.visibility).toBe("");
});
