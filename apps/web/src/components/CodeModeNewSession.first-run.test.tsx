import { afterEach, expect, spyOn, test } from "bun:test";
import type { ListCodingAgentProvidersResponse } from "@nakama/core/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { CodeModeNewSession } from "@/components/CodeModeNewSession";
import { AppProvider } from "@/context/app-context";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { client } from "@/lib/client";
import { selectCodeModel } from "@/lib/code-mode";
import { waitFor } from "@/pages/code-pull-request-test-helpers";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }

  selectCodeModel(null);
});

function menuItem(title: string) {
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (element) => element.textContent?.startsWith(title)
  );
}

const codexProviders: ListCodingAgentProvidersResponse = {
  installedAgents: ["codex"],
  providers: [
    {
      acpAgent: { args: [], command: "codex-acp" },
      agent: "codex",
      createdAt: "",
      enabledModelIds: ["gpt-5"],
      label: "Codex",
      modelEfforts: {},
      models: [{ efforts: [], id: "gpt-5", name: "GPT-5" }],
    },
  ],
};

// With no model provider the server answers with its catalog, which no
// session can run on.
const catalogOnly = {
  currentProviderId: null,
  displayName: null,
  models: [
    {
      default: true,
      id: "claude-sonnet-4-6",
      name: "Sonnet 4.6",
      provider: "anthropic",
    },
    { id: "gpt-5.5", name: "GPT-5.5", provider: "openai" },
  ],
  provider: null,
  providers: [],
};

// The default provider is saved without a key. The server still lists its models.
const brokenDefault = {
  ...catalogOnly,
  currentProviderId: "pv0",
  models: [
    {
      default: true,
      id: "gpt-5.5",
      name: "GPT-5.5",
      provider: "openai",
      providerId: "pv0",
    },
  ],
  providers: [
    {
      createdAt: "",
      hasApiKey: false,
      id: "pv0",
      label: "OpenAI",
      modelCount: 1,
      type: "openai",
    },
  ],
};

// The same install with a second provider, which works.
const withProvider = {
  ...brokenDefault,
  models: [
    ...brokenDefault.models,
    {
      default: true,
      id: "claude-sonnet-4-6",
      name: "Sonnet 4.6",
      provider: "anthropic",
      providerId: "pv1",
    },
  ],
  providers: [
    ...brokenDefault.providers,
    {
      createdAt: "",
      hasApiKey: true,
      id: "pv1",
      label: "Anthropic",
      modelCount: 1,
      type: "anthropic",
    },
  ],
};

type ModelsFixture =
  | typeof brokenDefault
  | typeof catalogOnly
  | typeof withProvider;

function startButton(container: HTMLElement) {
  return waitFor(() =>
    container.querySelector<HTMLButtonElement>(
      'button[aria-label="Start session"]'
    )
  );
}

function modelButton(container: HTMLElement, name: string) {
  return waitFor(() => {
    const trigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label^="Model"]'
    );

    return trigger?.textContent?.startsWith(name) ? trigger : null;
  });
}

async function openModelMenu(container: HTMLElement) {
  const trigger = await waitFor(() =>
    container.querySelector<HTMLButtonElement>('button[aria-label^="Model"]')
  );

  await act(async () => trigger.click());
}

async function typeTask(container: HTMLElement, text: string) {
  const task = await waitFor(() =>
    container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Task"]')
  );

  await act(async () => {
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(task),
      "value"
    )?.set?.call(task, text);
    const view = task.ownerDocument.defaultView;

    if (view) {
      task.dispatchEvent(new view.Event("input", { bubbles: true }));
    }
  });
}

