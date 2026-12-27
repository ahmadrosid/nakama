import { afterEach, expect, mock, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { PromptInputProvider } from "@/components/ai-elements/prompt-input";
import type { PermissionControl } from "@/components/CodeModeComposerMenus";
import { ChatComposer, RetryModelMenu } from "@/components/chat/chat-composer";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { encodeModelSelection } from "@/lib/models";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

function authFor(isPlatformAdmin: boolean) {
  // SAFETY: the model picker reads only activeOrg and user from the auth context.
  return {
    activeOrg: {
      createdAt: "",
      id: "org-a",
      name: "A",
      role: isPlatformAdmin ? "admin" : "member",
      slug: "a",
      updatedAt: "",
    },
    user: { email: "user@example.com", id: "user", isPlatformAdmin },
  } as AuthContextValue;
}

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

async function openPicker({
  isPlatformAdmin,
  onModelChange = () => undefined,
  onThinkingEffortChange,
  optionsBelow,
  permission,
  thinkingEffort = "high",
}: {
  isPlatformAdmin: boolean;
  onModelChange?: (selection: string) => void;
  onThinkingEffortChange: (effort: string) => void;
  optionsBelow?: boolean;
  permission?: PermissionControl;
  thinkingEffort?: string;
}) {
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
          <AuthContext.Provider value={authFor(isPlatformAdmin)}>
            <PromptInputProvider>
              <ChatComposer
                busy={false}
                canStop={false}
                chatStatus="ready"
                currentModelSelection={null}
                error={null}
                onModelChange={onModelChange}
                onSubmit={() => undefined}
                onThinkingEffortChange={onThinkingEffortChange}
                optionsBelow={optionsBelow}
                permission={permission}
                profileId="agent-a"
                providerConfigured
                providerModelGroups={[
                  {
                    models: [
                      {
                        id: "claude-sonnet-5-5",
                        name: "Sonnet 5.5",
                        provider: "anthropic",
                      },
                    ],
                    providerId: "anthropic",
                    providerLabel: "Anthropic",
                  },
                  {
                    models: [
                      { id: "gpt-5.2", name: "GPT-5.2", provider: "openai" },
                    ],
                    providerId: "openai",
                    providerLabel: "OpenAI",
                  },
                ]}
                renderModelLabel={() => "Sonnet 5.5"}
                thinkingEffort={thinkingEffort}
                thinkingEffortVisible
              />
            </PromptInputProvider>
          </AuthContext.Provider>
        </MemoryRouter>
      </QueryClientProvider>
    );
  });

  await act(async () =>
    container
      .querySelector<HTMLElement>(
        'button[aria-label="Select model and effort"]'
      )
      ?.click()
  );
  await waitFor(() => Boolean(findByText('[role="option"]', "Sonnet 5.5")));

  return container;
}

test("the Effort submenu sets the thinking effort", async () => {
  const onThinkingEffortChange = mock((_effort: string) => undefined);
  await openPicker({ isPlatformAdmin: true, onThinkingEffortChange });

  const effortTrigger = document.querySelector<HTMLElement>(
    'button[aria-label="Thinking effort: High"]'
  );

  await act(async () => effortTrigger?.click());

  const item = (name: string) => findByText('[role="menuitemcheckbox"]', name);

  await waitFor(() => Boolean(item("Low")));

  expect(item("High")?.getAttribute("aria-checked")).toBe("true");

  await act(async () => item("Low")?.click());

  expect(onThinkingEffortChange).toHaveBeenCalledWith("low");
});

test("only users who can open the providers page get Manage providers", async () => {
  await openPicker({
    isPlatformAdmin: true,
    onThinkingEffortChange: () => undefined,
  });

  expect(findByText("a", "Manage providers")?.getAttribute("href")).toBe(
    "/settings/providers"
  );

  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }

  await openPicker({
    isPlatformAdmin: false,
    onThinkingEffortChange: () => undefined,
  });

  expect(findByText("a", "Manage providers")).toBeUndefined();
});

