import { afterEach, expect, spyOn, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { CodeModeNewSession } from "@/components/CodeModeNewSession";
import { AppContext } from "@/context/app-context-shared";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { client } from "@/lib/client";
import { takeCodeTask } from "@/lib/code-mode";
import { queryKeys } from "@/lib/query-keys";

// SAFETY: the model picker reads only activeOrg and user from the auth context.
const auth = {
  activeOrg: { role: "member" },
  user: { isPlatformAdmin: false },
} as AuthContextValue;

const admin = { ...auth, user: { ...auth.user!, isPlatformAdmin: true } };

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

function menuItem(title: string) {
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (element) => element.textContent?.startsWith(title)
  );
}

test("the permission picker shows Full access and stays off, since code chats do not ask yet", async () => {
  const spy = spyOn(client, "listCodeProjects").mockResolvedValue({
    projects: [],
  });

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  cleanups.push(async () => {
    spy.mockRestore();

    await act(async () => root.unmount());
    container.remove();
  });

  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <AppContext.Provider
          value={
            /* SAFETY: The composer reads only models from the app context. */
            { models: null } as never
          }
        >
          <AuthContext.Provider value={auth}>
            <MemoryRouter>
              <CodeModeNewSession />
            </MemoryRouter>
          </AuthContext.Provider>
        </AppContext.Provider>
      </QueryClientProvider>
    );
  });

  const trigger = () =>
    container.querySelector<HTMLButtonElement>(
      'button[aria-label^="Permissions"]'
    );

  expect(trigger()?.textContent).toBe("Full access");
  expect(trigger()?.disabled).toBe(true);
});

const PROJECT = {
  absolutePath: "/repo/app",
  branch: "main",
  name: "app",
  path: "~/repo/app",
};

const MODELS = {
  currentProviderId: "pv1",
  displayName: null,
  models: [
    { id: "m1", name: "One", provider: "openai", providerId: "pv1" },
    {
      default: true,
      id: "m2",
      name: "Two",
      provider: "openai",
      providerId: "pv1",
    },
  ],
  provider: null,
  providers: [],
};

async function renderNewSession(
  sessionAuth: AuthContextValue = auth,
  models = MODELS,
  cacheAgents = false
) {
  const spies = {
    codingAgents: spyOn(client, "listCodingAgentProviders").mockResolvedValue({
      installedAgents: ["codex"],
      providers: [
        {
          acpAgent: { args: [], command: "codex" },
          agent: "codex",
          createdAt: "2026-12-01T00:00:00Z",
          enabledModelIds: ["m2"],
          label: "Codex",
          modelEfforts: {},
          models: [{ efforts: [], id: "m2", name: "Two" }],
        },
      ],
    }),
    create: spyOn(client, "createCodeSession").mockResolvedValue({
      profileId: "p1",
      sessionId: "s1",
    }),
    profiles: spyOn(client, "listProfiles").mockResolvedValue({
      // SAFETY: the composer reads only isDefault and model of a profile.
      profiles: [{ id: "p1", isDefault: true, model: "pv1::m1" } as never],
    }),
    projects: spyOn(client, "listCodeProjects").mockResolvedValue({
      projects: [PROJECT],
    }),
  };

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  cleanups.push(async () => {
    for (const spy of Object.values(spies)) {
      spy.mockRestore();
    }

    await act(async () => root.unmount());
    container.remove();
  });

  const queryClient = new QueryClient();

  if (cacheAgents) {
    queryClient.setQueryData(
      queryKeys.codingAgentProviders,
      await client.listCodingAgentProviders()
    );
    spies.codingAgents.mockClear();
  }

  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <AppContext.Provider
          value={
            /* SAFETY: The composer reads only models from the app context. */
            { models } as never
          }
        >
          <AuthContext.Provider value={sessionAuth}>
            <MemoryRouter initialEntries={["/chat"]}>
              <Routes>
                <Route element={<CodeModeNewSession />} path="/chat" />
                <Route
                  element={<p data-testid="chat">opened</p>}
                  path="/chat/:profileId/:sessionId"
                />
              </Routes>
            </MemoryRouter>
          </AuthContext.Provider>
        </AppContext.Provider>
      </QueryClientProvider>
    );
  });

  const modelTrigger = () =>
    container.querySelector<HTMLButtonElement>('button[aria-label^="Model"]');

  const typeTask = async (text: string) => {
    const task = await waitFor(() =>
      container.querySelector<HTMLTextAreaElement>(
        'textarea[placeholder*="app"]'
      )
    );

    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(
        Object.getPrototypeOf(task),
        "value"
      )?.set;

      setValue?.call(task, text);
      const view = task.ownerDocument.defaultView;

      if (view) {
        task.dispatchEvent(new view.Event("input", { bubbles: true }));
      }
    });
  };

  const startSession = () =>
    act(async () =>
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Start session"]')
        ?.click()
    );

  return { container, modelTrigger, spies, startSession, typeTask };
}

