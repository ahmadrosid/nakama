import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import type { SessionSummary } from "@nakama/core/contract";
import { TooltipProvider } from "@nakama/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router-dom";
import { ProjectSections } from "@/components/CodeModeProjectSection";
import { CodeModeSessionSwitcher } from "@/components/CodeModeSessionSwitcher";
import { useFinishedSessionsStore } from "@/context/finished-sessions-store";
import { useRunningTurnsStore } from "@/context/running-turns-store";
import { ThemeProvider } from "@/context/theme-context";
import { useDeleteSessionMutation } from "@/hooks/use-resource-mutations";
import { client } from "@/lib/client";
import {
  setCodeGroups,
  setCodeWorktree,
  useCodeWorktree,
} from "@/lib/code-mode";
import { queryKeys } from "@/lib/query-keys";

const project = {
  absolutePath: "/repo/app",
  branch: "main",
  isGit: true,
  name: "app",
  path: "~/repo/app",
};

const worktree = { name: "app-1234", path: "/worktrees/app-1234" };

const session = (
  id: string,
  fields: Partial<SessionSummary> = {}
): SessionSummary => ({
  active: false,
  branchMessageIndex: null,
  channel: "code",
  createdAt: "2026-12-28T00:00:00Z",
  id,
  messageCount: 1,
  parentSessionId: null,
  pinned: false,
  preview: null,
  profileId: "p1",
  sortPosition: null,
  title: id,
  updatedAt: "2026-12-28T00:00:00Z",
  ...fields,
});

const list = spyOn(client, "listCodeSessions");

const trees = spyOn(client, "listCodeWorktrees");

let container: HTMLDivElement;

let root: Root;

let queryClient: QueryClient;

let location: ReturnType<typeof useLocation>;

let newWorktree: boolean;

function Location() {
  location = useLocation();
  newWorktree = useCodeWorktree();

  return null;
}

async function show(sessions: SessionSummary[]) {
  list.mockResolvedValue({ nextCursor: null, sessions });
  await act(async () => {
    queryClient.setQueryData(queryKeys.codeSessions(project.absolutePath), {
      nextCursor: null,
      sessions,
    });
  });
}

async function mount(path: string) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <TooltipProvider>
            <MemoryRouter initialEntries={[path]}>
              <Location />
              <ProjectSections
                active={project}
                failed={false}
                loading={false}
                projects={[project]}
              />
              <CodeModeSessionSwitcher projectPath={project.absolutePath} />
            </MemoryRouter>
          </TooltipProvider>
        </ThemeProvider>
      </QueryClientProvider>
    );
  });
}

const rows = () =>
  [...container.querySelectorAll("a[href^='/chat/']")].map(
    (row) => row.querySelector(".truncate")?.textContent ?? ""
  );

async function waitFor(check: () => boolean | undefined) {
  const deadline = Date.now() + 1000;

  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error("The page did not change in time");
    }

    await act(() => new Promise<void>((resolve) => setTimeout(resolve)));
  }
}

const running = () => container.textContent?.includes("Running");

const finished = () => container.textContent?.includes("Finished");

beforeEach(() => {
  trees.mockResolvedValue({ worktrees: [] });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  queryClient = new QueryClient();
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
    setCodeGroups(false);
    useFinishedSessionsStore.setState({ sessionIds: [] });
    useRunningTurnsStore.setState({ sessionIds: [] });
  });
  container.remove();
  queryClient.clear();
  list.mockReset();
  trees.mockReset();
});

test("the setting groups sessions, and Ctrl+Tab keeps the sidebar's order", async () => {
  await show([
    session("newest", { worktree }),
    session("local"),
    session("oldest", { worktree }),
  ]);
  await mount("/chat");
  expect(rows()).toEqual(["newest", "local", "oldest"]);
  expect(container.textContent).not.toContain("app-1234");

  await act(async () => setCodeGroups(true));
  expect(rows()).toEqual(["local", "newest", "oldest"]);
  expect(
    [...container.querySelectorAll("ul[aria-label]")].map((group) =>
      group.getAttribute("aria-label")
    )
  ).toEqual(["Local", "app-1234"]);

  await act(async () => {
    window.dispatchEvent(
      new window.KeyboardEvent("keydown", { ctrlKey: true, key: "Tab" })
    );
  });
  expect(
    [...document.querySelectorAll('ul[aria-label="Switch session"] li')].map(
      (row) => row.textContent
    )
  ).toEqual(rows());
});

test("a project with no worktree has no groups", async () => {
  await show([session("one"), session("two")]);
  await mount("/chat");
  await act(async () => setCodeGroups(true));
  expect(rows()).toEqual(["one", "two"]);
  expect(container.querySelector('ul[aria-label="Local"]')).toBeNull();
});

test("a worktree with no session has a group", async () => {
  trees.mockResolvedValue({
    worktrees: [
      {
        absolutePath: "/worktrees/app-empty",
        branch: "nakama/empty",
        missing: false,
        name: "empty",
        running: false,
        sessionCount: 0,
      },
    ],
  });
  await show([session("one")]);
  await mount("/chat");
  expect(trees).not.toHaveBeenCalled();

  await act(async () => setCodeGroups(true));
  await waitFor(() => container.textContent?.includes("empty"));
  expect(rows()).toEqual(["one"]);
});

