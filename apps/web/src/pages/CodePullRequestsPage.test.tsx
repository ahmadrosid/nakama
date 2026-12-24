import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import type {
  CodeIssue,
  CodeIssueDetail,
  CodePullRequest,
  CodePullRequestDetail,
  CodePullRequestsResponse,
  ListCodePullRequestsParams,
} from "@nakama/core/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { AppContext } from "@/context/app-context-shared";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { ThemeProvider } from "@/context/theme-context";
import { client } from "@/lib/client";
import { selectCodeProject, takeCodeTask } from "@/lib/code-mode";
import { CodeIssueDetailPage } from "./CodeIssueDetailPage";
import { CodeIssuesPage } from "./CodeIssuesPage";
import { CodePullRequestDetailPage } from "./CodePullRequestDetailPage";
import { CodePullRequestsPage } from "./CodePullRequestsPage";

// SAFETY: the model picker reads only these from the auth context.
const auth = {
  activeOrg: { role: "member" },
  user: { isPlatformAdmin: false },
} as AuthContextValue;

const cleanups: Array<() => void> = [];

// Code mode is for the desktop app only.
beforeEach(() => {
  const userAgent = Object.getOwnPropertyDescriptor(navigator, "userAgent");
  const codeMode = process.env.VITE_CODE_MODE;

  process.env.VITE_CODE_MODE = "1";
  Object.defineProperty(navigator, "userAgent", {
    configurable: true,
    value: "Mozilla/5.0 Electron/45.0.0",
  });

  cleanups.push(() => {
    if (codeMode === undefined) {
      delete process.env.VITE_CODE_MODE;
    } else {
      process.env.VITE_CODE_MODE = codeMode;
    }

    if (userAgent) {
      Object.defineProperty(navigator, "userAgent", userAgent);
    } else {
      Reflect.deleteProperty(navigator, "userAgent");
    }
  });
});

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    cleanup();
  }
});

async function waitFor<T>(find: () => T | null | undefined): Promise<T> {
  for (let tries = 0; tries < 100; tries++) {
    const found = find();

    if (found) {
      return found;
    }

    await act(() => Bun.sleep(10));
  }

  throw new Error("Element not found");
}

function pullRequest(
  number: number,
  checks: CodePullRequest["checks"]
): CodePullRequest {
  return {
    additions: 1,
    author: "ana",
    branch: `change-${number}`,
    checks,
    deletions: 0,
    isDraft: false,
    number,
    review: "awaiting",
    title: `Change ${number}`,
    updatedAt: "2026-01-01T00:00:00Z",
    url: `https://github.com/acme/app/pull/${number}`,
  };
}

const ISSUE: CodeIssue = {
  assignees: [],
  author: "ana",
  comments: 0,
  labelCount: 0,
  labels: [],
  linkedPullRequests: 0,
  number: 7,
  pullRequests: [],
  state: "open",
  stateReason: null,
  title: "Issue 7",
  updatedAt: "2026-01-01T00:00:00Z",
  url: "https://github.com/acme/app/issues/7",
};

const PULL_REQUEST: CodePullRequestDetail = {
  additions: 1,
  assignees: [],
  author: "ana",
  base: "main",
  body: "Body of the change",
  can: {
    close: true,
    comment: true,
    draft: true,
    edit: true,
    merge: true,
    reopen: false,
    rerun: true,
    review: true,
    triage: true,
  },
  changedFiles: 1,
  checks: [
    {
      group: null,
      id: "check-1",
      name: "unit",
      runId: null,
      state: "failure",
      url: null,
    },
  ],
  closedAt: null,
  closingIssueCount: 0,
  closingIssues: [],
  createdAt: "2026-01-01T00:00:00Z",
  deletions: 0,
  hasPendingReview: false,
  head: "change-1",
  headSha: "a".repeat(40),
  hiddenCheckStates: {},
  hiddenChecks: 0,
  isDraft: false,
  labels: [],
  lastEditedAt: null,
  mergedAt: null,
  mergeMethods: ["squash"],
  mergeStatus: "clean",
  number: 1,
  repository: "acme/app",
  reviewers: [],
  reviewRequired: false,
  state: "open",
  title: "Change 1",
  updatedAt: "2026-01-01T00:00:00Z",
  url: "https://github.com/acme/app/pull/1",
};

