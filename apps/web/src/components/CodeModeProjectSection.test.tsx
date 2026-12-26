import { afterEach, expect, spyOn, test } from "bun:test";
import type {
  CodeSessionPullRequestState,
  SessionSummary,
} from "@nakama/core/contract";
import { TooltipProvider } from "@nakama/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { ProjectSections } from "@/components/CodeModeProjectSection";
import {
  NO_SESSION_FILTER,
  type SessionFilter,
} from "@/components/CodeModeSessionFilter";
import { ThemeProvider } from "@/context/theme-context";
import { client } from "@/lib/client";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

async function waitFor(check: () => boolean | undefined) {
  for (let tries = 0; tries < 50; tries++) {
    if (check()) {
      return;
    }

    await act(() => Bun.sleep(10));
  }

  throw new Error("The page did not change in time");
}

const url = (number: number) => `https://github.com/acme/app/pull/${number}`;

const projects = ["one", "two"].map((name) => ({
  absolutePath: `/repo/${name}`,
  branch: "main",
  isGit: true,
  name,
  path: `~/repo/${name}`,
}));

/** Each project's chats, with the number of the pull request each one made. */
async function renderSections(
  chats: Record<string, Record<string, number>>,
  fields: Record<string, Partial<SessionSummary>> = {}
) {
  const list = spyOn(client, "listCodeSessions").mockImplementation((path) =>
    Promise.resolve({
      nextCursor: null,
      sessions: Object.entries(chats[path] ?? {}).map(
        ([id, number]) =>
          // SAFETY: a row reads only these fields of a session.
          ({
            active: false,
            id,
            profileId: "p1",
            pullRequestUrl: number ? url(number) : null,
            title: id,
            ...fields[id],
          }) as SessionSummary
      ),
    })
  );

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const queryClient = new QueryClient();

  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
    list.mockRestore();
  });

  const render = (
    activeIndex: number,
    searchQuery?: string,
    filter = NO_SESSION_FILTER
  ) =>
    act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <ThemeProvider>
            <TooltipProvider>
              <MemoryRouter>
                <ProjectSections
                  active={projects[activeIndex]}
                  failed={false}
                  filter={filter}
                  loading={false}
                  projects={projects}
                  searchQuery={searchQuery}
                />
              </MemoryRouter>
            </TooltipProvider>
          </ThemeProvider>
        </QueryClientProvider>
      );
    });

  await render(0);

  return {
    container,
    icon: (id: string) =>
      container.querySelector(`a[href$="/${id}"] [aria-label*="ull request"]`),
    render,
  };
}

function mockStates(
  read: (path: string) => Record<string, CodeSessionPullRequestState>
) {
  const spy = spyOn(client, "getCodeSessionPullRequests").mockImplementation(
    async (path) => ({ states: read(path) })
  );

  cleanups.push(async () => spy.mockRestore());

  return spy;
}

test("a chat with a pull request shows its state, and the others show no icon", async () => {
  const read = mockStates(() => ({
    [url(1)]: "open",
    [url(2)]: "merged",
    [url(3)]: "failing",
    [url(4)]: "closed",
  }));

  const { icon } = await renderSections({
    "/repo/one": {
      closed: 4,
      failing: 3,
      merged: 2,
      none: 0,
      open: 1,
      unknown: 5,
    },
    "/repo/two": { other: 0 },
  });

  await waitFor(() => icon("open")?.classList.contains("text-emerald-600"));

  expect(icon("merged")?.classList.contains("text-violet-600")).toBe(true);
  expect(icon("failing")?.classList.contains("text-destructive")).toBe(true);
  expect(icon("closed")?.classList.contains("text-destructive")).toBe(true);
  expect(icon("unknown")?.getAttribute("class")).not.toContain("text-");
  expect(icon("none")).toBeNull();
  // The project with no pull request does not ask GitHub.
  expect(read.mock.calls).toEqual([["/repo/one"]]);
});

test("asks again each minute after a failed read, until every pull request is merged", async () => {
  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;
  // The refresh timers that run now, by id. The test decides when they fire.
  const ticks = new Map<unknown, () => void>();

  const setTimer = (run: () => void, delay?: number) => {
    // A real timer gives the id, so clearing it works as usual.
    const id = realSetInterval(delay === 60_000 ? () => {} : run, delay);

    if (delay === 60_000) {
      ticks.set(id, run);
    }

    return id;
  };

  const start = spyOn(globalThis, "setInterval").mockImplementation(
    // SAFETY: the callers here pass only a function and a delay.
    setTimer as typeof setInterval
  );

  const stop = spyOn(globalThis, "clearInterval").mockImplementation((id) => {
    ticks.delete(id);
    realClearInterval(Number(id));
  });

  cleanups.push(async () => {
    start.mockRestore();
    stop.mockRestore();
  });

  let state: CodeSessionPullRequestState | null = null;

  const read = mockStates(() => {
    if (!state) {
      throw new Error("offline");
    }

    return { [url(1)]: state };
  });

  const { icon } = await renderSections({ "/repo/one": { chat: 1 } });

  const tick = async (next: CodeSessionPullRequestState, color: string) => {
    state = next;
    await waitFor(() => ticks.size > 0);
    const [run] = ticks.values();
    await act(async () => run?.());
    await waitFor(() => icon("chat")?.classList.contains(color));
  };

  await waitFor(() => read.mock.calls.length === 1);
  await tick("closed", "text-destructive");
  await tick("open", "text-emerald-600");
  await tick("merged", "text-violet-600");
  expect(ticks.size).toBe(0);
});

