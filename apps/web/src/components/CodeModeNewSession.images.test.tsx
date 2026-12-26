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
import { takeCodeFiles, takeCodeTask } from "@/lib/code-mode";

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

test("a pasted image goes with the task to the new session", async () => {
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
    spyOn(client, "listProfiles").mockResolvedValue({
      // SAFETY: the composer reads only isDefault and model of a profile.
      profiles: [{ id: "p1", isDefault: true, model: "pv1::m1" } as never],
    }),
    spyOn(client, "createCodeSession").mockResolvedValue({
      profileId: "p1",
      sessionId: "s-img",
    }),
    spyOn(client, "getThinkingSettings").mockResolvedValue({
      effort: "high",
      enabled: true,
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
                    default: true,
                    id: "m1",
                    name: "One",
                    provider: "openai",
                    providerId: "pv1",
                  },
                ],
                provider: null,
                providers: [
                  {
                    createdAt: "",
                    hasApiKey: true,
                    id: "pv1",
                    label: "OpenAI",
                    modelCount: 1,
                    type: "openai",
                  },
                ],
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

  const task = await waitFor(() =>
    container.querySelector<HTMLTextAreaElement>('textarea[placeholder*="app"]')
  );

  // The user pastes a screenshot, with no task typed.
  await act(async () => {
    const view = task.ownerDocument.defaultView;

    if (!view) {
      throw new Error("The box has no window");
    }

    // happy-dom reads only its own Blob type.
    const image = new view.File(
      [new view.Blob([new Uint8Array([1, 2, 3])], { type: "image/png" })],
      "shot.png",
      { type: "image/png" }
    );

    const paste = new view.Event("paste", { bubbles: true, cancelable: true });

    Object.defineProperty(paste, "clipboardData", {
      value: {
        items: [{ kind: "file", getAsFile: () => image }],
      },
    });

    task.dispatchEvent(paste);
  });

  await waitFor(() => container.querySelector('img[alt="shot.png"]'));

  const start = await waitFor(() =>
    container.querySelector<HTMLButtonElement>(
      'button[aria-label="Start session"]:not([disabled])'
    )
  );

  await act(async () => start.click());
  await waitFor(() => container.querySelector('[data-testid="chat"]'));

  expect(takeCodeTask("s-img")).toBe("");
  expect(takeCodeFiles("s-img")).toMatchObject([
    { filename: "shot.png", mediaType: "image/png" },
  ]);
  expect(takeCodeFiles("s-img")).toEqual([]);
});
