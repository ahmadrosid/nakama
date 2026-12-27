import { afterEach, expect, spyOn, test } from "bun:test";
import type { ListCodingAgentProvidersResponse } from "@nakama/core/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { CodeModeNewSession } from "@/components/CodeModeNewSession";
import { AppContext } from "@/context/app-context-shared";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { client } from "@/lib/client";
import { selectCodeModel, takeCodeTask } from "@/lib/code-mode";
import { queryKeys } from "@/lib/query-keys";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }

  selectCodeModel(null);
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

// A platform admin with Codex added. `models` is the server's answer for the
// workspace, `agents` is the request that lists the coding agents, and
// `cachedAgents` is an older answer to it that the page still holds.
async function renderWithCodex({
  agents = Promise.resolve(codexProviders),
  appError = null,
  cachedAgents,
  models = catalogOnly,
  retry,
}: {
  retry?: boolean;
  appError?: string | null;
  agents?: Promise<ListCodingAgentProvidersResponse>;
  cachedAgents?: ListCodingAgentProvidersResponse;
  models?: typeof catalogOnly | typeof withProvider | null;
} = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry } },
  });

  if (cachedAgents) {
    queryClient.setQueryData(queryKeys.codingAgentProviders, cachedAgents, {
      updatedAt: 0,
    });
  }

  const createCodeSession = spyOn(
    client,
    "createCodeSession"
  ).mockResolvedValue({ profileId: "p1", sessionId: "s3" });

  const listAgents = spyOn(client, "listCodingAgentProviders").mockReturnValue(
    agents
  );

  const spies = [
    createCodeSession,
    listAgents,
    spyOn(client, "listCodeProjects").mockResolvedValue({
      projects: [
        {
          absolutePath: "/repo/app",
          branch: "main",
          isGit: true,
          name: "app",
          path: "~/repo/app",
        },
      ],
    }),
    spyOn(client, "listProfiles").mockResolvedValue({
      // SAFETY: the composer reads only isDefault and model of a profile.
      profiles: [
        { id: "p1", isDefault: true, model: "claude-sonnet-4-6" } as never,
      ],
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

  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <AppContext.Provider
          value={
            /* SAFETY: The composer reads only these from the app context. */
            { error: appError, models } as never
          }
        >
          <AuthContext.Provider
            value={
              /* SAFETY: the model picker reads only activeOrg and user. */
              {
                activeOrg: { role: "admin" },
                user: { isPlatformAdmin: true },
              } as AuthContextValue
            }
          >
            <MemoryRouter>
              <CodeModeNewSession />
            </MemoryRouter>
          </AuthContext.Provider>
        </AppContext.Provider>
      </QueryClientProvider>
    );
  });

  return { container, createCodeSession, listAgents };
}

const CODE_MODEL_KEY = "nakama-code-model";

/** Browser storage with what an earlier visit saved in it. */
function fakeStorage(saved: Record<string, string> = {}) {
  const store = new Map(Object.entries(saved));
  const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      removeItem: (key: string) => store.delete(key),
      setItem: (key: string, value: string) => store.set(key, value),
    },
  });

  cleanups.push(async () => {
    if (before) {
      Object.defineProperty(globalThis, "localStorage", before);
    } else {
      Reflect.deleteProperty(globalThis, "localStorage");
    }
  });

  return store;
}

