import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { CodeModeNewSession } from "@/components/CodeModeNewSession";
import { AppContext } from "@/context/app-context-shared";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { client } from "@/lib/client";
import { selectCodeProject, setCodeWorktree } from "@/lib/code-mode";
import { queryKeys } from "@/lib/query-keys";

// SAFETY: the model picker reads only activeOrg and user from the auth context.
const auth = {
  activeOrg: { role: "member" },
  user: { isPlatformAdmin: false },
} as AuthContextValue;

const project = {
  absolutePath: "/repo/app",
  branch: "main",
  isGit: true,
  name: "app",
  path: "~/app",
};

const shared = {
  worktree: { name: "app-1234", projectPath: "~/app" },
};

const tree = {
  absolutePath: "/worktrees/app-1234",
  branch: "nakama/app-1234",
  missing: false,
  name: "app-1234",
  running: false,
  sessionCount: 1,
};

const create = spyOn(client, "createCodeSession");

const list = spyOn(client, "listCodeProjects");

const trees = spyOn(client, "listCodeWorktrees");

const branches = spyOn(client, "listCodeBranches");

let container: HTMLDivElement;

let root: Root;

let queryClient: QueryClient;

let navigate: ReturnType<typeof useNavigate>;

function Navigate() {
  navigate = useNavigate();

  return null;
}

beforeEach(() => {
  create.mockImplementation(() => new Promise(() => undefined));
  trees.mockResolvedValue({ worktrees: [tree] });
  list.mockResolvedValue({ projects: [project] });
  branches.mockResolvedValue({
    branches: [],
    changedFiles: [],
    changedFilesCount: 0,
    current: "nakama/app-1234",
    main: "main",
    running: false,
  });
  queryClient = new QueryClient();
  selectCodeProject("~/app");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
    setCodeWorktree(false);
  });
  container.remove();
  create.mockReset();
  list.mockReset();
  trees.mockReset();
  branches.mockReset();
});

async function waitFor<T>(find: () => T | null | undefined): Promise<T> {
  const deadline = Date.now() + 4000;

  while (Date.now() < deadline) {
    const found = find();

    if (found) {
      return found;
    }

    await act(() => new Promise<void>((resolve) => setTimeout(resolve)));
  }

  throw new Error("Element not found");
}

const button = (label: string) =>
  waitFor(() =>
    container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  );

async function mount(state: typeof shared | null) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <AppContext.Provider
          value={
            /* SAFETY: The composer reads only models from the app context. */
            { models: null } as never
          }
        >
          <AuthContext.Provider value={auth}>
            <MemoryRouter initialEntries={[{ pathname: "/chat", state }]}>
              <Navigate />
              <CodeModeNewSession />
            </MemoryRouter>
          </AuthContext.Provider>
        </AppContext.Provider>
      </QueryClientProvider>
    );
  });
}

async function start() {
  const box = await waitFor(() =>
    container.querySelector<HTMLTextAreaElement>("textarea")
  );

  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      "value"
    )?.set?.call(box, "Do it");
    box.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await act(async () => {
    box.dispatchEvent(
      new window.KeyboardEvent("keydown", { bubbles: true, key: "Enter" })
    );
  });
  await waitFor(() => create.mock.calls.length > 0);
}

test("a session from a group starts in that worktree and shows it at once", async () => {
  await mount(shared);
  await button("Runs on: app-1234");
  await button("Branch: nakama/app-1234");
  expect(branches.mock.calls[0]?.[0]).toEqual({
    projectPath: "/repo/app",
    worktree: "app-1234",
  });

  await start();
  expect(create.mock.calls[0]?.at(-1)).toEqual({ name: "app-1234" });
  await waitFor(() => container.textContent?.includes("Worktree"));
  expect(container.textContent).toContain("app");
});

test("Local leaves the shared worktree, also with a worktree for each session", async () => {
  setCodeWorktree(true);
  await mount(shared);

  const trigger = await button("Runs on: app-1234");
  await act(async () => trigger.click());

  const local = await waitFor(() =>
    [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Localmain"
    )
  );

  await act(async () => local.click());
  await button("Runs on: Local");
  await button("Branch: main");
});

test("a Local session shows its project and branch while it starts", async () => {
  await mount(null);
  await button("Branch: main");
  await start();
  await waitFor(
    () =>
      container.querySelector('[title="main"]') &&
      container.querySelector('[title="Local"]')
  );
});

test("a removed worktree is no longer picked, and the setting stays", async () => {
  setCodeWorktree(true);
  await mount(shared);
  await button("Runs on: app-1234");
  await waitFor(() => trees.mock.calls.length > 0);

  trees.mockResolvedValue({ worktrees: [] });
  await act(async () => {
    await queryClient.invalidateQueries({
      queryKey: queryKeys.codeWorktrees(project.absolutePath),
    });
  });
  await button("Runs on: Worktree");

  await start();
  expect(create.mock.calls[0]?.at(-1)).toBe(true);
});

test("a new session in a worktree replaces Start from scratch", async () => {
  await mount(null);

  const picker = await waitFor(() =>
    [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "app"
    )
  );

  await act(async () => picker.click());

  const scratch = await waitFor(() =>
    [...document.querySelectorAll<HTMLElement>("[role=option]")].find(
      (item) => item.textContent === "Start from scratch"
    )
  );

  await act(async () => scratch.click());
  await waitFor(() => !container.querySelector('[aria-label^="Branch:"]'));

  await act(async () => navigate("/chat", { state: shared }));
  await button("Runs on: app-1234");
  await start();
  expect(create.mock.calls[0]?.[0]).toBe("/repo/app");
  expect(create.mock.calls[0]?.at(-1)).toEqual({ name: "app-1234" });
});
