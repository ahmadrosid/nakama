import { afterEach, expect, spyOn, test } from "bun:test";
import type {
  CodingAgentProviderSummary,
  GithubAccountResponse,
  ProviderInstanceSummary,
} from "@nakama/core/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { CodeModeSettings } from "@/components/CodeModeSettings";
import { AppContext } from "@/context/app-context-shared";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { ThemeProvider } from "@/context/theme-context";
import { client } from "@/lib/client";
import { queryKeys } from "@/lib/query-keys";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

async function waitFor<T>(find: () => T | null | undefined): Promise<T> {
  for (let tries = 0; tries < 50; tries++) {
    const found = find();

    if (found) {
      return found;
    }

    await act(() => Bun.sleep(10));
  }

  throw new Error("Element not found");
}

const DEEPSEEK: ProviderInstanceSummary = {
  createdAt: "2026-12-01T00:00:00Z",
  hasApiKey: true,
  id: "provider_1",
  label: "DeepSeek",
  modelCount: 4,
  type: "deepseek",
};

const CODEX: CodingAgentProviderSummary = {
  acpAgent: { args: [], command: "codex" },
  agent: "codex",
  createdAt: "2026-12-01T00:00:00Z",
  enabledModelIds: ["gpt-x"],
  label: "Codex",
  modelEfforts: {},
  models: [{ efforts: [], id: "gpt-x", name: "GPT X" }],
};

async function renderSettings(
  account: GithubAccountResponse,
  providers: ProviderInstanceSummary[] = [DEEPSEEK],
  {
    isPlatformAdmin = false,
    cached = false,
  }: { isPlatformAdmin?: boolean; cached?: boolean } = {}
) {
  const accountSpy = spyOn(client, "getGithubAccount").mockResolvedValue(
    account
  );

  const providersSpy = spyOn(client, "listProviders").mockResolvedValue({
    defaultProviderId: providers[0]?.id ?? null,
    providers,
  });

  const modelsSpy = spyOn(client, "getModels").mockResolvedValue({
    currentProviderId: "provider_1",
    displayName: null,
    models: [],
    provider: null,
    providers: [],
  });

  const catalog: Awaited<ReturnType<typeof client.listCodingAgentProviders>> = {
    installedAgents: ["claude", "codex"],
    providers: [CODEX],
  };

  const codingAgentsSpy = spyOn(
    client,
    "listCodingAgentProviders"
  ).mockResolvedValue(catalog);

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  if (cached) {
    queryClient.setQueryData(queryKeys.codingAgentProviders, catalog);
  }

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  cleanups.push(async () => {
    accountSpy.mockRestore();
    providersSpy.mockRestore();
    modelsSpy.mockRestore();
    codingAgentsSpy.mockRestore();

    await act(async () => root.unmount());
    container.remove();
  });

  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider
          value={
            /* SAFETY: The Add provider form reads only isAuthenticated before a submit. */
            {
              activeOrg: { role: "admin" },
              isAuthenticated: false,
              user: { isPlatformAdmin },
            } as AuthContextValue
          }
        >
          <AppContext.Provider
            value={
              /* SAFETY: createProvider runs only on submit, which this test never does. */
              {
                createProvider: () => Promise.reject(new Error("unused")),
              } as never
            }
          >
            <ThemeProvider>
              <MemoryRouter>
                <CodeModeSettings />
              </MemoryRouter>
            </ThemeProvider>
          </AppContext.Provider>
        </AuthContext.Provider>
      </QueryClientProvider>
    );
  });

  return { accountSpy, codingAgentsSpy, container };
}

function githubRow(container: HTMLElement) {
  return container.querySelector('[aria-labelledby="code-settings-general"]');
}

test("the GitHub CLI row shows the account gh is signed in to", async () => {
  const { accountSpy, container } = await renderSettings({
    login: "acme-dev",
    status: "ready",
  });

  await waitFor(() => githubRow(container)?.textContent?.includes("acme-dev"));

  expect(accountSpy).toHaveBeenCalledTimes(1);
});

test("the GitHub CLI row shows no account when gh is signed out", async () => {
  const { container } = await renderSettings({
    login: null,
    status: "signed-out",
  });

  const row = await waitFor(() => {
    const found = githubRow(container);

    return found?.textContent?.includes("Not signed in") ? found : null;
  });

  expect(row.textContent).not.toContain("acme-dev");
});

test("Add provider opens its dialog when no provider is saved yet", async () => {
  const { container } = await renderSettings(
    { login: "acme-dev", status: "ready" },
    []
  );

  const addButton = await waitFor(() =>
    container.querySelector<HTMLButtonElement>(
      'button[aria-label="Add provider"]'
    )
  );

  await act(async () => addButton.click());

  await waitFor(() => document.querySelector('[role="dialog"]'));
});

test("a provider row's menu opens the remove dialog", async () => {
  const { container } = await renderSettings({
    login: "acme-dev",
    status: "ready",
  });

  const menuButton = await waitFor(() =>
    container.querySelector<HTMLButtonElement>(
      'button[aria-label="DeepSeek actions"]'
    )
  );

  await act(async () => menuButton.click());

  const remove = await waitFor(() =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent?.trim() === "Remove"
    )
  );

  await act(async () => remove.click());

  await waitFor(() => document.querySelector('[role="dialog"]'));
});

test("a platform admin manages coding agents in one line each and can add one", async () => {
  const { container } = await renderSettings(
    { login: "acme-dev", status: "ready" },
    [DEEPSEEK],
    { isPlatformAdmin: true }
  );

  const menuButton = await waitFor(() =>
    container.querySelector<HTMLButtonElement>(
      'button[aria-label="Codex actions"]'
    )
  );

  expect(container.querySelector("tr")).toBeNull();

  await act(async () => menuButton.click());

  await waitFor(() =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent?.trim() === "Remove"
    )
  );

  await act(async () => {
    document.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, key: "Escape" })
    );
  });

  const addButton = await waitFor(() =>
    container.querySelector<HTMLButtonElement>(
      'button[aria-label="Add provider"]'
    )
  );

  await act(async () => addButton.click());

  const trigger = await waitFor(() =>
    document.body.querySelector<HTMLButtonElement>(
      '[aria-label="Select provider"]'
    )
  );

  await act(async () => trigger.click());

  const offered = await waitFor(() => {
    const items = [
      ...document.body.querySelectorAll<HTMLElement>("[cmdk-item]"),
    ].map((item) => item.textContent);

    return items.length > 0 ? items : null;
  });

  expect(offered).toContain("Claude Code");
  expect(offered).not.toContain("Codex");
});

test("coding agents stay hidden from an admin who is not a platform admin", async () => {
  const { codingAgentsSpy, container } = await renderSettings(
    { login: "acme-dev", status: "ready" },
    [DEEPSEEK],
    { cached: true }
  );

  await waitFor(() =>
    container.querySelector('button[aria-label="DeepSeek actions"]')
  );

  expect(codingAgentsSpy).not.toHaveBeenCalled();
  expect(container.textContent).not.toContain("Codex");
});
