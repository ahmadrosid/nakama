import { expect, spyOn, test } from "bun:test";
import { NakamaApiError } from "@nakama/core/api-error";
import {
  CODE_PULL_REQUEST_REPOSITORY_CHANGED,
  type CodePullRequestCompareResponse,
  type CreateCodePullRequestResponse,
} from "@nakama/core/contract";
import * as toastApi from "@nakama/ui/toast";
import { act } from "react";
import { client } from "@/lib/client";
import { queryKeys } from "@/lib/query-keys";
import {
  branchList,
  buttonNamed,
  chooseHead,
  chooseOption,
  clickNamed,
  clickNew,
  compared,
  descriptionField,
  prepareNew,
  pressEnter,
  titleField,
  typeIn,
} from "./code-new-pull-request-test-helpers";
import {
  cleanups,
  noReply,
  PULL_REQUEST,
  setUpCodeMode,
  waitFor,
} from "./code-pull-request-test-helpers";

setUpCodeMode();

function createButton(container: HTMLElement) {
  return [...container.querySelectorAll("button")].find(
    ({ textContent }) => textContent === "Create pull request"
  );
}

test("a failed create rechecks the comparison and keeps all form choices", async () => {
  const { compare, container, create } = await prepareNew();
  create.mockRejectedValueOnce(new Error("GitHub rejected the request."));
  await chooseHead(container, "one");

  const description = await descriptionField(container);
  expect(description.value).toBe("## Summary");
  await typeIn(await titleField(container), "My title");
  await typeIn(description, "My description");
  await clickNamed("Edit reviewers");
  await waitFor(() =>
    document.querySelector('[role=option][data-value="lee"]')
  );
  expect(document.querySelector('[role=option][data-value="ana"]')).toBeNull();
  await chooseOption("lee");
  await clickNamed("Edit assignees");
  await chooseOption("ana");
  await clickNamed("Edit labels");
  await chooseOption("feature");
  await clickNamed("Status action");

  const item = await waitFor(() =>
    [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find(
      (row) => row.textContent === "Create draft"
    )
  );

  await act(async () => item.click());
  await clickNamed("Create draft", container);

  await waitFor(() => container.querySelector("[role=alert]"));
  expect(compare).toHaveBeenCalledTimes(2);
  expect(create.mock.calls[0]?.[0]).toMatchObject({
    assignees: ["ana"],
    body: "My description",
    draft: true,
    labels: ["feature"],
    reviewers: ["lee"],
    title: "My title",
  });
  expect((await titleField(container)).value).toBe("My title");
  expect((await descriptionField(container)).value).toBe("My description");
  expect(await buttonNamed("Create draft", container)).not.toBeNull();
  expect(container.querySelector("aside")?.textContent).toContain("feature");
});

test("after a create timeout the user can open the pull request that GitHub made", async () => {
  const { compare, container, create } = await prepareNew();
  const notify = spyOn(toastApi, "toastError");
  cleanups.push(() => notify.mockRestore());
  spyOn(client, "getCodePullRequest").mockResolvedValue({
    pullRequest: { ...PULL_REQUEST, number: 8 },
    status: "ready",
  });
  create.mockRejectedValueOnce(
    new NakamaApiError("GitHub CLI took too long to answer.", 504)
  );
  await chooseHead(container, "one");
  await typeIn(await titleField(container), "Keep this title");
  await typeIn(await descriptionField(container), "First line\nSecond line");
  await clickNamed("Edit labels");
  await chooseOption("feature");
  await clickNamed("Edit assignees");
  await chooseOption("ana");
  await clickNamed("Edit reviewers");
  await chooseOption("lee");
  compare.mockResolvedValueOnce({
    ...compared("one"),
    existing: {
      assignees: ["Ana"],
      body: "First line\r\nSecond line",
      labels: [],
      number: 8,
      reviewers: [],
      title: "Keep this title",
    },
  });
  await clickNamed("Create pull request", container);

  const open = await buttonNamed("Keep this title#8", container);
  expect(container.querySelector('input[aria-label="Title"]')).toBeNull();
  expect(
    container.querySelector('button[aria-label="Head branch: one"]')
  ).not.toBeNull();
  await act(async () => open.click());
  await waitFor(
    () =>
      container.querySelector("header")?.textContent?.includes("#8") ||
      undefined
  );
  const notice = notify.mock.calls[0]?.[0];
  expect(notice?.match(/labels|assignees|reviewers/g)).toEqual([
    "labels",
    "reviewers",
  ]);
  await clickNamed("History back", container);
  await clickNew(container);
  await chooseHead(container, "two");
  expect((await titleField(container)).value).toBe("Commit two");
});

test("a long commit title continues in the description", async () => {
  const { compare, container, create } = await prepareNew();
  const subject = `${"🎉".repeat(69)}rest of the title`;
  const [commit] = compared("one").commits;
  compare.mockResolvedValue({
    ...compared("one"),
    commits: commit ? [{ ...commit, title: subject }] : [],
  });
  await chooseHead(container, "one");
  expect((await titleField(container)).value).toBe(`${"🎉".repeat(69)}…`);
  await clickNamed("Create pull request", container);
  await waitFor(() => create.mock.calls[0]);
  expect(create.mock.calls[0]?.[0].body).toBe(
    "…rest of the title\n\n## Summary"
  );
});

test("a create that still runs keeps the form locked after leaving and coming back", async () => {
  const { compare, container, create } = await prepareNew();
  const pending = Promise.withResolvers<CreateCodePullRequestResponse>();
  create.mockImplementationOnce(() => pending.promise);
  await chooseHead(container, "one");
  await clickNamed("Create pull request", container);
  await waitFor(() => create.mock.calls[0]);
  await act(async () => window.dispatchEvent(new window.Event("focus")));
  expect(compare).toHaveBeenCalledTimes(1);

  await clickNamed("History back", container);
  await clickNew(container);
  const title = await titleField(container);
  expect(title.disabled).toBe(true);
  await pressEnter(title, true);
  expect(create).toHaveBeenCalledTimes(1);

  compare.mockResolvedValue({
    ...compared("one"),
    existing: {
      assignees: [],
      body: "",
      labels: [],
      number: 8,
      reviewers: [],
      title: "Commit one",
    },
  });
  await act(async () => pending.resolve({ failed: [], number: 8 }));
  await waitFor(() => container.querySelector("h2"));
  expect(container.querySelector('input[aria-label="Title"]')).toBeNull();
});

test("only the shortcut creates, refreshes the list, and replaces the history entry", async () => {
  const { container, create, queryClient, requests } = await prepareNew(false);
  const notify = spyOn(toastApi, "toastError");
  cleanups.push(() => notify.mockRestore());
  spyOn(client, "getCodePullRequest").mockResolvedValue({
    pullRequest: { ...PULL_REQUEST, number: 8 },
    status: "ready",
  });
  const pending = Promise.withResolvers<CreateCodePullRequestResponse>();
  create.mockImplementationOnce(() => pending.promise);
  await chooseHead(container, "one");
  const title = await titleField(container);
  const count = requests.length;

  const otherList = queryKeys.codePullRequests({
    ...requests[0],
    search: "other",
  });

  queryClient.setQueryData(otherList, { pullRequests: [] });

  await pressEnter(title, false);
  await pressEnter(title, true, true);
  expect(create).not.toHaveBeenCalled();
  await act(async () => {
    await pressEnter(title, true);
    await pressEnter(title, true);
  });
  expect(create).toHaveBeenCalledTimes(1);
  await waitFor(() => title.disabled || undefined);
  expect((await buttonNamed("Creating…", container)).disabled).toBe(true);

  await act(async () => pending.resolve({ failed: ["labels"], number: 8 }));
  await waitFor(
    () =>
      container.querySelector("header")?.textContent?.includes("#8") ||
      undefined
  );
  expect(notify).toHaveBeenCalledTimes(1);
  expect(queryClient.getQueryState(otherList)?.isInvalidated).toBe(true);
  await clickNamed("History back", container);
  await waitFor(() => container.querySelector('a[href="/pull-requests/new"]'));
  await waitFor(() => requests.length > count || undefined);
  await clickNew(container);
  await waitFor(() =>
    document.querySelector('input[aria-label="Search head branches"]')
  );
  expect(container.querySelector('input[aria-label="Title"]')).toBeNull();
});

test("a signed-out create keeps the form through a failed recheck", async () => {
  const { compare, container, create } = await prepareNew();
  await chooseHead(container, "one");
  await typeIn(await titleField(container), "Keep this title");
  create.mockRejectedValueOnce(new Error("GitHub CLI is not signed in."));
  compare.mockResolvedValueOnce({ ...compared("empty"), status: "signed-out" });
  await clickNamed("Create pull request", container);
  await waitFor(() => container.querySelector("form [role=alert]"));

  expect((await titleField(container)).value).toBe("Keep this title");
  expect((await buttonNamed("Create pull request", container)).disabled).toBe(
    true
  );
  await clickNamed("Compare again", container);
  await waitFor(() => createButton(container)?.disabled === false || undefined);
});

test("picker and menu shortcuts do not create a pull request", async () => {
  const nativeEvent = globalThis.Event;
  globalThis.Event = window.Event;
  cleanups.push(() => {
    globalThis.Event = nativeEvent;
  });

  const { container, create } = await prepareNew();
  await chooseHead(container, "one");
  await titleField(container);

  await clickNamed("Head branch: one", container);

  const branches = await waitFor(() =>
    document.querySelector<HTMLElement>(
      'input[aria-label="Search head branches"]'
    )
  );

  await pressEnter(branches, true);
  expect(create).not.toHaveBeenCalled();

  await clickNamed("Edit labels", container);

  const labels = await waitFor(() =>
    document.querySelector<HTMLElement>('input[aria-label="Edit labels"]')
  );

  await pressEnter(labels, true);
  expect(create).not.toHaveBeenCalled();

  await clickNamed("Status action", container);

  const draft = await waitFor(() =>
    [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find(
      (option) => option.textContent === "Create draft"
    )
  );

  await pressEnter(draft, true);
  expect(create).not.toHaveBeenCalled();
});

test("a repository conflict reloads the remotes, shows the conflict and keeps the draft", async () => {
  const { branches, compare, container, create } = await prepareNew();
  await chooseHead(container, "one");
  await typeIn(
    await titleField(container),
    "Title from before the remote change"
  );

  const conflict = new NakamaApiError(
    "This project now uses another GitHub repository.",
    409,
    undefined,
    undefined,
    {
      code: CODE_PULL_REQUEST_REPOSITORY_CHANGED,
    }
  );

  branches.mockResolvedValueOnce({
    ...branchList,
    headRepository: "ana/new",
    repository: "acme/new",
  });
  create.mockRejectedValueOnce(conflict);
  compare.mockResolvedValueOnce({
    ...compared("empty"),
    missingBranch: "head",
    status: "not-found",
  });
  await clickNamed("Create pull request", container);
  await buttonNamed("Choose another branch", container);

  expect(branches).toHaveBeenCalledTimes(2);
  expect(container.querySelector("[role=alert]")?.textContent).toBe(
    conflict.message
  );
  await chooseHead(container, "two");
  expect((await titleField(container)).value).toBe(
    "Title from before the remote change"
  );
  await clickNamed("Create pull request", container);
  await waitFor(() => create.mock.calls[1]);
  expect(create.mock.calls[1]?.[0]).toMatchObject({
    headRepository: "ana/new",
    repository: "acme/new",
  });
});

test("a repository conflict allows create again when the remotes match after reload", async () => {
  const { compare, container, create } = await prepareNew();
  create.mockRejectedValueOnce(
    new NakamaApiError("Repository changed.", 409, undefined, undefined, {
      code: CODE_PULL_REQUEST_REPOSITORY_CHANGED,
    })
  );
  await chooseHead(container, "one");
  await clickNamed("Create pull request", container);
  await waitFor(() => compare.mock.calls[1]);

  const button = await waitFor(() => {
    const found = createButton(container);

    return found?.disabled ? undefined : found;
  });

  await act(async () => button.click());
  await waitFor(() => create.mock.calls[1]);

  expect(create.mock.calls[1]?.[0]).toMatchObject({
    headRepository: "ana/app",
    repository: "acme/app",
  });
});

test("a failed focus refresh keeps the editor mounted and the typed text", async () => {
  const { compare, container, create } = await prepareNew(false);
  await chooseHead(container, "one");
  const editor = await descriptionField(container);
  await typeIn(editor, "Keep my edit");
  const pending = Promise.withResolvers<CodePullRequestCompareResponse>();
  compare.mockImplementationOnce(() => pending.promise);
  await act(async () => window.dispatchEvent(new window.Event("focus")));
  await waitFor(() => compare.mock.calls[1]);

  await act(async () => pending.reject(new Error("Slow GitHub response")));
  await waitFor(() => container.querySelector("form [role=alert]"));
  expect(await descriptionField(container)).toBe(editor);
  expect(editor.value).toBe("Keep my edit");
  await pressEnter(editor, true);
  expect(create).not.toHaveBeenCalled();
});

test("a create during a focus refresh is sent and ignores the late compare", async () => {
  const { compare, container, create } = await prepareNew(false);
  await chooseHead(container, "one");
  const title = await titleField(container);
  const late = Promise.withResolvers<CodePullRequestCompareResponse>();
  compare.mockImplementationOnce(() => late.promise);
  create.mockImplementationOnce(noReply);
  await act(async () => window.dispatchEvent(new window.Event("focus")));
  await waitFor(() => compare.mock.calls[1]);

  await clickNamed("Create pull request", container);
  await waitFor(() => create.mock.calls[0]);
  expect(compare.mock.calls[1]?.[3]?.aborted).toBe(true);
  await act(async () => late.resolve(compared("empty")));
  expect(await titleField(container)).toBe(title);
});

test("a slow list never delays opening the created pull request", async () => {
  const { container } = await prepareNew(false);
  spyOn(client, "listCodePullRequests").mockImplementation(noReply);
  spyOn(client, "getCodePullRequest").mockResolvedValue({
    pullRequest: { ...PULL_REQUEST, number: 8 },
    status: "ready",
  });
  await chooseHead(container, "one");
  await clickNamed("Create pull request", container);

  await waitFor(
    () =>
      container.querySelector("header")?.textContent?.includes("#8") ||
      undefined
  );
});

test("a failed create sends an error toast after the user leaves", async () => {
  const { container, create } = await prepareNew();
  const pending = Promise.withResolvers<CreateCodePullRequestResponse>();
  create.mockImplementationOnce(() => pending.promise);
  const notify = spyOn(toastApi, "toastError");
  cleanups.push(() => notify.mockRestore());
  await chooseHead(container, "one");
  await clickNamed("Create pull request", container);
  await buttonNamed("Creating…", container);
  await clickNamed("History back", container);
  await act(async () =>
    pending.reject(new Error("Could not create pull request"))
  );
  await waitFor(() => notify.mock.calls[0]);
  expect(create).toHaveBeenCalledTimes(1);
});

test("a failed keyboard create returns focus to the description field", async () => {
  const { container, create } = await prepareNew();
  const pending = Promise.withResolvers<CreateCodePullRequestResponse>();
  create.mockImplementationOnce(() => pending.promise);
  await chooseHead(container, "one");
  const editor = await descriptionField(container);
  await act(async () => editor.focus());
  await pressEnter(editor, true);
  await buttonNamed("Creating…", container);
  const back = await buttonNamed("History back", container);
  await act(async () => back.focus());
  expect(document.activeElement).toBe(back);
  await act(async () =>
    pending.reject(new Error("Could not create pull request"))
  );
  await waitFor(() => document.activeElement === editor || undefined);
  expect(create).toHaveBeenCalledTimes(1);
});
