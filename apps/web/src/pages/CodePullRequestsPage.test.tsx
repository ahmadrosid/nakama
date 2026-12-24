import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import type {
  CodePullRequest,
  ListCodePullRequestsParams,
} from "@nakama/core/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { client } from "@/lib/client";
import { CodeIssuesPage } from "./CodeIssuesPage";
import { CodePullRequestsPage } from "./CodePullRequestsPage";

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

async function renderPage() {
  const requests: ListCodePullRequestsParams[] = [];

  const spies = [
    spyOn(client, "listCodeProjects").mockResolvedValue({
      projects: [
        { absolutePath: "/repo", branch: "main", name: "app", path: "/repo" },
      ],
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
      issues: [],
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
  const queryClient = new QueryClient();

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
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/pull-requests"]}>
          <Routes>
            <Route element={<CodePullRequestsPage />} path="/pull-requests" />
            <Route element={<CodeIssuesPage />} path="/issues" />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    )
  );

  await waitFor(() => container.querySelector("tbody a[title='Change 1']"));

  return { container, requests };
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
