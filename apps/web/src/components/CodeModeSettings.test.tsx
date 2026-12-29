import { afterEach, expect, spyOn, test } from "bun:test";
import type {
  GithubAccountResponse,
  ListCodingAgentProvidersResponse,
  ProviderInstanceSummary,
} from "@nakama/core/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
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
import { LlmProvidersPage } from "@/pages/SettingsPage";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

async function waitFor<T>(find: () => T | null | undefined): Promise<T> {
  for (let tries = 0; tries < 400; tries++) {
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

const AGENT_CATALOG: ListCodingAgentProvidersResponse = {
  installedAgents: ["claude", "codex"],
  providers: [
    {
      acpAgent: { args: [], command: "codex" },
      agent: "codex",
      createdAt: "2026-12-01T00:00:00Z",
      enabledModelIds: ["gpt-x"],
      label: "Codex",
      modelEfforts: {},
      models: [{ efforts: [], id: "gpt-x", name: "GPT X" }],
    },
  ],
};

function unusedAuthAction(): never {
  throw new Error("Unexpected auth action");
}

function settingsAuth(isPlatformAdmin: boolean): AuthContextValue {
  return {
    activeOrg: null,
    archiveOrg: unusedAuthAction,
    createOrg: unusedAuthAction,
    isAuthenticated: true,
    isLoading: false,
    login: unusedAuthAction,
    logout: unusedAuthAction,
    orgs: [],
    platformOrgs: [],
    platformOrgsError: false,
    refreshPlatformOrgs: unusedAuthAction,
    refreshSession: unusedAuthAction,
    setup: unusedAuthAction,
    switchOrg: unusedAuthAction,
    updateOrg: unusedAuthAction,
    user: { email: "user@example.com", id: "user", isPlatformAdmin },
  };
}

async function renderSettings(
  account: GithubAccountResponse,
  providers: ProviderInstanceSummary[] = [DEEPSEEK],
  {
    agents = AGENT_CATALOG,
    cached = false,
    isPlatformAdmin = false,
    page = <CodeModeSettings />,
  }: {
    agents?: ListCodingAgentProvidersResponse;
    cached?: boolean;
    isPlatformAdmin?: boolean;
    page?: ReactNode;
  } = {}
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

  const codingAgentsSpy = spyOn(
    client,
    "listCodingAgentProviders"
  ).mockResolvedValue(agents);

  const deleteAgentSpy = spyOn(
    client,
    "deleteCodingAgentProvider"
  ).mockResolvedValue();

  const warmSpy = spyOn(client, "warmCodingAgentModels").mockResolvedValue();

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  if (cached) {
    queryClient.setQueryData(queryKeys.codingAgentProviders, AGENT_CATALOG, {
      updatedAt: 1,
    });
  }

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  cleanups.push(async () => {
    accountSpy.mockRestore();
    providersSpy.mockRestore();
    modelsSpy.mockRestore();
    codingAgentsSpy.mockRestore();
    deleteAgentSpy.mockRestore();
    warmSpy.mockRestore();

    await act(async () => root.unmount());
    container.remove();
  });

  const render = (content: ReactNode) =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider value={settingsAuth(isPlatformAdmin)}>
          <AppContext.Provider
            value={
              /* SAFETY: createProvider runs only on submit, which this test never does. */
              {
                createProvider: () => Promise.reject(new Error("unused")),
              } as never
            }
          >
            <ThemeProvider>
              <MemoryRouter>{content}</MemoryRouter>
            </ThemeProvider>
          </AppContext.Provider>
        </AuthContext.Provider>
      </QueryClientProvider>
    );

  await act(async () => render(page));

  return {
    accountSpy,
    codingAgentsSpy,
    container,
    deleteAgentSpy,
    leavePage: () => act(async () => render(null)),
    returnToPage: () => act(async () => render(page)),
    warmSpy,
  };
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

  await openAddProvider(container);
});

async function openAddProvider(container: HTMLElement) {
  const addButton = await waitFor(() =>
    container.querySelector<HTMLButtonElement>(
      'button[aria-label="Add provider"]'
    )
  );

  await act(async () => addButton.click());

  return waitFor(() => document.querySelector('[role="dialog"]'));
}

test("a provider row's menu opens the remove dialog", async () => {
  const { container } = await renderSettings({
    login: "acme-dev",
    status: "ready",
  });

  await openMenuItem(container, "DeepSeek", "Remove");
  await waitFor(() => document.querySelector('[role="dialog"]'));
});

