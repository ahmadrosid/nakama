import { afterEach, expect, spyOn, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { CodeModeNewSession } from "@/components/CodeModeNewSession";
import { createSession } from "@/components/CodeModeNewSessionModel";
import { AppContext } from "@/context/app-context-shared";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { chatComposerDraftKey, readComposerDraft } from "@/lib/chat-history";
import { client } from "@/lib/client";

// SAFETY: the page reads only activeOrg and user from the auth context.
const auth = {
  activeOrg: { id: "org-1", role: "member" },
  user: { id: "user-1", isPlatformAdmin: false },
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

async function type(box: HTMLTextAreaElement, text: string) {
  await act(async () => {
    const setValue = Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(box),
      "value"
    )?.set;

    setValue?.call(box, text);
    const view = box.ownerDocument.defaultView;

    if (view) {
      box.dispatchEvent(new view.Event("input", { bubbles: true }));
    }
  });
}

/** Submits "Fix the build" and types "Then lint" while the session starts. */
async function submitTask() {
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
              <CodeModeNewSession />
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

  await type(task, "Fix the build");

  const startButton = await waitFor(() =>
    container.querySelector<HTMLButtonElement>(
      'button[aria-label="Start session"]:not(:disabled)'
    )
  );

  await act(async () => startButton.click());

  // The server has not answered yet.
  expect(spies[2]).toHaveBeenCalledTimes(1);
  await waitFor(() =>
    container.textContent?.includes("Fix the build") ? container : null
  );

  // The composer stays, empty, and cannot send yet.
  const composer = await waitFor(() => {
    const box = taskBox();

    return box?.value === "" ? box : null;
  });

  expect(
    container.querySelector<HTMLButtonElement>(
      'button[aria-label="Start session"]'
    )?.disabled
  ).toBe(true);
  await type(composer, "Then lint");

  // Nothing is measured here, so this is the first paint: not hidden either.
  expect(container.querySelector('[style*="visibility: hidden"]')).toBeNull();

  return { container, created, taskBox };
}

test("text typed while the session starts opens in the chat's composer", async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

  // Bun has no storage of its own.
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: window.localStorage,
  });

  cleanups.push(async () => {
    window.localStorage.clear();

    if (previous) {
      Object.defineProperty(globalThis, "localStorage", previous);
    } else {
      Reflect.deleteProperty(globalThis, "localStorage");
    }
  });

  const { created } = await submitTask();
  const key = chatComposerDraftKey("user-1", "org-1", "profile-1", "session-1");

  await act(async () =>
    created.resolve({ profileId: "profile-1", sessionId: "session-1" })
  );
  await waitFor(() => readComposerDraft(key) || null);

  expect(readComposerDraft(key)).toBe("Then lint");
});

test("a submitted task comes back when the session does not start", async () => {
  const { container, created, taskBox } = await submitTask();

  await act(async () => created.reject(new Error("offline")));

  const alert = await waitFor(() => container.querySelector('[role="alert"]'));

  expect(alert.textContent).toContain("offline");
  expect(taskBox()?.value).toBe("Fix the build\n\nThen lint");
});

test("a coding agent's session starts in plan mode, without a permission mode", async () => {
  const create = spyOn(client, "createCodeSession").mockResolvedValue({
    profileId: "profile-1",
    sessionId: "session-1",
  });

  cleanups.push(async () => create.mockRestore());

  await createSession("/repo/app", "coding-agent:codex::gpt-5", "high", true);

  // The server refuses a permission mode for a coding agent.
  expect(create).toHaveBeenCalledWith(
    "/repo/app",
    undefined,
    { agent: "codex", effort: "high", modelId: "gpt-5" },
    undefined,
    true,
    undefined
  );
});