// An install with a model provider, so a session has a default without Codex.
const withProvider = {
  ...catalogOnly,
  currentProviderId: "pv1",
  models: [
    {
      default: true,
      id: "claude-sonnet-4-6",
      name: "Sonnet 4.6",
      provider: "anthropic",
      providerId: "pv1",
    },
  ],
  providers: [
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

/** Starts the session and checks the coding agent it runs on, if any. */
async function expectStartsWith(
  start: HTMLButtonElement,
  createCodeSession: Awaited<
    ReturnType<typeof renderWithCodex>
  >["createCodeSession"],
  codingAgent?: { agent: "codex"; modelId: string }
) {
  await act(async () => start.click());
  await waitFor(() => (createCodeSession.mock.calls.length ? true : null));

  expect(createCodeSession).toHaveBeenCalledWith(
    "/repo/app",
    undefined,
    codingAgent,
    undefined
  );
}

async function typeTask(container: HTMLElement, text: string) {
  const task = await waitFor(() =>
    container.querySelector<HTMLTextAreaElement>('textarea[placeholder*="app"]')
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

test("with only a coding agent, the model menu lists its models and not the catalog", async () => {
  const { container } = await renderWithCodex();

  const modelTrigger = await waitFor(() => {
    const trigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label^="Model"]'
    );

    return trigger?.disabled === false ? trigger : null;
  });

  await act(async () => modelTrigger.click());
  await waitFor(() => menuItem("GPT-5"));

  expect(menuItem("Sonnet 4.6")).toBeUndefined();
  expect(menuItem("GPT-5.5")).toBeUndefined();
});

test("with only a coding agent, a session started with no pick runs on its model", async () => {
  const { container, createCodeSession } = await renderWithCodex();

  const modelTrigger = () =>
    container.querySelector<HTMLButtonElement>('button[aria-label^="Model"]');

  // The picker shows the model the session will run on.
  await waitFor(() =>
    modelTrigger()?.textContent === "GPT-5" ? modelTrigger() : null
  );

  await typeTask(container, "Fix it");

  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('button[aria-label="Start session"]')
      ?.click()
  );

  await waitFor(() => (createCodeSession.mock.calls.length ? true : null));

  expect(createCodeSession).toHaveBeenCalledWith(
    "/repo/app",
    undefined,
    { agent: "codex", modelId: "gpt-5" },
    undefined
  );
});

const notLoaded: [string, ListCodingAgentProvidersResponse | undefined][] = [
  ["before the coding agents load", undefined],
  [
    "while an empty coding agent list refreshes",
    { installedAgents: [], providers: [] },
  ],
];

for (const [state, cachedAgents] of notLoaded) {
  test(`with only a coding agent, a session cannot start ${state}`, async () => {
    const agents = Promise.withResolvers<ListCodingAgentProvidersResponse>();

    const { container, createCodeSession } = await renderWithCodex({
      agents: agents.promise,
      cachedAgents,
    });

    await typeTask(container, "Fix it");

    const pressEnter = () =>
      act(async () => {
        const task = container.querySelector("textarea");
        const view = task?.ownerDocument.defaultView;

        if (view) {
          task.dispatchEvent(
            new view.KeyboardEvent("keydown", { bubbles: true, key: "Enter" })
          );
        }
      });

    const start = await waitFor(() =>
      container.querySelector<HTMLButtonElement>(
        'button[aria-label="Start session"]'
      )
    );

    await pressEnter();

    expect(start.disabled).toBe(true);
    expect(createCodeSession).not.toHaveBeenCalled();

    await act(async () => agents.resolve(codexProviders));
    await waitFor(() => (start.disabled ? null : start));
    await pressEnter();
    await waitFor(() => (createCodeSession.mock.calls.length ? true : null));

    expect(createCodeSession).toHaveBeenCalledWith(
      "/repo/app",
      undefined,
      { agent: "codex", modelId: "gpt-5" },
      undefined
    );
  });
}

test("while the models are unknown, a session with no pick still follows the profile", async () => {
  const { container, createCodeSession } = await renderWithCodex({
    models: null,
  });

  // The coding agents have loaded, so the default is settled.
  await waitFor(() => {
    const trigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label^="Model"]'
    );

    return trigger?.disabled === false ? trigger : null;
  });

  await typeTask(container, "Fix it");

  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('button[aria-label="Start session"]')
      ?.click()
  );

  await waitFor(() => (createCodeSession.mock.calls.length ? true : null));

  expect(createCodeSession).toHaveBeenCalledWith(
    "/repo/app",
    undefined,
    undefined,
    undefined
  );
});

