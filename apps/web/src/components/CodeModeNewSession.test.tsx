import { afterEach, expect, spyOn, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { CodeModeNewSession } from "@/components/CodeModeNewSession";
import { AppContext } from "@/context/app-context-shared";
import { client } from "@/lib/client";
import { takeCodeTask } from "@/lib/code-mode";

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

test("the permission picker starts at Ask and switches to the picked mode", async () => {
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
          <MemoryRouter>
            <CodeModeNewSession />
          </MemoryRouter>
        </AppContext.Provider>
      </QueryClientProvider>
    );
  });

  const trigger = () =>
    container.querySelector<HTMLButtonElement>(
      'button[aria-label^="Permissions"]'
    );

  expect(trigger()?.textContent).toBe("Ask");

  await act(async () => trigger()?.click());
  const fullAccess = await waitFor(() => menuItem("Full access"));
  await act(async () => fullAccess.click());

  expect(trigger()?.textContent).toBe("Full access");
  expect(trigger()?.getAttribute("aria-label")).toBe(
    "Permissions: Full access"
  );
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
    spyOn(client, "createCodeSession").mockResolvedValue({
      sessionId: "s1",
    }),
    spyOn(client, "getSession").mockResolvedValue({
      active: false,
      branchMessageIndex: null,
      channel: "code",
      createdAt: "2026-12-15T00:00:00.000Z",
      id: "s1",
      messageCount: 0,
      parentSessionId: null,
      pinned: false,
      preview: null,
      profileId: "p1",
      sortPosition: null,
      title: null,
      updatedAt: "2026-12-15T00:00:00.000Z",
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
          <MemoryRouter initialEntries={["/chat"]}>
            <Routes>
              <Route element={<CodeModeNewSession />} path="/chat" />
              <Route
                element={<p data-testid="chat">opened</p>}
                path="/chat/:profileId/:sessionId"
              />
            </Routes>
          </MemoryRouter>
        </AppContext.Provider>
      </QueryClientProvider>
    );
  });

  // The default provider's default model is picked; the user picks another.
  const modelTrigger = () =>
    container.querySelector<HTMLButtonElement>('button[aria-label^="Model"]');

  expect(modelTrigger()?.textContent).toBe("Two");

  await act(async () => modelTrigger()?.click());
  const one = await waitFor(() => menuItem("One"));
  await act(async () => one.click());

  expect(modelTrigger()?.textContent).toBe("One");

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

  expect(spies[1]).toHaveBeenCalledWith("/repo/app", "pv1::m1");
  expect(takeCodeTask("s1")).toBe("Fix the build");
  expect(takeCodeTask("s1")).toBeUndefined();
});
