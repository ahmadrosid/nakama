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
import { queryKeys } from "@/lib/query-keys";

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
  cachedAgents,
  models = catalogOnly,
}: {
  agents?: Promise<ListCodingAgentProvidersResponse>;
  cachedAgents?: ListCodingAgentProvidersResponse;
  models?: typeof catalogOnly | null;
} = {}) {
  const queryClient = new QueryClient();

  if (cachedAgents) {
    queryClient.setQueryData(queryKeys.codingAgentProviders, cachedAgents, {
      updatedAt: 0,
    });
  }

  const createCodeSession = spyOn(
    client,
    "createCodeSession"
  ).mockResolvedValue({ profileId: "p1", sessionId: "s3" });

  const spies = [
    createCodeSession,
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
    spyOn(client, "listCodingAgentProviders").mockReturnValue(agents),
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
            /* SAFETY: The composer reads only models from the app context. */
            { models } as never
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

  return { container, createCodeSession };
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