test("a session started in Ask mode asks", async () => {
  const { container, createCodeSession } = await renderWithCodex({
    models: null,
  });

  await waitFor(() => {
    const trigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label^="Model"]'
    );

    return trigger?.disabled === false ? trigger : null;
  });

  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('button[aria-label="Add"]')
      ?.click()
  );

  const permissions = await waitFor(() =>
    document.querySelector<HTMLElement>('[aria-label^="Permissions"]')
  );

  await act(async () => permissions.click());

  const ask = await waitFor(() => menuItem("Ask for approval"));

  await act(async () => ask.click());
  await typeTask(container, "Fix it");

  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('button[aria-label="Start session"]')
      ?.click()
  );

  await waitFor(() => (createCodeSession.mock.calls.length ? true : null));

  expect(createCodeSession).toHaveBeenCalledWith(
    "/repo/app",
    undefined,
    undefined,
    undefined,
    false,
    "ask"
  );
});

test("a slash at the start of a task lists the coding agent's commands", async () => {
  const read = spyOn(client, "readCodeAgentCommands").mockResolvedValue({
    commands: [
      { description: "Review the changes", name: "review" },
      { description: "Shorten the chat", name: "compact" },
    ],
  });

  cleanups.push(async () => read.mockRestore());

  const { container, createCodeSession } = await renderWithCodex();

  await waitFor(() =>
    container.querySelector('button[aria-label^="Model"]')?.textContent ===
    "GPT-5"
      ? true
      : null
  );

  // The read starts the agent, so plain text and a later slash do not ask.
  await typeTask(container, "Fix it");
  await typeTask(container, "Fix /rev");
  expect(read).not.toHaveBeenCalled();

  await typeTask(container, "/rev");

  const option = await waitFor(() =>
    container.querySelector('[role="option"]')
  );

  expect(read).toHaveBeenCalledWith("codex", "/repo/app");
  expect(option.textContent).toContain("/review");
  expect(container.querySelectorAll('[role="option"]')).toHaveLength(1);

  const task = container.querySelector("textarea");

  await act(async () => {
    task?.dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: "Enter",
      })
    );
  });

  // Enter picks the command. It does not start the session.
  expect(task?.value).toBe("/review ");
  expect(createCodeSession).not.toHaveBeenCalled();
  expect(container.querySelector('[role="option"]')).toBeNull();
});

test("a picked model is saved for the next visit", async () => {
  const store = fakeStorage();
  const { container } = await renderWithCodex({ models: withProvider });

  const modelTrigger = await modelButton(container, "Sonnet 4.6");

  await act(async () => modelTrigger.click());

  const codex = await waitFor(() => menuItem("GPT-5"));

  await act(async () => codex.click());

  expect(modelTrigger.textContent).toBe("GPT-5");
  expect(store.get(CODE_MODEL_KEY)).toBe("coding-agent:codex::gpt-5");
});

test("a saved coding agent model waits for its agent to load, then runs the session", async () => {
  fakeStorage({ [CODE_MODEL_KEY]: "coding-agent:codex::gpt-5" });

  const agents = Promise.withResolvers<ListCodingAgentProvidersResponse>();

  const { container, createCodeSession } = await renderWithCodex({
    agents: agents.promise,
    models: withProvider,
  });

  await typeTask(container, "Fix it");

  const start = await startButton(container);

  // The profile's model is ready, but it is not the one the user picked.
  expect(start.disabled).toBe(true);

  await act(async () => agents.resolve(codexProviders));
  await waitFor(() => (start.disabled ? null : start));
  await expectStartsWith(start, createCodeSession, {
    agent: "codex",
    modelId: "gpt-5",
  });
});

test("a saved model that is gone falls back to the profile's model", async () => {
  fakeStorage({ [CODE_MODEL_KEY]: "coding-agent:codex::removed" });

  const { container, createCodeSession } = await renderWithCodex({
    models: withProvider,
  });

  await typeTask(container, "Fix it");

  const start = await startButton(container);

  await waitFor(() => (start.disabled ? null : start));

  await expectStartsWith(start, createCodeSession);
});

