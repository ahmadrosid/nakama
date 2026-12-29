import { afterEach, expect, spyOn, test } from "bun:test";
import { NakamaApiError } from "@nakama/core/api-error";
import type { CreateCodePullRequestResponse } from "@nakama/core/contract";
import * as toastApi from "@nakama/ui/toast";
import { onlineManager } from "@tanstack/react-query";
import { act } from "react";
import { client } from "@/lib/client";
import {
  buttonNamed,
  chooseHead,
  chooseOption,
  clickNamed,
  clickNew,
  prepareNew,
  titleField,
} from "./code-new-pull-request-test-helpers";
import {
  cleanups,
  ISSUE,
  ISSUE_DETAIL,
  openRow,
  PULL_REQUEST,
  renderPage,
  setUpCodeMode,
  waitFor,
} from "./code-pull-request-test-helpers";

setUpCodeMode();

afterEach(() => {
  onlineManager.setOnline(true);
});

test("an offline create fails immediately and stays discarded after reconnect", async () => {
  const { compare, container, create } = await prepareNew();
  await chooseHead(container, "one");
  await titleField(container);

  await act(async () => onlineManager.setOnline(false));
  await act(async () => window.dispatchEvent(new window.Event("focus")));
  expect(compare).toHaveBeenCalledTimes(1);
  await clickNamed("Create pull request", container);
  await waitFor(() => container.querySelector("form [role=alert]"));

  const back = await waitFor(() =>
    container.querySelector<HTMLAnchorElement>(
      'a[aria-label="Back to pull requests"]'
    )
  );

  await act(async () => back.click());
  await act(async () => onlineManager.setOnline(true));

  expect(create).not.toHaveBeenCalled();
});

test("an offline draft label is stored before the user leaves the page", async () => {
  const { container, queryClient, path } = await prepareNew();
  await chooseHead(container, "one");
  await clickNamed("Edit labels", container);
  await waitFor(() =>
    document.querySelector('[role=option][data-value="feature"]')
  );
  await act(async () => onlineManager.setOnline(false));
  await chooseOption("feature");
  await waitFor(
    () =>
      queryClient.isMutating({ mutationKey: ["codeToggle", `${path}#0`] }) ===
        0 || undefined
  );
  await clickNamed("History back", container);
  await act(async () => onlineManager.setOnline(true));
  await clickNew(container);
  await clickNamed("Edit labels", container);

  expect(
    await waitFor(() =>
      document.querySelector(
        '[role=option][data-value="feature"][data-checked="true"]'
      )
    )
  ).not.toBeNull();
});

test.each([
  { page: "pull request detail", picker: "Edit reviewers", choice: "lee" },
  { page: "issue detail", picker: "Edit labels", choice: "feature" },
  { page: "issue list", picker: "Edit assignees of #7", choice: "lee" },
])(
  "an offline picker in the $page keeps the saved selection and sends no update",
  async ({ page, picker, choice }) => {
    const { container, queryClient } = await renderPage();

    const actOnPull = spyOn(client, "actOnCodePullRequest").mockResolvedValue(
      undefined
    );

    const actOnIssue = spyOn(client, "actOnCodeIssue").mockResolvedValue(
      undefined
    );

    const notify = spyOn(toastApi, "toastError");
    cleanups.push(() => {
      actOnPull.mockRestore();
      actOnIssue.mockRestore();
      notify.mockRestore();
    });
    spyOn(client, "getCodePullRequestOptions").mockResolvedValue({
      hiddenLabels: 0,
      hiddenPeople: 0,
      labels: [{ color: "222222", name: "feature" }],
      people: ["lee"],
      status: "ready",
    });

    if (page === "pull request detail") {
      spyOn(client, "getCodePullRequest").mockResolvedValue({
        pullRequest: {
          ...PULL_REQUEST,
          reviewers: [{ kind: "user", name: "lee", state: "pending" }],
        },
        status: "ready",
      });
      await openRow(container, "Change 1");
    } else {
      spyOn(client, "listCodeIssues").mockResolvedValue({
        canTriage: true,
        counts: { closed: 0, open: 1 },
        endCursor: null,
        issues: [{ ...ISSUE, assignees: ["lee"] }],
        page: 1,
        pageSize: 25,
        repository: "acme/app",
        startCursor: null,
        status: "ready",
        total: 1,
      });
      spyOn(client, "getCodeIssue").mockResolvedValue({
        issue: {
          ...ISSUE_DETAIL,
          can: { ...ISSUE_DETAIL.can, triage: true },
          labels: [{ color: "222222", name: "feature" }],
        },
        repository: "acme/app",
        status: "ready",
      });

      const issues = await waitFor(() =>
        container.querySelector<HTMLAnchorElement>('nav a[href="/issues"]')
      );

      await act(async () => issues.click());

      if (page === "issue detail") {
        await waitFor(() =>
          container.querySelector("tbody a[title='Issue 7']")
        );
        await openRow(container, "Issue 7");
      }
    }

    await clickNamed(picker, container);
    const selected = `[role=option][data-value="${choice}"][data-checked="true"]`;
    await waitFor(() => document.querySelector(selected));
    await act(async () => onlineManager.setOnline(false));
    await chooseOption(choice);
    await waitFor(() => notify.mock.calls[0]);
    expect(document.querySelector(selected)).not.toBeNull();
    expect(queryClient.isMutating({ mutationKey: ["codeToggle"] })).toBe(0);

    await act(async () => onlineManager.setOnline(true));
    expect(actOnPull).not.toHaveBeenCalled();
    expect(actOnIssue).not.toHaveBeenCalled();
  }
);

