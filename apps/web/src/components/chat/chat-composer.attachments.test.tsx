import { afterEach, expect, spyOn, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { PromptInputProvider } from "@/components/ai-elements/prompt-input";
import { ChatComposer } from "@/components/chat/chat-composer";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { ALL_ATTACHMENT_ACCEPT } from "@/lib/chat-images";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

// SAFETY: opening the + menu and focusing the composer read only activeOrg and user from the auth context.
const auth = {
  activeOrg: {
    createdAt: "",
    id: "org-a",
    name: "A",
    role: "admin",
    slug: "a",
    updatedAt: "",
  },
  user: { email: "admin@example.com", id: "admin", isPlatformAdmin: true },
} as AuthContextValue;

async function waitFor(check: () => boolean) {
  for (let tries = 0; tries < 400 && !check(); tries++) {
    await act(() => Bun.sleep(10));
  }
}

function findByText(selector: string, text: string) {
  return [...document.querySelectorAll<HTMLElement>(selector)].find((node) =>
    node.textContent?.includes(text)
  );
}

function renderComposer() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  return { container, root };
}

async function mount(
  container: HTMLDivElement,
  root: ReturnType<typeof createRoot>,
  disabled: boolean,
  codeChat = false
) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <AuthContext.Provider value={auth}>
            <PromptInputProvider>
              <ChatComposer
                busy={false}
                canStop={false}
                chatStatus="ready"
                currentModelSelection={null}
                disabled={disabled}
                error={null}
                onModelChange={() => undefined}
                onSubmit={() => undefined}
                permission={
                  codeChat
                    ? { canAsk: true, mode: "full", onChange: () => undefined }
                    : undefined
                }
                profileId="agent-a"
                providerModelGroups={[]}
                renderModelLabel={() => null}
              />
            </PromptInputProvider>
          </AuthContext.Provider>
        </MemoryRouter>
      </QueryClientProvider>
    );
  });

  return container.querySelector<HTMLTextAreaElement>("textarea");
}

test("clicking 'Add files or photos' opens the picker accepting both images and documents", async () => {
  const { container, root } = renderComposer();
  await mount(container, root, false);

  const fileInput =
    container.querySelector<HTMLInputElement>('input[type="file"]');

  if (!fileInput) {
    throw new Error("Expected the hidden attachment file input to render.");
  }

  const clickSpy = spyOn(fileInput, "click");

  const trigger = container.querySelector<HTMLElement>(
    'button[aria-label="Add attachment"]'
  );

  await act(async () => trigger?.click());
  await waitFor(() =>
    Boolean(findByText('[role="menuitem"]', "Add files or photos"))
  );
  await act(async () =>
    findByText('[role="menuitem"]', "Add files or photos")?.click()
  );

  expect(fileInput.accept).toBe(ALL_ATTACHMENT_ACCEPT);
  expect(clickSpy).toHaveBeenCalled();
});

test("Ctrl+U opens the attachment picker while the composer has focus", async () => {
  const { container, root } = renderComposer();
  const textarea = await mount(container, root, false);

  const fileInput =
    container.querySelector<HTMLInputElement>('input[type="file"]');

  if (!fileInput) {
    throw new Error("Expected the hidden attachment file input to render.");
  }

  const clickSpy = spyOn(fileInput, "click");

  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    ctrlKey: true,
    key: "u",
  });

  await act(async () => {
    textarea?.dispatchEvent(event);
  });

  expect(event.defaultPrevented).toBe(true);
  expect(fileInput.accept).toBe(ALL_ATTACHMENT_ACCEPT);
  expect(clickSpy).toHaveBeenCalled();
});

test("Ctrl+U does nothing when the composer is disabled", async () => {
  const { container, root } = renderComposer();
  const textarea = await mount(container, root, true);

  const fileInput =
    container.querySelector<HTMLInputElement>('input[type="file"]');

  if (!fileInput) {
    throw new Error("Expected the hidden attachment file input to render.");
  }

  const clickSpy = spyOn(fileInput, "click");

  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    ctrlKey: true,
    key: "u",
  });

  await act(async () => {
    textarea?.dispatchEvent(event);
  });

  expect(event.defaultPrevented).toBe(false);
  expect(clickSpy).not.toHaveBeenCalled();
});

