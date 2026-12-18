import { afterEach, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { ChatAttachmentPanelProvider } from "@/context/chat-attachment-panel-context";
import {
  ChatStatusButton,
  ChatStatusProvider,
  ChatStatusShortcut,
} from "@/pages/chat/chat-status-panel";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

async function renderStatus() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  await act(async () => {
    root.render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <AuthContext.Provider
          value={
            /* SAFETY: the status panel reads only the active org and user. */
            {
              activeOrg: { role: "member" },
              user: { id: "u", isPlatformAdmin: false },
            } as AuthContextValue
          }
        >
          <ChatStatusProvider
            data={{
              busy: false,
              channel: "web",
              contextUsage: null,
              messages: [],
              modelLabel: "Model",
              profile: undefined,
              profileId: "profile-1",
            }}
          >
            <ChatAttachmentPanelProvider>
              <ChatStatusShortcut />
              <ChatStatusButton />
              <div role="dialog">
                <input aria-label="Dialog field" />
              </div>
            </ChatAttachmentPanelProvider>
          </ChatStatusProvider>
        </AuthContext.Provider>
      </QueryClientProvider>
    );
  });

  const button = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Chat status"]'
  );

  if (!button) {
    throw new Error("Chat status button not found");
  }

  return { button, container };
}

async function press(
  target: EventTarget,
  init: KeyboardEventInit
): Promise<KeyboardEvent> {
  const isMac = navigator.userAgent.includes("Mac");

  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    ctrlKey: !isMac,
    metaKey: isMac,
    shiftKey: true,
    ...init,
  });

  await act(async () => {
    target.dispatchEvent(event);
  });

  return event;
}

test("the shortcut matches the physical S key on any layout", async () => {
  const { button } = await renderStatus();

  // A Russian layout reports "ы" for the S key.
  const event = await press(document.body, { code: "KeyS", key: "ы" });

  expect(event.defaultPrevented).toBe(true);
  expect(button.getAttribute("aria-pressed")).toBe("true");

  await press(document.body, { code: "KeyS", key: "ы" });

  expect(button.getAttribute("aria-pressed")).toBe("false");
});

test("a held key toggles the panel once", async () => {
  const { button } = await renderStatus();

  await press(document.body, { code: "KeyS", key: "S" });

  const repeat = await press(document.body, {
    code: "KeyS",
    key: "S",
    repeat: true,
  });

  expect(repeat.defaultPrevented).toBe(true);
  expect(button.getAttribute("aria-pressed")).toBe("true");
});

test("the shortcut leaves keys in a dialog alone", async () => {
  const { button, container } = await renderStatus();
  const field = container.querySelector("input");

  if (!field) {
    throw new Error("Dialog field not found");
  }

  const event = await press(field, { code: "KeyS", key: "S" });

  expect(event.defaultPrevented).toBe(false);
  expect(button.getAttribute("aria-pressed")).toBe("false");
});