const LIGHT_PULL_REQUEST: CodePullRequestDetail = {
  ...PULL_REQUEST,
  can: {
    close: false,
    comment: false,
    draft: false,
    edit: false,
    merge: false,
    reopen: false,
    rerun: false,
    review: false,
    triage: false,
  },
  checks: [],
  mergeStatus: "unknown",
};

const ISSUE_DETAIL: CodeIssueDetail = {
  assignees: [],
  author: "ana",
  body: "Body of the issue",
  can: {
    close: false,
    comment: false,
    edit: false,
    reopen: false,
    triage: false,
  },
  closedAt: null,
  comments: 0,
  createdAt: "2026-01-01T00:00:00Z",
  duplicateOf: null,
  labels: [],
  locked: false,
  milestone: null,
  number: 7,
  pullRequestCount: 0,
  pullRequests: [],
  repository: "acme/app",
  state: "open",
  stateReason: null,
  subIssues: { completed: 0, total: 0 },
  title: "Issue 7",
  type: null,
  updatedAt: "2026-01-01T00:00:00Z",
  url: "https://github.com/acme/app/issues/7",
};

/** GitHub never answers here, so the page shows only what the list gave it. */
function noReply() {
  return new Promise<never>(() => undefined);
}

async function renderPage() {
  const requests: ListCodePullRequestsParams[] = [];

  const spies = [
    spyOn(client, "getCodeIssue").mockImplementation(noReply),
    spyOn(client, "getCodePullRequest").mockImplementation(noReply),
    spyOn(client, "listCodeIssueTimeline").mockImplementation(noReply),
    spyOn(client, "listCodePullRequestConversation").mockImplementation(
      noReply
    ),
    spyOn(client, "listCodeProjects").mockResolvedValue({
      projects: [
        { absolutePath: "/repo", branch: "main", name: "app", path: "/repo" },
        {
          absolutePath: "/home/ana/personal/app",
          branch: "main",
          name: "app",
          path: "~/personal/app",
        },
      ],
    }),
    spyOn(client, "listProfiles").mockResolvedValue({ profiles: [] }),
    spyOn(client, "getThinkingSettings").mockResolvedValue({
      effort: "high",
      enabled: true,
    }),
    spyOn(client, "getCodePullRequestOptions").mockResolvedValue({
      hiddenLabels: 0,
      hiddenPeople: 0,
      labels: [],
      people: [],
      status: "ready",
    }),
    spyOn(client, "listCodeIssues").mockResolvedValue({
      canTriage: false,
      counts: { closed: 0, open: 0 },
      endCursor: null,
      issues: [ISSUE],
      page: 1,
      pageSize: 25,
      repository: "acme/app",
      startCursor: null,
      status: "ready",
      total: 0,
    }),
    spyOn(client, "listCodePullRequests").mockImplementation(async (params) => {
      requests.push(params);

      return {
        counts: { closed: 0, merged: 0, open: 30 },
        endCursor: params.page === 1 ? "end-1" : null,
        page: params.page,
        pageSize: params.pageSize,
        pullRequests: [
          pullRequest(1, "failing"),
          pullRequest(2, "passing"),
          pullRequest(3, "running"),
        ],
        startCursor: params.page === 1 ? null : "start-2",
        status: "ready",
        total: 30,
      };
    }),
  ];

  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  cleanups.push(() => {
    act(() => root.unmount());
    queryClient.clear();
    container.remove();

    for (const spy of spies) {
      spy.mockRestore();
    }
  });

  await act(async () =>
    root.render(
      <ThemeProvider>
        <QueryClientProvider client={queryClient}>
          <AppContext.Provider
            value={
              /* SAFETY: the composer reads only models. */
              { models: null } as never
            }
          >
            <AuthContext.Provider value={auth}>
              <MemoryRouter initialEntries={["/pull-requests"]}>
                <Routes>
                  <Route
                    element={<CodePullRequestsPage />}
                    path="/pull-requests"
                  />
                  <Route
                    element={<CodePullRequestDetailPage />}
                    path="/pull-requests/:number"
                  />
                  <Route element={<CodeIssuesPage />} path="/issues" />
                  <Route
                    element={<CodeIssueDetailPage />}
                    path="/issues/:number"
                  />
                  <Route
                    element={<p data-testid="chat">opened</p>}
                    path="/chat/:profileId/:sessionId"
                  />
                </Routes>
              </MemoryRouter>
            </AuthContext.Provider>
          </AppContext.Provider>
        </QueryClientProvider>
      </ThemeProvider>
    )
  );

  await waitFor(() => container.querySelector("tbody a[title='Change 1']"));

  return { container, queryClient, requests };
}

