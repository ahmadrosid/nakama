import { afterEach, expect, mock, test } from "bun:test";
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
  for (let tries = 0; tries < 50 && !check(); tries++) {
    await act(() => Bun.sleep(10));
  }
}

function findByText(selector: string, text: string) {
  return [...document.querySelectorAll<HTMLElement>(selector)].find((node) =>
    node.textContent?.includes(text)
  );
}

async function openPicker({
  codingAgent,
  isPlatformAdmin,
  onModelChange = () => undefined,
  onThinkingEffortChange,
}: {
  codingAgent?: import("@nakama/core/contract").CodeAgentSelection;
  isPlatformAdmin: boolean;
  onModelChange?: (selection: string) => void;
  onThinkingEffortChange: (effort: string) => void;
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
                codingAgent={codingAgent}
                currentModelSelection={null}
                error={null}
                onModelChange={onModelChange}
                onSubmit={() => undefined}
                onThinkingEffortChange={onThinkingEffortChange}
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
                thinkingEffort="high"
                thinkingEffortVisible
              />
            </PromptInputProvider>
          </AuthContext.Provider>
        </MemoryRouter>
      </QueryClientProvider>
    );
  });

  if (codingAgent) {
    return;
  }

  await act(async () =>
    container
      .querySelector<HTMLElement>(
        'button[aria-label="Select model and effort"]'
      )
      ?.click()
  );
  await waitFor(() => Boolean(findByText('[role="option"]', "Sonnet 5.5")));
}

test("a coding agent shows its locked selection without the model picker", async () => {
  await openPicker({
    codingAgent: { agent: "codex", modelId: "gpt-x", effort: "high" },
    isPlatformAdmin: true,
    onThinkingEffortChange: () => undefined,
  });

  const bar = document.querySelector(
    '[role="toolbar"][aria-label="Composer options"]'
  );

  for (const part of ["Codex", "gpt-x", "high"]) {
    expect(bar?.textContent).toContain(part);
  }

  expect(
    bar?.querySelector('button[aria-label="Select model and effort"]')
  ).toBeNull();
});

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