// The app as it loads on an install whose default provider does not work: with
// no provider saved, or with one that the profile picks for itself.
async function renderOffline({
  agents = { installedAgents: ["codex"], providers: [] },
  models = catalogOnly,
  profileModel = null,
}: {
  agents?: ListCodingAgentProvidersResponse | Error;
  models?: ModelsFixture | Promise<ModelsFixture>;
  profileModel?: string | null;
} = {}) {
  const createCodeSession = spyOn(
    client,
    "createCodeSession"
  ).mockResolvedValue({ profileId: "p1", sessionId: "s4" });

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  const getModels = spyOn(client, "getModels").mockReturnValue(
    // SAFETY: The composer reads only the fields the fixtures have.
    Promise.resolve(models) as never
  );

  const listAgents = spyOn(client, "listCodingAgentProviders");

  if (agents instanceof Error) {
    listAgents.mockRejectedValue(agents);
  } else {
    listAgents.mockResolvedValue(agents);
  }

  const spies = [
    createCodeSession,
    listAgents,
    spyOn(client, "health").mockResolvedValue(
      // SAFETY: The composer reads only providerConfigured.
      { ok: true, providerConfigured: false } as never
    ),
    getModels,
    spyOn(client, "listCodeProjects").mockResolvedValue({ projects: [] }),
    spyOn(client, "startScratchCodeProject").mockResolvedValue({
      project: {
        absolutePath: "/scratch",
        branch: null,
        isGit: false,
        name: "scratch",
        path: "~/scratch",
      },
    }),
    spyOn(client, "listProfiles").mockResolvedValue({
      // SAFETY: the composer reads only isDefault and model of a profile.
      profiles: [{ id: "p1", isDefault: true, model: profileModel } as never],
    }),
  ];

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  cleanups.push(async () => {
    for (const spy of spies) {
      spy.mockRestore();
    }

    await act(async () => root.unmount());
    container.remove();
  });

  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider
          value={
            /* SAFETY: the page reads only these from the auth context. */
            {
              activeOrg: { role: "admin" },
              isAuthenticated: true,
              isLoading: false,
              user: { isPlatformAdmin: true },
            } as AuthContextValue
          }
        >
          <AppProvider>
            <MemoryRouter initialEntries={["/chat"]}>
              <Routes>
                <Route element={<CodeModeNewSession />} path="/chat" />
                <Route
                  element={<p data-testid="providers" />}
                  path="/settings/providers"
                />
                <Route element={null} path="*" />
              </Routes>
            </MemoryRouter>
          </AppProvider>
        </AuthContext.Provider>
      </QueryClientProvider>
    )
  );

  return { container, createCodeSession, getModels, listAgents, queryClient };
}

test("with nothing to run on, no session starts and the model menu opens AI providers", async () => {
  const { container, createCodeSession, getModels, queryClient } =
    await renderOffline();

  await typeTask(container, "Fix it");
  // Every list has loaded, and none has a model.
  await waitFor(
    () => getModels.mock.calls.length > 0 && queryClient.isFetching() === 0
  );

  const start = await startButton(container);

  expect(start.disabled).toBe(true);
  await act(async () => start.click());
  expect(createCodeSession).not.toHaveBeenCalled();

  await openModelMenu(container);

  const manage = await waitFor(() => menuItem("Manage providers"));

  await act(async () => manage.click());
  await waitFor(() => container.querySelector('[data-testid="providers"]'));
});

test("on an empty install, a session runs on the coding agent just added", async () => {
  const { container, createCodeSession } = await renderOffline({
    agents: codexProviders,
  });

  await typeTask(container, "Fix it");

  const start = await startButton(container);

  await waitFor(() => (start.disabled ? null : start));
  await act(async () => start.click());
  await waitFor(() => createCodeSession.mock.calls.length > 0);

  expect(createCodeSession.mock.calls[0]?.[2]).toEqual({
    agent: "codex",
    modelId: "gpt-5",
  });
});

// The profile's model, and the model picked on an earlier visit.
const onBrokenDefault: [string, string | null, string | null][] = [
  ["no model of its own", null, null],
  ["a model of the broken provider", "pv0::gpt-5.5", null],
  ["a model no provider has", "gone::old-model", null],
  ["an earlier pick of the broken provider", null, "pv0::gpt-5.5"],
];