async function openMenuItem(
  container: HTMLElement,
  label: string,
  item: string
) {
  const menuButton = await waitFor(() =>
    container.querySelector<HTMLButtonElement>(
      `button[aria-label="${label} actions"]`
    )
  );

  await act(async () => menuButton.click());

  const menuItem = await waitFor(() =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (found) => found.textContent?.trim() === item
    )
  );

  await act(async () => menuItem.click());
}

async function addProviderOptions(container: HTMLElement) {
  const dialog = await openAddProvider(container);

  const trigger = await waitFor(() =>
    dialog.querySelector<HTMLButtonElement>('[aria-label="Select provider"]')
  );

  await act(async () => trigger.click());

  return waitFor(() => {
    const items = [
      ...document.body.querySelectorAll<HTMLElement>("[cmdk-item]"),
    ].map((item) => item.textContent);

    return items.length > 0 ? items : null;
  });
}

test("a platform admin manages a coding agent saved without any other provider", async () => {
  const { container } = await renderSettings(
    { login: "acme-dev", status: "ready" },
    [],
    { isPlatformAdmin: true }
  );

  await openMenuItem(container, "Codex", "Manage");

  const dialog = await waitFor(() =>
    document.querySelector<HTMLElement>('[role="dialog"]')
  );

  expect(dialog.textContent).toContain("GPT X");
});

test("a platform admin removes a saved coding agent", async () => {
  const { container, deleteAgentSpy } = await renderSettings(
    { login: "acme-dev", status: "ready" },
    [DEEPSEEK],
    { isPlatformAdmin: true }
  );

  await openMenuItem(container, "Codex", "Remove");

  await waitFor(() => deleteAgentSpy.mock.calls.length > 0);

  expect(deleteAgentSpy).toHaveBeenCalledWith("codex");
});

test("Add provider offers a platform admin the installed agents not added yet", async () => {
  const { container, warmSpy } = await renderSettings(
    { login: "acme-dev", status: "ready" },
    [DEEPSEEK],
    { isPlatformAdmin: true }
  );

  expect(warmSpy).not.toHaveBeenCalled();

  const offered = await addProviderOptions(container);

  expect(warmSpy).toHaveBeenCalledTimes(1);
  expect(offered).toContain("Claude Code");
  expect(offered).not.toContain("Codex");
});

test("the AI providers page offers the installed agents with no provider saved", async () => {
  const { container } = await renderSettings(
    { login: "acme-dev", status: "ready" },
    [],
    {
      agents: { installedAgents: ["claude", "codex"], providers: [] },
      isPlatformAdmin: true,
      page: <LlmProvidersPage />,
    }
  );

  const offered = await addProviderOptions(container);

  expect(offered).toContain("Claude Code");
  expect(offered).toContain("Codex");
});

test("the pointer on Add starts the agents before the click", async () => {
  const { container, warmSpy } = await renderSettings(
    { login: "acme-dev", status: "ready" },
    [DEEPSEEK],
    { isPlatformAdmin: true }
  );

  const addButton = await waitFor(() =>
    container.querySelector('button[aria-label="Add provider"]')
  );

  // React reads pointerenter from pointerover.
  await act(async () =>
    addButton.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }))
  );
  await waitFor(() => warmSpy.mock.calls.length > 0);

  await openAddProvider(container);
  expect(warmSpy).toHaveBeenCalledTimes(1);
});

test("coding agents stay hidden from a user who is not a platform admin", async () => {
  const { codingAgentsSpy, container, warmSpy } = await renderSettings(
    { login: "acme-dev", status: "ready" },
    [DEEPSEEK],
    { cached: true }
  );

  const offered = await addProviderOptions(container);

  expect(container.textContent).not.toContain("Codex");
  expect(offered).not.toContain("Claude Code");
  expect(codingAgentsSpy).not.toHaveBeenCalled();
  expect(warmSpy).not.toHaveBeenCalled();
});

async function addClaudeBeforeItsModelsLoad(container: HTMLElement) {
  await addProviderOptions(container);

  const claude = await waitFor(() =>
    [...document.body.querySelectorAll<HTMLElement>("[cmdk-item]")].find(
      (item) => item.textContent === "Claude Code"
    )
  );

  await act(async () => claude.click());

  const submit = await waitFor(() =>
    document.querySelector<HTMLButtonElement>(
      '[role="dialog"] button[type="submit"]'
    )
  );

  await act(async () => submit.click());
  await waitFor(() => !document.querySelector('[role="dialog"]'));
}

