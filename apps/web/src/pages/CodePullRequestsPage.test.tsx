import { expect, spyOn, test } from "bun:test";
import type {
  CodePullRequest,
  CodePullRequestsResponse,
} from "@nakama/core/contract";
import { act } from "react";
import { filePartsToDocumentAttachments } from "@/lib/chat-images";
import { client } from "@/lib/client";
import {
  selectCodeProject,
  takeCodeFiles,
  takeCodeTask,
} from "@/lib/code-mode";
import {
  cleanups,
  ISSUE_DETAIL,
  openRow,
  pullRequest,
  renderPage,
  setUpCodeMode,
  waitFor,
} from "./code-pull-request-test-helpers";

setUpCodeMode();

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

  const [title, checks, , changes] = row.querySelectorAll("td");

  expect(title?.textContent).toContain(pullRequest(9, null).author);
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

test("a task sent from an issue starts a session with its link and its description attached", async () => {
  const { container } = await renderPage();

  const read = spyOn(client, "getCodeIssue").mockResolvedValue({
    issue: ISSUE_DETAIL,
    repository: "acme/app",
    status: "ready",
  });

  const create = spyOn(client, "createCodeSession").mockResolvedValue({
    profileId: "p1",
    sessionId: "s2",
  });

  // happy-dom's FileReader reads only its own File type.
  const NativeFile = globalThis.File;
  globalThis.File = window.File;

  cleanups.push(() => {
    read.mockRestore();
    create.mockRestore();
    globalThis.File = NativeFile;
  });
  await act(async () =>
    container.querySelector<HTMLAnchorElement>('nav a[href="/issues"]')?.click()
  );
  await waitFor(() => container.querySelector("tbody a[title='Issue 7']"));
  await openRow(container, "Issue 7");

  const chip = await waitFor(() =>
    [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Plan a fix"
    )
  );

  await act(async () => chip.click());
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('button[aria-label="Start session"]')
      ?.click()
  );
  await waitFor(() => container.querySelector('[data-testid="chat"]'));

  expect(create.mock.calls[0]?.[0]).toBe("/repo");

  const task = takeCodeTask("s2");

  expect(task).toStartWith("Plan a fix");
  expect(task).toContain(ISSUE_DETAIL.url);

  const [file, ...rest] = filePartsToDocumentAttachments(takeCodeFiles("s2"));

  expect(rest).toEqual([]);
  expect(Buffer.from(file?.data ?? "", "base64").toString("utf8")).toBe(
    ISSUE_DETAIL.body
  );
});
