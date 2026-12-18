import { afterEach, expect, mock, spyOn, test } from "bun:test";
import type {
  CodeAgentSelection,
  ListCodingAgentProvidersResponse,
} from "@nakama/core/contract";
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
import { client } from "@/lib/client";
import { encodeModelSelection } from "@/lib/models";
import { queryKeys } from "@/lib/query-keys";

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
  catalog,
  codingAgent,
  isPlatformAdmin,
  onModelChange = () => undefined,
  onThinkingEffortChange,
}: {
  catalog?: ListCodingAgentProvidersResponse;
  codingAgent?: CodeAgentSelection;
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

  const queryClient = new QueryClient();

  if (catalog) {
    queryClient.setQueryData(queryKeys.codingAgentProviders, catalog);
  }

  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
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

const CODEX_CATALOG: ListCodingAgentProvidersResponse = {
  installedAgents: ["codex"],
  providers: [
    {
      acpAgent: { args: [], command: "codex" },
      agent: "codex",
      createdAt: "2026-12-01T00:00:00Z",
      enabledModelIds: ["gpt-x"],
      label: "Codex",
      modelEfforts: { "gpt-x": "medium" },
      models: [
        {
          efforts: [
            { id: "medium", name: "Medium" },
            { id: "high", name: "High" },
          ],
          id: "gpt-x",
          name: "GPT X",
        },
      ],
    },
  ],
};

function composerBar() {
  return document.querySelector(
    '[role="toolbar"][aria-label="Composer options"]'
  );
}

test("a Code chat names its agent, model and effort from the catalog, and cannot change them", async () => {
  await openPicker({
    catalog: CODEX_CATALOG,
    codingAgent: { agent: "codex", effort: "high", modelId: "gpt-x" },
    isPlatformAdmin: true,
    onThinkingEffortChange: () => undefined,
  });

  const bar = composerBar();

  for (const part of ["GPT X", "Codex", "High"]) {
    expect(bar?.textContent).toContain(part);
  }

  expect(bar?.textContent).not.toContain("gpt-x");
  expect(
    bar?.querySelector('button[aria-label="Select model and effort"]')
  ).toBeNull();
  expect(bar?.querySelector('button[aria-label^="Model"]')).toBeNull();
});

test("a saved Code chat disambiguates duplicate names with the stored id", async () => {
  await openPicker({
    catalog: {
      ...CODEX_CATALOG,
      providers: CODEX_CATALOG.providers.map((provider) => ({
        ...provider,
        models: ["gpt-x", "gpt-y"].map((id) => ({
          id,
          name: "GPT X",
          efforts: [],
        })),
        enabledModelIds: ["gpt-x", "gpt-y"],
      })),
    },
    codingAgent: { agent: "codex", modelId: "gpt-y" },
    isPlatformAdmin: true,
    onThinkingEffortChange: () => undefined,
  });
  expect(composerBar()?.textContent).toContain("gpt-y");
});

test("a Code chat whose model left the catalog shows the stored ids", async () => {
  await openPicker({
    catalog: {
      ...CODEX_CATALOG,
      providers: CODEX_CATALOG.providers.map((provider) => ({
        ...provider,
        enabledModelIds: [],
        models: [],
      })),
    },
    codingAgent: { agent: "codex", effort: "high", modelId: "gpt-x" },
    isPlatformAdmin: true,
    onThinkingEffortChange: () => undefined,
  });

  for (const part of ["Codex", "gpt-x", "high"]) {
    expect(composerBar()?.textContent).toContain(part);
  }
});

test("a member's Code chat shows the stored ids without reading the catalog", async () => {
  const catalog = spyOn(client, "listCodingAgentProviders").mockResolvedValue(
    CODEX_CATALOG
  );

  cleanups.push(async () => catalog.mockRestore());

  await openPicker({
    codingAgent: { agent: "codex", effort: "high", modelId: "gpt-x" },
    isPlatformAdmin: false,
    onThinkingEffortChange: () => undefined,
  });

  for (const part of ["Codex", "gpt-x", "high"]) {
    expect(composerBar()?.textContent).toContain(part);
  }

  expect(catalog).not.toHaveBeenCalled();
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