function mockSlowAdd() {
  const [codex] = AGENT_CATALOG.providers;
  const added = Promise.withResolvers<NonNullable<typeof codex>>();

  const readSpy = spyOn(client, "readCodingAgentModels").mockReturnValue(
    new Promise(() => undefined)
  );

  const createSpy = spyOn(client, "createCodingAgentProvider").mockReturnValue(
    added.promise
  );

  cleanups.push(async () => {
    readSpy.mockRestore();
    createSpy.mockRestore();
  });

  return { added, createSpy };
}

const CLAUDE = {
  acpAgent: { args: [], command: "claude" },
  agent: "claude" as const,
  createdAt: "2026-12-02T00:00:00Z",
  enabledModelIds: ["opus"],
  label: "Claude Code",
  modelEfforts: {},
  models: [{ efforts: [], id: "opus", name: "Opus" }],
};

test("a coding agent can be added before its models load, and its row shows at once", async () => {
  const { added, createSpy } = mockSlowAdd();

  const { codingAgentsSpy, container } = await renderSettings(
    { login: "acme-dev", status: "ready" },
    [DEEPSEEK],
    { isPlatformAdmin: true }
  );

  await addClaudeBeforeItsModelsLoad(container);

  // No model choice yet: the server picks the defaults.
  expect(createSpy).toHaveBeenCalledWith({ agent: "claude" });
  expect(container.querySelector('[role="status"]')).not.toBeNull();
  expect(container.textContent).toContain("Claude Code");
  expect(
    container.querySelector('[aria-label="Claude Code actions"]')
  ).toBeNull();
  // It must not be offered a second time.
  expect(await addProviderOptions(container)).not.toContain("Claude Code");

  codingAgentsSpy.mockResolvedValue({
    ...AGENT_CATALOG,
    providers: [...AGENT_CATALOG.providers, CLAUDE],
  });
  await act(async () => added.resolve(CLAUDE));

  await waitFor(() =>
    container.querySelector('[aria-label="Claude Code actions"]')
  );
  expect(container.querySelector('[role="status"]')).toBeNull();
});

test("a coding agent that fails to start leaves the list and shows why", async () => {
  const { added } = mockSlowAdd();

  const { container } = await renderSettings(
    { login: "acme-dev", status: "ready" },
    [DEEPSEEK],
    { isPlatformAdmin: true }
  );

  await addClaudeBeforeItsModelsLoad(container);
  await act(async () => added.reject(new Error("no login")));

  const alert = await waitFor(() => container.querySelector('[role="alert"]'));

  expect(alert.textContent).toContain("no login");
  expect(container.querySelector('[role="status"]')).toBeNull();
});

test("a failed add still shows why when the admin left the page and came back", async () => {
  const { added } = mockSlowAdd();

  const { container, leavePage, returnToPage } = await renderSettings(
    { login: "acme-dev", status: "ready" },
    [DEEPSEEK],
    { isPlatformAdmin: true }
  );

  await addClaudeBeforeItsModelsLoad(container);
  await leavePage();
  await act(async () => added.reject(new Error("no login")));
  await returnToPage();

  const alert = await waitFor(() => container.querySelector('[role="alert"]'));

  expect(alert.textContent).toContain("no login");
});

test("a failed effort read keeps the listed models and the add", async () => {
  const { createSpy } = mockSlowAdd();

  spyOn(client, "readCodingAgentModels").mockImplementation(
    async (_agent, options) => {
      if (options?.efforts === false) {
        return CLAUDE;
      }

      throw new Error("no switch");
    }
  );

  const { container } = await renderSettings(
    { login: "acme-dev", status: "ready" },
    [DEEPSEEK],
    { isPlatformAdmin: true }
  );

  await addProviderOptions(container);

  const claude = await waitFor(() =>
    [...document.body.querySelectorAll<HTMLElement>("[cmdk-item]")].find(
      (item) => item.textContent === "Claude Code"
    )
  );

  await act(async () => claude.click());

  const alert = await waitFor(() =>
    document.querySelector('[role="dialog"] [role="alert"]')
  );

  expect(alert.textContent).toContain("no switch");
  expect(document.querySelector('[aria-label="Remove Opus"]')).not.toBeNull();

  await act(async () =>
    document
      .querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')
      ?.click()
  );
  expect(createSpy).toHaveBeenCalledWith({ agent: "claude" });
});
