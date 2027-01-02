import { expect, mock, test } from "bun:test";
import { PROVIDER_UNAVAILABLE_CODE } from "@nakama/core/api-error";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import type { ChatListItem } from "@/lib/chat-history";
import {
  AssistantTurnSegmentView,
  FailedTurnCard,
} from "./assistant-tool-group";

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

    const toggle = container.querySelector<HTMLButtonElement>(
      "button[aria-expanded]"
    );

    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    expect(container.textContent).not.toContain(error);

    await act(async () => toggle?.click());
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");

    const details = container.querySelector(
      `[id="${toggle?.getAttribute("aria-controls")}"]`
    );

    expect(details?.textContent).toContain(`DeepSeek V4.1 Flash: ${error}`);

    // The error opens right after Details, before the card's actions.
    const cardText = container.textContent ?? "";
    expect(cardText.indexOf(error)).toBeGreaterThan(
      cardText.indexOf("Details")
    );
    expect(cardText.indexOf(error)).toBeLessThan(cardText.indexOf("Retry"));

    await act(async () => toggle?.click());
    expect(container.textContent).not.toContain(error);
    expect(onRetry).not.toHaveBeenCalled();

    const retry = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Retry"
    );

    expect(retry).toBeDefined();
    expect(retry?.querySelector("svg")).toBeNull();

    await act(async () => retry?.click());
    expect(onRetry).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
  }
});