test("deleting the last session takes its removed worktree off the sidebar", async () => {
  const remove = spyOn(client, "deleteSession").mockResolvedValue(undefined);
  trees.mockResolvedValue({
    worktrees: [
      {
        absolutePath: worktree.path,
        branch: "nakama/1234",
        missing: false,
        name: worktree.name,
        running: false,
        sessionCount: 1,
      },
    ],
  });
  await show([session("one", { worktree })]);
  await mount("/chat");
  await act(async () => setCodeGroups(true));
  await waitFor(() => trees.mock.calls.length > 0);
  expect(container.textContent).toContain(worktree.name);

  let deletion: ReturnType<typeof useDeleteSessionMutation> | undefined;

  function Probe() {
    deletion = useDeleteSessionMutation();

    return null;
  }

  const probe = createRoot(document.createElement("div"));
  await act(async () =>
    probe.render(
      <QueryClientProvider client={queryClient}>
        <Probe />
      </QueryClientProvider>
    )
  );

  trees.mockResolvedValue({ worktrees: [] });
  list.mockResolvedValue({ nextCursor: null, sessions: [] });
  await act(async () => {
    await deletion?.mutateAsync("one");
  });
  await waitFor(() => !container.textContent?.includes(worktree.name));

  await act(async () => probe.unmount());
  remove.mockRestore();
});

test("a new session from a group starts in its worktree", async () => {
  await show([session("one", { worktree })]);
  await mount("/chat/p1/other");
  await act(async () => setCodeGroups(true));

  const start = container.querySelector<HTMLButtonElement>(
    'button[aria-label="New session in app-1234"]'
  );

  await act(async () => start?.click());
  expect(location.pathname).toBe("/chat");
  expect(location.state).toEqual({
    worktree: { name: "app-1234", projectPath: project.path },
  });
});

test("a new session from the Local group works in the project", async () => {
  await show([session("one", { worktree })]);
  await mount("/chat/p1/other");
  await act(async () => {
    setCodeGroups(true);
    setCodeWorktree(true);
  });
  expect(newWorktree).toBe(true);

  const start = container.querySelector<HTMLButtonElement>(
    'button[aria-label="New session in Local"]'
  );

  await act(async () => start?.click());
  expect(location.pathname).toBe("/chat");
  expect(newWorktree).toBe(false);
});

test("Remove worktree leaves an open chat that the sidebar does not show", async () => {
  const status = spyOn(client, "getCodeWorktreeStatus").mockResolvedValue({
    branch: "nakama/1234",
    changedFiles: [],
    changedFilesCount: 0,
    commitsOnNoBranch: 0,
    missing: false,
    running: false,
    sessionCount: 2,
    snapshot: "seen",
    submodules: false,
  });

  const remove = spyOn(client, "removeCodeWorktree").mockResolvedValue({
    sessionIds: ["one", "hidden"],
  });

  const find = async (text: string) => {
    let found: HTMLElement | undefined;
    await waitFor(() => {
      found = [
        ...document.querySelectorAll<HTMLElement>("button, [role=menuitem]"),
      ].find(
        (item) => item.textContent === text && !item.hasAttribute("disabled")
      );

      return found !== undefined;
    });

    return found;
  };

  await show([session("one", { worktree })]);
  await mount("/chat/p1/hidden");
  await act(async () => setCodeGroups(true));

  const title = container.querySelector(`span[title="${worktree.path}"]`);

  await act(async () =>
    title?.dispatchEvent(
      new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true })
    )
  );

  for (const text of ["Remove worktree", "Remove"]) {
    const item = await find(text);
    await act(async () => item?.click());
  }

  await waitFor(() => location.pathname === "/chat");
  expect(remove).toHaveBeenCalledWith("/repo/app", worktree.name, "seen");
  status.mockRestore();
  remove.mockRestore();
});

test("a session that finishes out of view gets a dot until it opens", async () => {
  await show([session("one", { active: true })]);
  await mount("/chat");
  expect(finished()).toBe(false);

  await show([session("one")]);
  await waitFor(finished);

  const row = container.querySelector<HTMLAnchorElement>(
    "a[href='/chat/p1/one']"
  );

  await act(async () => row?.click());
  expect(finished()).toBe(false);
  expect(useFinishedSessionsStore.getState().sessionIds).toEqual([]);
});

test("a turn this window sent counts too, and a new turn takes the dot away", async () => {
  await show([session("one")]);
  await mount("/chat");
  await act(async () => useRunningTurnsStore.getState().startTurn("one"));
  await act(async () => useRunningTurnsStore.getState().endTurn("one"));
  expect(finished()).toBe(true);

  await act(async () => useRunningTurnsStore.getState().startTurn("one"));
  expect(finished()).toBe(false);
});

test("a session that finishes while it is open gets no dot", async () => {
  await show([session("one", { active: true })]);
  await mount("/chat/p1/one");
  expect(running()).toBe(true);
  await show([session("one")]);
  await waitFor(() => !running());
  expect(useFinishedSessionsStore.getState().sessionIds).toEqual([]);
});