function composerAt(key: string) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <AuthContext.Provider value={auth}>
          <PromptInputProvider key={key}>
            <ChatComposer
              busy={false}
              canStop={false}
              chatStatus="ready"
              currentModelSelection={null}
              disabled={false}
              error={null}
              onModelChange={() => undefined}
              onSubmit={() => undefined}
              profileId="agent-a"
              providerModelGroups={[]}
              renderModelLabel={() => null}
            />
          </PromptInputProvider>
        </AuthContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

test("a focused composer keeps focus when it mounts again", async () => {
  const { container, root } = renderComposer();

  await act(async () => root.render(composerAt("new-chat")));
  await act(async () => container.querySelector("textarea")?.focus());

  await act(async () => root.render(composerAt("created-chat")));

  const textarea = container.querySelector("textarea");
  expect(textarea).not.toBeNull();
  expect(document.activeElement).toBe(textarea);
});

test("a composer that mounts later does not take focus", async () => {
  const { container, root } = renderComposer();

  await act(async () => root.render(composerAt("first")));
  await act(async () => container.querySelector("textarea")?.focus());
  await act(async () => root.render(<div />));
  await act(() => Bun.sleep(0));

  await act(async () => root.render(composerAt("second")));

  expect(document.activeElement).not.toBe(container.querySelector("textarea"));
});

test("a Code chat's + menu has no Add folder or MCP servers", async () => {
  const menuItems = async (codeChat: boolean) => {
    const { container, root } = renderComposer();
    await mount(container, root, false, codeChat);

    await act(async () =>
      container
        .querySelector<HTMLElement>('button[aria-label="Add attachment"]')
        ?.click()
    );
    await waitFor(() =>
      Boolean(findByText('[role="menuitem"]', "Add files or photos"))
    );

    const items = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ].map((node) => node.textContent ?? "");

    await act(async () => root.unmount());

    return items;
  };

  const has = (items: string[], label: string) =>
    items.some((item) => item.includes(label));

  const agentChat = await menuItems(false);
  const codeChat = await menuItems(true);

  expect(has(agentChat, "Add folder")).toBe(true);
  expect(has(agentChat, "MCP servers")).toBe(true);
  expect(has(codeChat, "Add folder")).toBe(false);
  expect(has(codeChat, "MCP servers")).toBe(false);
});

test("each attached file shows its name and can be removed on its own", async () => {
  const { container, root } = renderComposer();
  await mount(container, root, false);

  const fileInput =
    container.querySelector<HTMLInputElement>('input[type="file"]');

  if (!fileInput) {
    throw new Error("Expected the hidden attachment file input to render.");
  }

  const names = [
    "photo.png",
    "customer-interviews-december.txt",
    "Pasted text (1420 words).txt",
  ];

  Object.defineProperty(fileInput, "files", {
    configurable: true,
    value: names.map(
      (name) =>
        new window.File(["content"], name, {
          type: name.endsWith(".png") ? "image/png" : "text/plain",
        })
    ),
  });

  const chips = () =>
    [
      ...container.querySelectorAll<HTMLElement>(
        'button[aria-label^="Remove "]'
      ),
    ].map((button) => button.parentElement?.textContent);

  await act(async () =>
    fileInput.dispatchEvent(new window.Event("change", { bubbles: true }))
  );
  await waitFor(() => chips().length === 3);

  expect(chips()).toEqual([
    "photo.png",
    "customer-intervie…txt",
    "Pasted text 1,420 words",
  ]);

  await act(async () =>
    container
      .querySelector<HTMLElement>(`button[aria-label="Remove ${names[1]}"]`)
      ?.click()
  );

  expect(chips()).toEqual(["photo.png", "Pasted text 1,420 words"]);
});

test("the composer rests until it is used, and rests again after a tap on the page", async () => {
  const { container, root } = renderComposer();
  container.setAttribute("data-app-shell-content", "");
  const textarea = await mount(container, root, false);
  const resting = () => container.querySelector("[data-composer-resting]");

  expect(resting()).not.toBeNull();

  await act(async () => textarea?.focus());
  expect(resting()).toBeNull();

  await act(async () =>
    container.dispatchEvent(new window.Event("pointerdown", { bubbles: true }))
  );
  expect(resting()).not.toBeNull();
});