test("a saved coding agent model that cannot load blocks the session until a retry works", async () => {
  fakeStorage({ [CODE_MODEL_KEY]: "coding-agent:codex::gpt-5" });

  const agents = Promise.reject(new Error("down"));
  agents.catch(() => undefined);

  const { container, createCodeSession, listAgents } = await renderWithCodex({
    agents,
    models: withProvider,
    retry: false,
  });

  await typeTask(container, "Fix it");

  const retry = await waitFor(() =>
    container.querySelector<HTMLButtonElement>('[role="alert"] button')
  );

  const start = await startButton(container);

  expect(start.disabled).toBe(true);
  await act(async () => start.click());
  expect(createCodeSession).not.toHaveBeenCalled();

  listAgents.mockResolvedValue(codexProviders);
  await act(async () => retry.click());
  await waitFor(() => (start.disabled ? null : start));

  expect(container.querySelector('[role="alert"]')).toBeNull();
  await expectStartsWith(start, createCodeSession, {
    agent: "codex",
    modelId: "gpt-5",
  });
});

test("a saved provider model that cannot load blocks the session until another is picked", async () => {
  fakeStorage({ [CODE_MODEL_KEY]: "pv1::claude-opus-4-6" });

  const { container } = await renderWithCodex({
    appError: "down",
    models: null,
  });

  await typeTask(container, "Fix it");
  await waitFor(() => container.querySelector('[role="alert"]'));

  const start = await startButton(container);

  expect(start.disabled).toBe(true);

  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('button[aria-label^="Model"]')
      ?.click()
  );

  const codex = await waitFor(() => menuItem("GPT-5"));

  await act(async () => codex.click());

  expect(start.disabled).toBe(false);
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

test("picking the profile's model again forgets the saved pick", async () => {
  const store = fakeStorage({ [CODE_MODEL_KEY]: "coding-agent:codex::gpt-5" });

  const { container, createCodeSession } = await renderWithCodex({
    models: withProvider,
  });

  const trigger = await modelButton(container, "GPT-5");

  await act(async () => trigger.click());

  const sonnet = await waitFor(() => menuItem("Sonnet 4.6"));

  await act(async () => sonnet.click());
  await modelButton(container, "Sonnet 4.6");

  expect(store.has(CODE_MODEL_KEY)).toBe(false);

  await typeTask(container, "Fix it");

  const start = await startButton(container);

  // No model is sent, so the session follows the profile.
  await expectStartsWith(start, createCodeSession);
});

test("/plan starts a session in plan mode with the task alone", async () => {
  fakeStorage();
  const read = spyOn(client, "readCodeAgentCommands");
  cleanups.push(async () => read.mockRestore());

  const { container, createCodeSession } = await renderWithCodex({
    models: withProvider,
  });

  await modelButton(container, "Sonnet 4.6");
  await typeTask(container, "/pla");

  // It needs no agent, so none starts to list its commands.
  expect(container.querySelector('[role="option"]')?.textContent).toContain(
    "/plan"
  );
  expect(read).not.toHaveBeenCalled();

  await typeTask(container, "/plan Fix it");
  const start = await startButton(container);
  await act(async () => start.click());

  expect(createCodeSession).toHaveBeenCalledWith(
    "/repo/app",
    undefined,
    undefined,
    undefined,
    true,
    "full"
  );
  expect(takeCodeTask("s3")).toBe("Fix it");
});

test("a bare /plan turns plan mode on for a coding agent and starts nothing", async () => {
  fakeStorage({ [CODE_MODEL_KEY]: "coding-agent:codex::gpt-5" });

  const { container, createCodeSession } = await renderWithCodex({
    models: withProvider,
  });

  await modelButton(container, "GPT-5");
  await typeTask(container, "/plan ");
  const start = await startButton(container);
  await act(async () => start.click());

  expect(createCodeSession).not.toHaveBeenCalled();
  expect(container.querySelector("textarea")?.value).toBe("");
  expect(
    container.querySelector('button[aria-pressed="true"]')?.textContent
  ).toBe("Plan");
});