test("a project that becomes the one in use reads its old states again", async () => {
  let online = false;

  const read = mockStates(() => {
    if (!online) {
      throw new Error("offline");
    }

    return { [url(1)]: "merged" };
  });

  const { icon, render } = await renderSections({ "/repo/two": { chat: 1 } });

  await waitFor(() => read.mock.calls.length === 1);
  online = true;
  await render(1);
  await waitFor(() => icon("chat")?.classList.contains("text-violet-600"));
  expect(read).toHaveBeenCalledTimes(2);
});

test("a running match in another project refreshes until its turn ends", async () => {
  const { container, render } = await renderSections({});
  const realSetInterval = globalThis.setInterval;
  const ticks: Array<() => void> = [];

  const start = spyOn(globalThis, "setInterval").mockImplementation(
    // SAFETY: the callers here pass only a function and a delay.
    ((run: () => void, delay?: number) => {
      if (delay === 15_000) {
        ticks.push(run);
      }

      return realSetInterval(delay === 15_000 ? () => {} : run, delay);
    }) as typeof setInterval
  );

  let active = true;

  const list = spyOn(client, "listCodeSessions").mockImplementation(
    async (path, options) => ({
      nextCursor: null,
      sessions:
        path === "/repo/two" && options?.query
          ? [
              // SAFETY: a row reads only these fields of a session.
              {
                active,
                id: "match",
                profileId: "p1",
                title: "match",
              } as SessionSummary,
            ]
          : [],
    })
  );

  cleanups.push(async () => {
    start.mockRestore();
    list.mockRestore();
  });

  const row = () => container.querySelector('a[href$="/match"]')?.textContent;

  await render(0, "match");
  await waitFor(() => row()?.includes("Running"));

  active = false;
  await act(async () => {
    for (const tick of ticks) {
      tick();
    }
  });
  await waitFor(() => row() === "match");
});

test("a running chat shows its dot in the menu's place and has no menu", async () => {
  mockStates(() => ({}));

  const { container } = await renderSections(
    { "/repo/one": { idle: 0, running: 0 } },
    { running: { active: true } }
  );

  const menu = (id: string) =>
    container.querySelector(`[aria-label="More actions for ${id}"]`);

  await waitFor(() => menu("idle") !== null);

  expect(menu("running")).toBeNull();
  // The dot is the running mark.
  expect(
    container.querySelector('a[href$="/running"] .bg-primary')
  ).not.toBeNull();
  expect(container.querySelector('a[href$="/idle"] .bg-primary')).toBeNull();
});

test("the filter shows the chats that match one picked value of each list", async () => {
  mockStates(() => ({
    [url(1)]: "open",
    [url(2)]: "merged",
    [url(3)]: "failing",
  }));

  const { container, render } = await renderSections(
    {
      "/repo/one": {
        codex: 0,
        failing: 3,
        idle: 0,
        merged: 2,
        open: 1,
        running: 0,
      },
    },
    {
      codex: { active: true, codingAgent: "codex" },
      merged: { codingAgent: "claude" },
      running: { active: true, codingAgent: "claude" },
    }
  );

  const shown = () =>
    [...container.querySelectorAll('section[aria-label="one"] li a')].map(
      (link) => link.getAttribute("href")?.split("/").pop()
    );

  await waitFor(() => shown().length === 6);

  const filterBy = (filter: Partial<SessionFilter>) =>
    render(0, undefined, { ...NO_SESSION_FILTER, ...filter });

  await filterBy({ statuses: ["running"] });
  expect(shown()).toEqual(["codex", "running"]);

  await filterBy({ agents: ["claude"], statuses: ["running"] });
  expect(shown()).toEqual(["running"]);

  await filterBy({ statuses: ["open"] });
  await waitFor(() => shown().length === 2);
  expect(shown()).toEqual(["failing", "open"]);

  await filterBy({ agents: ["nakama"], statuses: ["merged"] });
  expect(shown()).toEqual([]);
  expect(container.querySelector('section[aria-label="one"] ul')).toBeNull();
});