function pagerButton(container: HTMLElement, name: string) {
  return waitFor(() =>
    container.querySelector<HTMLButtonElement>(
      `button[aria-label="${name}"]:not(:disabled)`
    )
  );
}

test("the pager moves through pages of 25 and back", async () => {
  const { container, requests } = await renderPage();

  expect(requests.at(-1)).toMatchObject({ page: 1, pageSize: 25 });

  const next = await pagerButton(container, "Next page");
  await act(async () => next.click());
  const previous = await pagerButton(container, "Previous page");

  expect(requests.at(-1)).toMatchObject({
    after: "end-1",
    page: 2,
    pageSize: 25,
  });

  expect(
    container.querySelector<HTMLButtonElement>('[aria-label="Next page"]')
      ?.disabled
  ).toBe(true);

  await act(async () => previous.click());
  await pagerButton(container, "Next page");

  expect(
    container.querySelector<HTMLButtonElement>('[aria-label="Previous page"]')
      ?.disabled
  ).toBe(true);
});

test("the project picker tells projects with the same name apart by path", async () => {
  cleanups.push(() => selectCodeProject("/repo"));

  const { container, requests } = await renderPage();

  const trigger = () =>
    container.querySelector<HTMLButtonElement>("button[title][id]");

  expect(trigger()?.title).toBe("/repo");

  await act(async () => trigger()?.click());

  const search = await waitFor(() =>
    document.querySelector<HTMLInputElement>("[data-slot=command-input]")
  );

  const items = () => [
    ...document.querySelectorAll<HTMLElement>("[data-slot=command-item]"),
  ];

  expect(items().map(({ title }) => title)).toEqual([
    "/repo",
    "~/personal/app",
  ]);

  await act(async () => {
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(search),
      "value"
    )?.set?.call(search, "personal");
    search.dispatchEvent(new window.Event("input", { bubbles: true }));
  });

  expect(items().map(({ title }) => title)).toEqual(["~/personal/app"]);

  await act(async () => items()[0]?.click());
  await waitFor(() => trigger()?.title === "~/personal/app");

  expect(requests.at(-1)?.path).toBe("/home/ana/personal/app");
});

test("each checks icon has its own name for a screen reader", async () => {
  const { container } = await renderPage();

  const names = [...container.querySelectorAll("tbody tr")].map((row) => {
    const cell = row.querySelectorAll("td")[1];

    expect(cell?.querySelector("svg")).not.toBeNull();

    return cell?.textContent;
  });

  expect(names.every(Boolean)).toBe(true);
  expect(new Set(names).size).toBe(3);
});

test("the tabs go from pull requests to issues and mark the open page", async () => {
  const { container } = await renderPage();

  const current = () =>
    container.querySelector('nav a[aria-current="page"]')?.getAttribute("href");

  expect(current()).toBe("/pull-requests");

  await act(async () =>
    container.querySelector<HTMLAnchorElement>('nav a[href="/issues"]')?.click()
  );

  await waitFor(() => (current() === "/issues" ? true : null));
});