test("a sent create rechecks its branch pair even if the browser goes offline", async () => {
  const { compare, container, create } = await prepareNew();
  const pending = Promise.withResolvers<CreateCodePullRequestResponse>();
  create.mockImplementationOnce(() => pending.promise);
  await chooseHead(container, "one");
  await clickNamed("Create pull request", container);
  await buttonNamed("Creating…", container);

  await act(async () => onlineManager.setOnline(false));
  await act(async () =>
    pending.reject(
      new NakamaApiError("GitHub CLI took too long to answer.", 504)
    )
  );
  await waitFor(() => compare.mock.calls[1]);
  await waitFor(() => container.querySelector("form [role=alert]"));
  expect(create).toHaveBeenCalledTimes(1);
});

test("reconnect reloads branches and retries the comparison without creating", async () => {
  const { branches, compare, container, create } = await prepareNew();
  await chooseHead(container, "one");
  await titleField(container);
  await act(async () => onlineManager.setOnline(false));
  compare.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await chooseHead(container, "two");
  await waitFor(() => container.querySelector('[role="alert"]'));

  await act(async () => onlineManager.setOnline(true));
  await waitFor(() => branches.mock.calls[1]);
  expect((await titleField(container)).value).toBe("Commit two");
  expect(compare.mock.calls.map((call) => call[2])).toEqual([
    "one",
    "two",
    "two",
  ]);
  expect(create).not.toHaveBeenCalled();
});

test("opening offline shows an error and can retry the branch read", async () => {
  const { branches, container } = await prepareNew(false, false, false);
  branches.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await act(async () => onlineManager.setOnline(false));
  await clickNew(container);
  await waitFor(() => container.querySelector('[role="alert"]'));

  expect(branches).toHaveBeenCalledTimes(1);
  await clickNamed("Try again", container);
  await waitFor(() =>
    container.querySelector('button[aria-label="Base branch: main"]')
  );
  expect(branches).toHaveBeenCalledTimes(2);
});

test("a successful reconnect read clears only the offline create message", async () => {
  const { compare, container, create } = await prepareNew();
  await chooseHead(container, "one");
  await titleField(container);
  await act(async () => onlineManager.setOnline(false));
  await clickNamed("Create pull request", container);
  await waitFor(() => container.querySelector("form [role=alert]"));

  await act(async () => onlineManager.setOnline(true));
  await waitFor(() => compare.mock.calls[1]);
  await waitFor(
    () => !container.querySelector("form [role=alert]") || undefined
  );
  expect(create).not.toHaveBeenCalled();

  const failure = new NakamaApiError("GitHub refused the request.", 403);
  create.mockRejectedValueOnce(failure);
  await clickNamed("Create pull request", container);
  await waitFor(() => compare.mock.calls[2]);
  await waitFor(() => container.querySelector("form [role=alert]"));
  await act(async () => onlineManager.setOnline(false));
  await act(async () => onlineManager.setOnline(true));
  await waitFor(() => compare.mock.calls[3]);

  expect(container.querySelector("form [role=alert]")?.textContent).toBe(
    failure.message
  );
  expect(create).toHaveBeenCalledTimes(1);
});
