import { afterEach, expect, spyOn, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { VirtuosoMockContext } from "react-virtuoso";
import { CodeModeNewSession } from "@/components/CodeModeNewSession";
import { AppContext } from "@/context/app-context-shared";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { client } from "@/lib/client";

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
  for (let tries = 0; tries < 400; tries++) {
    const found = find();

    if (found) {
      return found;
    }

    await act(() => Bun.sleep(10));
  }

  throw new Error("Element not found");
}

test("a submitted task shows at once, and comes back when the session does not start", async () => {
  const created =
    Promise.withResolvers<
      Awaited<ReturnType<typeof client.createCodeSession>>
    >();

  const spies = [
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
    spyOn(client, "listProfiles").mockResolvedValue({ profiles: [] }),
    spyOn(client, "createCodeSession").mockImplementation(
      () => created.promise
    ),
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
          <AuthContext.Provider value={auth}>
            <MemoryRouter>
              <VirtuosoMockContext.Provider
                value={{ itemHeight: 100, viewportHeight: 2000 }}
              >
                <CodeModeNewSession />
              </VirtuosoMockContext.Provider>
            </MemoryRouter>
          </AuthContext.Provider>
        </AppContext.Provider>
      </QueryClientProvider>
    );
  });

  const taskBox = () =>
    container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Task"]');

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

  const startButton = await waitFor(() =>
    container.querySelector<HTMLButtonElement>(
      'button[aria-label="Start session"]:not(:disabled)'
    )
  );

  await act(async () => startButton.click());

  // The server has not answered yet.
  expect(spies[2]).toHaveBeenCalledTimes(1);
  await waitFor(() => (taskBox() ? null : container));
  await waitFor(() =>
    container.textContent?.includes("Fix the build") ? container : null
  );

  await act(async () => created.reject(new Error("offline")));

  const alert = await waitFor(() => container.querySelector('[role="alert"]'));

  expect(alert.textContent).toContain("offline");
  expect(taskBox()?.value).toBe("Fix the build");
});