function openRow(container: HTMLElement, title: string) {
  return act(async () =>
    container
      .querySelector<HTMLAnchorElement>(`tbody a[title="${title}"]`)
      ?.click()
  );
}

test("a clicked pull request shows its title and state before GitHub answers", async () => {
  const { container } = await renderPage();

  const merged = [
    ...container.querySelectorAll<HTMLButtonElement>("[role=tab]"),
  ].find((tab) => tab.textContent?.startsWith("Merged"));

  await act(async () => merged?.click());
  await waitFor(() =>
    container.querySelector("[aria-busy=false] a[title='Change 1']")
  );
  await openRow(container, "Change 1");

  expect(container.querySelector("h1")?.textContent).toBe("Change 1");
  expect(
    [...container.querySelectorAll("span")].some(
      ({ textContent }) => textContent === "Merged"
    )
  ).toBe(true);
  // Checks, merge state and actions wait for the current state.
  expect(container.querySelector("[role=tab]")).toBeNull();
  expect(container.querySelectorAll("button").length).toBeLessThanOrEqual(1);
});

test("a clicked issue shows its title and state before GitHub answers", async () => {
  const { container } = await renderPage();

  await act(async () =>
    container.querySelector<HTMLAnchorElement>('nav a[href="/issues"]')?.click()
  );
  await waitFor(() => container.querySelector("tbody a[title='Issue 7']"));
  await openRow(container, "Issue 7");

  expect(container.querySelector("h1")?.textContent).toBe("Issue 7");
  expect(
    [...container.querySelectorAll("span")].some(
      ({ textContent }) => textContent === "Open"
    )
  ).toBe(true);
});

test("a row that an action made old is not shown on the detail page", async () => {
  const { container, queryClient } = await renderPage();

  await act(() =>
    queryClient.invalidateQueries({
      queryKey: ["codePullRequests"],
      refetchType: "none",
    })
  );
  await openRow(container, "Change 1");

  expect(container.querySelector("[role=status]")).not.toBeNull();
  expect(container.querySelector("h1")).toBeNull();
});

test("a row of another project is not shown on the detail page", async () => {
  const { container, queryClient, requests } = await renderPage();
  const [params] = requests;

  if (!params) {
    throw new Error("The list was not read");
  }

  const queryKey = ["codePullRequests", params];

  queryClient.setQueryData(
    ["codePullRequests", { ...params, path: "/other" }],
    queryClient.getQueryData(queryKey)
  );
  await act(() =>
    queryClient.invalidateQueries({
      queryKey,
      refetchType: "none",
    })
  );
  await openRow(container, "Change 1");

  expect(container.querySelector("[role=status]")).not.toBeNull();
  expect(container.querySelector("h1")).toBeNull();
});

/** The list remembers its tab between tests, so this opens one that is new. */
function openOtherTab(container: HTMLElement) {
  return act(async () =>
    container
      .querySelector<HTMLButtonElement>("[role=tab][aria-selected=false]")
      ?.click()
  );
}

test("rows show before their checks, and the checks come with the full reply", async () => {
  const { container } = await renderPage();
  const full = Promise.withResolvers<CodePullRequestsResponse>();

  const reply = (
    checks: CodePullRequest["checks"]
  ): CodePullRequestsResponse => ({
    counts: { closed: 0, merged: 1, open: 30 },
    endCursor: null,
    page: 1,
    pageSize: 25,
    pullRequests: [pullRequest(9, checks)],
    startCursor: null,
    status: "ready",
    total: 1,
  });

  spyOn(client, "listCodePullRequests").mockImplementation(({ light }) =>
    light ? Promise.resolve(reply(null)) : full.promise
  );
  await openOtherTab(container);

  const row = await waitFor(() =>
    container
      .querySelector("[aria-busy=false] a[title='Change 9']")
      ?.closest("tr")
  );

  const [, checks, , changes] = row.querySelectorAll("td");

  expect(checks?.textContent).toBe("");
  expect(changes?.textContent).toBe("");

  await act(async () => full.resolve(reply("failing")));
  await waitFor(() => checks?.querySelector("svg"));

  expect(changes?.textContent).not.toBe("");
});

