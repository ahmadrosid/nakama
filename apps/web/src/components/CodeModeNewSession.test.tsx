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

// SAFETY: the model picker reads only activeOrg and user from the auth context.
const auth = {
  activeOrg: { role: "member" },
  user: { isPlatformAdmin: false },
} as AuthContextValue;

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

test("starting a session creates a code chat with the picked model, opens it and queues the task", async () => {
  const spies = [
    spyOn(client, "listCodeProjects").mockResolvedValue({
      projects: [
        {
          absolutePath: "/repo/app",
          branch: "main",
          name: "app",
          path: "~/repo/app",
        },
      ],
    }),
    spyOn(client, "listProfiles").mockResolvedValue({
      // SAFETY: the composer reads only isDefault and model of a profile.
      profiles: [{ id: "p1", isDefault: true, model: "pv1::m1" } as never],
    }),
    spyOn(client, "createCodeSession").mockResolvedValue({
      profileId: "p1",
      sessionId: "s1",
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
      <QueryClientProvider client={new QueryClient()}>
        <AppContext.Provider
          value={
            /* SAFETY: The composer reads only models from the app context. */
            {
              models: {
                currentProviderId: "pv1",
                displayName: null,
                models: [
                  {
                    id: "m1",
                    name: "One",
                    provider: "openai",
                    providerId: "pv1",
                  },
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
              },
            } as never
          }
        >
          <AuthContext.Provider value={auth}>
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

  // With no pick the picker shows the profile's model; the user picks another.
  const modelTrigger = () =>
    container.querySelector<HTMLButtonElement>('button[aria-label^="Model"]');

  await waitFor(() =>
    modelTrigger()?.textContent === "One" ? modelTrigger() : null
  );

  await act(async () => modelTrigger()?.click());
  const two = await waitFor(() => menuItem("Two"));
  await act(async () => two.click());

  expect(modelTrigger()?.textContent).toBe("Two");

  const task = await waitFor(() =>
    container.querySelector<HTMLTextAreaElement>('textarea[placeholder*="app"]')
  );

  await act(async () => {
    const setValue = Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(task),
      "value"
    )?.set;

    setValue?.call(task, "Fix the build");
    const view = task.ownerDocument.defaultView;

    if (view) {
      task.dispatchEvent(new view.Event("input", { bubbles: true }));
    }
  });

  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('button[aria-label="Start session"]')
      ?.click()
  );

  await waitFor(() => container.querySelector('[data-testid="chat"]'));

  expect(spies[2]).toHaveBeenCalledWith("/repo/app", "pv1::m2", undefined);
  expect(takeCodeTask("s1")).toBe("Fix the build");
  expect(takeCodeTask("s1")).toBeUndefined();
});

test("a platform admin can start a code chat on a coding agent model", async () => {
  const spies = [
    spyOn(client, "listCodeProjects").mockResolvedValue({
      projects: [
        {
          absolutePath: "/repo/app",
          branch: "main",
          name: "app",
          path: "~/repo/app",
        },
      ],
    }),
    spyOn(client, "listProfiles").mockResolvedValue({ profiles: [] }),
    spyOn(client, "listCodingAgentProviders").mockResolvedValue({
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
    }),
    spyOn(client, "createCodeSession").mockResolvedValue({
      profileId: "p1",
      sessionId: "s2",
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
      <QueryClientProvider client={new QueryClient()}>
        <AppContext.Provider
          value={
            /* SAFETY: The composer reads only models from the app context. */
            { models: null } as never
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

  const modelTrigger = await waitFor(() => {
    const trigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label^="Model"]'
    );

    return trigger?.disabled === false ? trigger : null;
  });

  await act(async () => modelTrigger.click());
  const model = await waitFor(() => menuItem("GPT-5"));
  await act(async () => model.click());

  const task = await waitFor(() =>
    container.querySelector<HTMLTextAreaElement>('textarea[placeholder*="app"]')
  );

  await act(async () => {
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(task),
      "value"
    )?.set?.call(task, "Fix it");
    const view = task.ownerDocument.defaultView;

    if (view) {
      task.dispatchEvent(new view.Event("input", { bubbles: true }));
    }
  });

  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('button[aria-label="Start session"]')
      ?.click()
  );

  await waitFor(() => (spies[3]?.mock.calls.length ? true : null));

  expect(spies[3]).toHaveBeenCalledWith("/repo/app", undefined, {
    agent: "codex",
    modelId: "gpt-5",
  });
});