test("starting a session creates a code chat with the picked model, opens it and queues the task", async () => {
  const { container, modelTrigger, spies, startSession, typeTask } =
    await renderNewSession();

  // With no pick the picker shows the profile's model; the user picks another.
  await waitFor(() =>
    modelTrigger()?.textContent === "One" ? modelTrigger() : null
  );

  await act(async () => modelTrigger()?.click());
  const two = await waitFor(() => menuItem("Two"));
  await act(async () => two.click());

  expect(modelTrigger()?.textContent).toBe("Two");

  await typeTask("Fix the build");
  await startSession();

  await waitFor(() => container.querySelector('[data-testid="chat"]'));

  expect(spies.create).toHaveBeenCalledWith("/repo/app", "pv1::m2");
  expect(takeCodeTask("s1")).toBe("Fix the build");
  expect(takeCodeTask("s1")).toBeUndefined();

  expect(spies.codingAgents).not.toHaveBeenCalled();
});

test("a cached agent from a former admin cannot hide the native setup catalog", async () => {
  const { modelTrigger, spies } = await renderNewSession(
    auth,
    {
      ...MODELS,
      currentProviderId: "",
      models: [{ ...MODELS.models[0]!, providerId: "" }],
    },
    true
  );

  await act(async () => modelTrigger()?.click());
  expect(menuItem("One")).toBeDefined();
  expect(menuItem("Two")).toBeUndefined();
  expect(spies.codingAgents).not.toHaveBeenCalled();
});

test("an agent-only install hides the unconfigured catalog and requires an explicit pick", async () => {
  const { container, modelTrigger, typeTask, spies, startSession } =
    await renderNewSession(admin, {
      ...MODELS,
      currentProviderId: "",
      models: [{ ...MODELS.models[0]!, providerId: "" }],
    });

  await typeTask("Fix the build");
  await startSession();
  expect(spies.create).not.toHaveBeenCalled();
  await act(async () => modelTrigger()?.click());
  const choice = await waitFor(() => menuItem("Two"));
  expect(menuItem("One")).toBeUndefined();
  await act(async () => choice.click());
  expect(
    container.querySelector('button[aria-label^="Permissions"]')
  ).toBeNull();
  await startSession();
  await waitFor(() => container.querySelector('[data-testid="chat"]'));
  expect(spies.create).toHaveBeenCalledWith("/repo/app", {
    agent: "codex",
    modelId: "m2",
  });
  takeCodeTask("s1");
});

test("a platform admin picks a coding agent's model, and the chat starts on that agent", async () => {
  const { container, modelTrigger, spies, startSession, typeTask } =
    await renderNewSession(admin);

  await waitFor(() =>
    modelTrigger()?.textContent === "One" ? modelTrigger() : null
  );

  await act(async () => modelTrigger()?.click());

  const codexHeading = await waitFor(() =>
    [...document.querySelectorAll<HTMLElement>("div")].find(
      (element) => element.textContent === "Codex"
    )
  );

  const items = [
    ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
  ].filter((element) => element.textContent?.startsWith("Two"));

  expect(items).toHaveLength(2);

  const nodes = [...document.querySelectorAll<HTMLElement>("div")];

  const codexTwo = items.find(
    (item) => nodes.indexOf(item) > nodes.indexOf(codexHeading)
  );

  await act(async () => codexTwo?.click());

  expect(modelTrigger()?.textContent).toContain("Codex");

  await typeTask("Fix the build");
  await startSession();

  await waitFor(() => container.querySelector('[data-testid="chat"]'));

  expect(spies.create).toHaveBeenCalledWith("/repo/app", {
    agent: "codex",
    modelId: "m2",
  });
});