for (const [name, profileModel, pick] of onBrokenDefault) {
  test(`with a broken default provider and ${name}, no session starts`, async () => {
    selectCodeModel(pick);

    const { container, createCodeSession, getModels, queryClient } =
      await renderOffline({ models: brokenDefault, profileModel });

    await typeTask(container, "Fix it");
    await waitFor(
      () => getModels.mock.calls.length > 0 && queryClient.isFetching() === 0
    );

    await openModelMenu(container);
    await waitFor(() => menuItem("Manage providers"));

    const start = await startButton(container);

    expect(start.disabled).toBe(true);
    expect(Boolean(menuItem("GPT-5.5"))).toBe(false);
    await act(async () => start.click());
    expect(createCodeSession).not.toHaveBeenCalled();
  });

  test(`with a broken default provider and ${name}, a session runs on the coding agent`, async () => {
    selectCodeModel(pick);

    const { container, createCodeSession } = await renderOffline({
      agents: codexProviders,
      models: brokenDefault,
      profileModel,
    });

    await typeTask(container, "Fix it");

    const start = await startButton(container);

    await waitFor(() => (start.disabled ? null : start));
    await act(async () => start.click());
    await waitFor(() => createCodeSession.mock.calls.length > 0);

    expect(createCodeSession.mock.calls[0]?.[2]).toEqual({
      agent: "codex",
      modelId: "gpt-5",
    });
  });
}

test("with a broken default provider, a session starts on another provider the user picks", async () => {
  const { container, createCodeSession } = await renderOffline({
    models: withProvider,
  });

  await typeTask(container, "Fix it");
  await openModelMenu(container);

  const sonnet = await waitFor(() => menuItem("Sonnet 4.6"));
  const start = await startButton(container);

  expect(start.disabled).toBe(true);

  await act(async () => sonnet.click());
  await act(async () => start.click());
  await waitFor(() => createCodeSession.mock.calls.length > 0);

  expect(createCodeSession.mock.calls[0]?.[1]).toBe("pv1::claude-sonnet-4-6");
});

test("a session follows a profile whose own provider works when the default does not", async () => {
  const { container, createCodeSession } = await renderOffline({
    models: withProvider,
    profileModel: "pv1::claude-sonnet-4-6",
  });

  await typeTask(container, "Fix it");
  await modelButton(container, "Sonnet 4.6");

  const start = await startButton(container);

  await act(async () => start.click());
  await waitFor(() => createCodeSession.mock.calls.length > 0);

  expect(createCodeSession.mock.calls[0]?.slice(0, 3)).toEqual([
    "/scratch",
    undefined,
    undefined,
  ]);
});

test("with a coding agent added, a session waits for the models and then follows the profile", async () => {
  const models = Promise.withResolvers<ModelsFixture>();

  const { container, createCodeSession } = await renderOffline({
    agents: codexProviders,
    models: models.promise,
    profileModel: "pv1::claude-sonnet-4-6",
  });

  await typeTask(container, "Fix it");
  await openModelMenu(container);
  await waitFor(() => menuItem("GPT-5"));

  const start = await startButton(container);

  expect(start.disabled).toBe(true);

  await act(async () => models.resolve(withProvider));
  await waitFor(() => (start.disabled ? null : start));
  await act(async () => start.click());
  await waitFor(() => createCodeSession.mock.calls.length > 0);

  expect(createCodeSession.mock.calls[0]?.[2]).toBeUndefined();
});

test("when the models fail to load, a session starts only on a coding agent the user picks", async () => {
  const models = Promise.reject(new Error("down"));
  models.catch(() => undefined);

  const { container, createCodeSession } = await renderOffline({
    agents: codexProviders,
    models,
  });

  await typeTask(container, "Fix it");
  await waitFor(() => container.querySelector('[role="alert"]'));

  const start = await startButton(container);

  expect(start.disabled).toBe(true);

  await openModelMenu(container);

  const codex = await waitFor(() => menuItem("GPT-5"));

  await act(async () => codex.click());
  expect(container.querySelector('[role="alert"]')).toBeNull();
  await act(async () => start.click());
  await waitFor(() => createCodeSession.mock.calls.length > 0);

  expect(createCodeSession.mock.calls[0]?.[2]).toEqual({
    agent: "codex",
    modelId: "gpt-5",
  });
});

test("with no provider, a failed coding agent list blocks the session until a retry works", async () => {
  const { container, listAgents } = await renderOffline({
    agents: new Error("down"),
  });

  await typeTask(container, "Fix it");

  const retry = await waitFor(() =>
    container.querySelector<HTMLButtonElement>('[role="alert"] button')
  );

  const start = await startButton(container);

  expect(start.disabled).toBe(true);

  listAgents.mockResolvedValue(codexProviders);
  await act(async () => retry.click());
  await waitFor(() => (start.disabled ? null : start));
});
