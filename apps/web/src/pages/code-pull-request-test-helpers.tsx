import { afterEach, beforeEach, spyOn } from "bun:test";
import type {
  CodeIssue,
  CodeIssueDetail,
  CodePullRequest,
  CodePullRequestDetail,
  ListCodePullRequestsParams,
} from "@nakama/core/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { VirtuosoMockContext } from "react-virtuoso";
import { DesktopTitleBar } from "@/components/Layout";
import { AppContext } from "@/context/app-context-shared";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { ThemeProvider } from "@/context/theme-context";
import { client } from "@/lib/client";
import { CodeIssueDetailPage } from "./CodeIssueDetailPage";
import { CodeIssuesPage } from "./CodeIssuesPage";
import { CodeNewPullRequestPage } from "./CodeNewPullRequestPage";
import { CodePullRequestDetailPage } from "./CodePullRequestDetailPage";
import { CodePullRequestsPage } from "./CodePullRequestsPage";

// SAFETY: the composer reads only models from the app context.
const app = { models: null } as never;

// SAFETY: the model picker reads only these from the auth context.
const auth = {
  activeOrg: { role: "member" },
  user: { isPlatformAdmin: false },
} as AuthContextValue;

export const cleanups: Array<() => void> = [];

/** Code mode is for the desktop app only. Call this once in each test file. */
export function setUpCodeMode() {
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

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) {
      cleanup();
    }

    // React can still have a task queued, and it reads `window`. Let it run
    // before the test setup removes the window after the last test.
    await Bun.sleep(10);
  });
}

export async function waitFor<T>(find: () => T | null | undefined): Promise<T> {
  for (let tries = 0; tries < 400; tries++) {
    const found = find();

    if (found) {
      return found;
    }

    await act(() => Bun.sleep(10));
  }

  throw new Error("Element not found");
}

export function pullRequest(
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

export const ISSUE: CodeIssue = {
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

export const PULL_REQUEST: CodePullRequestDetail = {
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
    updateBranch: false,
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

export const LIGHT_PULL_REQUEST: CodePullRequestDetail = {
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
    updateBranch: false,
  },
  checks: [],
  mergeStatus: "unknown",
};

export const ISSUE_DETAIL: CodeIssueDetail = {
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
export function noReply() {
  return new Promise<never>(() => undefined);
}

function HistoryBack() {
  const navigate = useNavigate();

  return (
    <button onClick={() => navigate(-1)} type="button">
      History back
    </button>
  );
}

const MOCK_VIEWPORT = { itemHeight: 80, viewportHeight: 400 };

export async function renderPage(projectPath = "/repo", mockViewport = false) {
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
        {
          absolutePath: projectPath,
          branch: "main",
          isGit: true,
          name: "app",
          path: projectPath,
        },
        {
          absolutePath: "/home/ana/personal/app",
          branch: "main",
          isGit: true,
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
    spyOn(client, "createCodePullRequestReadingOrder").mockResolvedValue({
      status: "no-model",
      steps: [],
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
    defaultOptions: { queries: { refetchOnWindowFocus: false, retry: false } },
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
          <AppContext.Provider value={app}>
            <AuthContext.Provider value={auth}>
              <MemoryRouter initialEntries={["/pull-requests"]}>
                {projectPath === "/repo" ? null : (
                  <>
                    <DesktopTitleBar placement="window" />
                    <HistoryBack />
                  </>
                )}
                <VirtuosoMockContext.Provider
                  value={mockViewport ? MOCK_VIEWPORT : undefined}
                >
                  <Routes>
                    <Route
                      element={<CodePullRequestsPage />}
                      path="/pull-requests"
                    />
                    <Route
                      element={<CodeNewPullRequestPage />}
                      path="/pull-requests/new"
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
                </VirtuosoMockContext.Provider>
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

export function openRow(container: HTMLElement, title: string) {
  return act(async () =>
    container
      .querySelector<HTMLAnchorElement>(`tbody a[title="${title}"]`)
      ?.click()
  );
}