test("a failed full reply shows its error and does not guess the checks", async () => {
  const { container } = await renderPage();

  spyOn(client, "listCodePullRequests").mockImplementation(({ light }) =>
    light
      ? Promise.resolve({
          counts: { closed: 0, merged: 1, open: 30 },
          endCursor: null,
          page: 1,
          pageSize: 25,
          pullRequests: [pullRequest(9, null)],
          startCursor: null,
          status: "ready",
          total: 1,
        })
      : Promise.reject(new Error("GitHub is down"))
  );
  await openOtherTab(container);
  await waitFor(() => container.querySelector("[role=alert]"));

  const cells = container
    .querySelector("a[title='Change 9']")
    ?.closest("tr")
    ?.querySelectorAll("td");

  expect(cells?.[1]?.childElementCount).toBe(0);
  expect(cells?.[3]?.childElementCount).toBe(0);
});

test("the pull request text shows first, with no checks, merge state or actions", async () => {
  const { container } = await renderPage();
  const full = Promise.withResolvers<void>();

  spyOn(client, "getCodePullRequest").mockImplementation(
    async (_path, _number, _signal, { light = false } = {}) => {
      if (light) {
        return { pullRequest: LIGHT_PULL_REQUEST, status: "ready" };
      }

      await full.promise;

      return { pullRequest: PULL_REQUEST, status: "ready" };
    }
  );
  await openRow(container, "Change 1");

  const description = await waitFor(() =>
    container.querySelector("section[aria-label=Description]")
  );

  expect(description.textContent).toContain(PULL_REQUEST.body);
  expect(container.querySelector("section[aria-label=Merge]")).toBeNull();
  expect(container.querySelector("textarea")).toBeNull();

  const checksTab = () =>
    container.querySelectorAll("[role=tab]")[1]?.querySelector("span");

  expect(checksTab()).toBeNull();

  await act(async () => full.resolve());
  await waitFor(() => container.querySelector("section[aria-label=Merge]"));

  expect(checksTab()?.textContent).toBe("1");
  expect(container.querySelector("textarea")).not.toBeNull();
});

test("a task sent from a pull request starts a session that names it", async () => {
  const { container } = await renderPage();

  spyOn(client, "getCodePullRequest").mockResolvedValue({
    pullRequest: PULL_REQUEST,
    status: "ready",
  });

  const create = spyOn(client, "createCodeSession").mockResolvedValue({
    profileId: "p1",
    sessionId: "s1",
  });

  cleanups.push(() => create.mockRestore());
  await openRow(container, "Change 1");

  // A prompt chip fills the task box.
  const chip = await waitFor(() =>
    [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Find risky files"
    )
  );

  await act(async () => chip.click());
  expect(create).not.toHaveBeenCalled();

  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('button[aria-label="Start session"]')
      ?.click()
  );

  await waitFor(() => container.querySelector('[data-testid="chat"]'));

  expect(create.mock.calls[0]?.[0]).toBe("/repo");
  expect(takeCodeTask("s1")).toContain(PULL_REQUEST.url);
});

test("the issue text shows before its timeline", async () => {
  const { container } = await renderPage();

  spyOn(client, "getCodeIssue").mockResolvedValue({
    issue: ISSUE_DETAIL,
    repository: "acme/app",
    status: "ready",
  });
  await act(async () =>
    container.querySelector<HTMLAnchorElement>('nav a[href="/issues"]')?.click()
  );
  await waitFor(() => container.querySelector("tbody a[title='Issue 7']"));
  await openRow(container, "Issue 7");

  const description = await waitFor(() =>
    container.querySelector("section[aria-label=Description]")
  );

  expect(description.textContent).toContain(ISSUE_DETAIL.body);
  expect(container.querySelector("[role=status]")).not.toBeNull();
});