test("number keys pick models in list order", async () => {
  const onModelChange = mock((_selection: string) => undefined);

  await openPicker({
    isPlatformAdmin: false,
    onModelChange,
    onThinkingEffortChange: () => undefined,
  });

  await act(async () =>
    document
      .querySelector("[cmdk-root]")
      ?.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "2" }))
  );

  expect(onModelChange).toHaveBeenCalledWith(
    encodeModelSelection("openai", "gpt-5.2")
  );
});

test("a code chat puts the permission mode and the model under the box, with the full effort name", async () => {
  const container = await openPicker({
    isPlatformAdmin: false,
    onThinkingEffortChange: () => undefined,
    optionsBelow: true,
    permission: { canAsk: true, mode: "full", onChange: () => undefined },
    thinkingEffort: "medium",
  });

  const box = container.querySelector('[data-slot="input-group"]');
  const options = container.querySelector('[aria-label="Composer options"]');

  const model = container.querySelector(
    '[aria-label="Select model and effort"]'
  );

  expect(box?.contains(options)).toBe(false);
  expect(options?.contains(model)).toBe(true);
  expect(
    options?.querySelector('[aria-label^="Permissions"]')?.textContent
  ).toBe("Full access");
  // "Medium", not the "Med" the box uses.
  expect(model?.textContent).toBe("ModelMedium");
  // The + and send stay in the box.
  expect(box?.querySelector('[aria-label="Attachments"]')).not.toBeNull();
});

test.each([
  ["a native code chat can ask, but nothing reviews for the user", true],
  ["a coding agent chat has only Full access", false],
])("%s", async (_name, canAsk) => {
  const onChange = mock((_mode: string) => undefined);

  const container = await openPicker({
    isPlatformAdmin: false,
    onThinkingEffortChange: () => undefined,
    optionsBelow: true,
    permission: { canAsk, mode: "full", onChange },
  });

  await act(async () =>
    container
      .querySelector<HTMLElement>('button[aria-label^="Permissions"]')
      ?.click()
  );
  await waitFor(() => Boolean(findByText('[role="menuitem"]', "Full access")));

  const modes = [
    ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
  ];

  expect(modes.map((mode) => mode.getAttribute("aria-disabled"))).toEqual([
    canAsk ? null : "true",
    "true",
    null,
  ]);

  await act(async () => modes[0]?.click());
  expect(onChange.mock.calls).toEqual(canAsk ? [["ask"]] : []);
});

test("an agent chat has no permission mode", async () => {
  const container = await openPicker({
    isPlatformAdmin: false,
    onThinkingEffortChange: () => undefined,
  });

  expect(container.querySelector('[aria-label^="Permissions"]')).toBeNull();
});

test("the Switch model menu marks the failed model and gives the one picked", async () => {
  const onSelect = mock((_selection: string) => undefined);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  const models = [
    { id: "gpt-5.2", name: "GPT-5.2", provider: "openai" as const },
    { id: "gpt-5-mini", name: "GPT-5 mini", provider: "openai" as const },
  ];

  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <AuthContext.Provider value={authFor(false)}>
            <RetryModelMenu
              disabled={false}
              failedModel={encodeModelSelection("work", "gpt-5.2")}
              groups={[
                { models, providerId: "work", providerLabel: "Work" },
                {
                  models: models.slice(0, 1),
                  providerId: "home",
                  providerLabel: "Home",
                },
              ]}
              onSelect={onSelect}
            />
          </AuthContext.Provider>
        </MemoryRouter>
      </QueryClientProvider>
    )
  );
  await act(async () => container.querySelector("button")?.click());
  await waitFor(() => Boolean(findByText('[role="option"]', "GPT-5 mini")));

  // The same model from another provider did not fail, and can be told apart.
  const option = (name: string) => findByText('[role="option"]', name);
  expect(option("GPT-5.2 · Work")?.textContent).toContain("Failed");
  expect(option("GPT-5.2 · Home")?.textContent).not.toContain("Failed");

  await act(async () => option("GPT-5.2 · Home")?.click());

  expect(onSelect).toHaveBeenCalledWith(
    encodeModelSelection("home", "gpt-5.2")
  );
});
