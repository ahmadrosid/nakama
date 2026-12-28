import { expect, spyOn, test } from "bun:test";
import { NakamaApiError } from "@nakama/core/api-error";
import type { CodePullRequestCompareResponse } from "@nakama/core/contract";
import * as toastApi from "@nakama/ui/toast";
import { act } from "react";
import { client } from "@/lib/client";
import { selectCodeProject } from "@/lib/code-mode";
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
  titleField,
  typeIn,
} from "./code-new-pull-request-test-helpers";
import {
  cleanups,
  PULL_REQUEST,
  setUpCodeMode,
  waitFor,
} from "./code-pull-request-test-helpers";

setUpCodeMode();

test.each([
  {
    status: 504,
    existingBody: "Submitted body",
    laterBody: "Later edit",
    warn: true,
  },
  {
    status: 502,
    existingBody: "Someone else's body",
    laterBody: null,
    warn: false,
  },
  { status: 409, existingBody: "Submitted body", laterBody: null, warn: false },
  { status: 503, existingBody: null, laterBody: null, warn: false },
])(
  "keeps later or unmatched draft text after create status $status",
  async ({ status, existingBody, laterBody, warn }) => {
    const { compare, container, create } = await prepareNew();
    const notify = spyOn(toastApi, "toastError");
    cleanups.push(() => notify.mockRestore());
    spyOn(client, "getCodePullRequest").mockResolvedValue({
      pullRequest: { ...PULL_REQUEST, number: 8 },
      status: "ready",
    });
    create.mockRejectedValueOnce(new NakamaApiError("Create failed.", status));
    await chooseHead(container, "one");
    await typeIn(await titleField(container), "My draft title");
    const editor = await descriptionField(container);
    const submittedBody = existingBody === null ? "" : "Submitted body";
    await typeIn(editor, submittedBody);
    await clickNamed("Edit labels");
    await chooseOption("feature");

    const recheck = Promise.withResolvers<CodePullRequestCompareResponse>();
    compare.mockImplementationOnce(() => recheck.promise);
    await clickNamed("Create pull request", container);
    await waitFor(() => container.querySelector("form [role=alert]"));

    if (laterBody) {
      await typeIn(editor, laterBody);
    }

    await act(async () =>
      recheck.resolve({
        ...compared("one"),
        existing: {
          assignees: [],
          body: existingBody,
          labels: [],
          number: 8,
          reviewers: [],
          title: "My draft title",
        },
      })
    );
    await clickNamed("My draft title#8", container);
    await waitFor(
      () =>
        container.querySelector("header")?.textContent?.includes("#8") ||
        undefined
    );

    expect(notify).toHaveBeenCalledTimes(warn ? 1 : 0);
    await clickNamed("History back", container);
    await clickNew(container);
    await chooseHead(container, "two");
    expect((await titleField(container)).value).toBe("My draft title");
    expect((await descriptionField(container)).value).toBe(
      laterBody ?? submittedBody
    );
  }
);

test("ignores a late compare reply while showing the new pair", async () => {
  const { compare, container } = await prepareNew();
  const late = Promise.withResolvers<CodePullRequestCompareResponse>();
  compare.mockImplementationOnce(() => late.promise);
  await chooseHead(container, "slow");
  await waitFor(() => compare.mock.calls[0]);
  expect(container.querySelector('input[aria-label="Title"]')).toBeNull();

  await chooseHead(container, "two");
  expect((await titleField(container)).value).toBe("Commit two");
  await act(async () => late.resolve(compared("slow")));
  expect(compare.mock.calls[0]?.[3]?.aborted).toBe(true);
  expect((await titleField(container)).value).toBe("Commit two");
});

test("an automatic title follows the branch and typed text survives an empty comparison", async () => {
  const { container } = await prepareNew();
  await chooseHead(container, "one");
  expect((await titleField(container)).value).toBe("Commit one");
  await chooseHead(container, "two");
  expect((await titleField(container)).value).toBe("Commit two");
  await typeIn(await titleField(container), "My title");
  await typeIn(await descriptionField(container), "My description");
  await chooseHead(container, "empty");
  await waitFor(() => container.querySelector("h2"));
  expect(container.querySelector('input[aria-label="Title"]')).toBeNull();
  expect(container.querySelector("textarea")).toBeNull();
  await chooseHead(container, "one");

  expect((await titleField(container)).value).toBe("My title");
  expect((await descriptionField(container)).value).toBe("My description");
});

test("typed text keeps the full commit title out of the description", async () => {
  const { compare, container } = await prepareNew();
  const subject = "a".repeat(80);
  const [commit] = compared("two").commits;

  compare.mockImplementation(async (_, _base, head) =>
    head === "two" && commit
      ? { ...compared("two"), commits: [{ ...commit, title: subject }] }
      : compared(head)
  );
  await chooseHead(container, "one");
  await typeIn(await descriptionField(container), "My description");
  await chooseHead(container, "two");
  expect((await titleField(container)).value).toBe(subject);
  expect((await descriptionField(container)).value).toBe("My description");
});

test.each(["title", "description"] as const)(
  "an edit of the %s keeps a split commit title until the branch changes",
  async (edited) => {
    const { compare, container } = await prepareNew();
    const [commit] = compared("one").commits;

    compare.mockImplementation(async (_, _base, head) =>
      head === "one" && commit
        ? {
            ...compared("one"),
            commits: [{ ...commit, title: "a".repeat(80) }],
          }
        : compared(head)
    );
    await chooseHead(container, "one");
    const title = (await titleField(container)).value;
    const body = (await descriptionField(container)).value;
    expect(body).toContain("a".repeat(11));

    if (edited === "title") {
      await typeIn(await titleField(container), "Shorter");
      expect((await descriptionField(container)).value).toBe(body);
    } else {
      await typeIn(await descriptionField(container), "My text");
      expect((await titleField(container)).value).toBe(title);
    }

    await chooseHead(container, "two");
    expect((await titleField(container)).value).toBe(
      edited === "title" ? "Shorter" : "Commit two"
    );
    expect((await descriptionField(container)).value).toBe(
      edited === "title" ? "## Summary" : "My text"
    );
  }
);

test("reads conflicts only for a branch that is behind and continues to the form on request", async () => {
  const { compare, container } = await prepareNew();

  const conflicts = spyOn(
    client,
    "getCodePullRequestConflicts"
  ).mockResolvedValue({ conflicts: true });

  cleanups.push(() => conflicts.mockRestore());

  await chooseHead(container, "one");
  await titleField(container);
  expect(conflicts).not.toHaveBeenCalled();
  compare.mockResolvedValue({ ...compared("two"), behindBy: 1 });
  await chooseHead(container, "two");
  await waitFor(
    () =>
      container.querySelector("h2")?.textContent === "Conflicts with main" ||
      undefined
  );
  expect(container.querySelector('input[aria-label="Title"]')).toBeNull();
  await clickNamed("Continue anyway", container);
  expect((await titleField(container)).value).toBe("Commit two");
  expect((await buttonNamed("Create pull request", container)).disabled).toBe(
    false
  );
});

test("a failed conflict check can run again and does not replace a form with typed text", async () => {
  const { compare, container } = await prepareNew();

  const conflicts = spyOn(client, "getCodePullRequestConflicts")
    .mockRejectedValueOnce(new Error("Git took too long to answer."))
    .mockResolvedValue({ conflicts: true });

  cleanups.push(() => conflicts.mockRestore());
  compare.mockResolvedValue({ ...compared("one"), behindBy: 1 });
  await chooseHead(container, "one");
  const title = await titleField(container);
  await typeIn(title, "My title");
  await clickNamed("Try again", container);
  await waitFor(
    () =>
      container
        .querySelector("form")
        ?.textContent?.includes("Conflicts with main") || undefined
  );
  expect(await titleField(container)).toBe(title);
  expect(title.value).toBe("My title");
});

test("a rewritten base branch with the same counts is checked for conflicts again", async () => {
  const { compare, container } = await prepareNew();

  const conflicts = spyOn(client, "getCodePullRequestConflicts")
    .mockResolvedValueOnce({ conflicts: false })
    .mockResolvedValue({ conflicts: true });

  cleanups.push(() => conflicts.mockRestore());
  compare.mockResolvedValue({ ...compared("one"), behindBy: 1 });
  await chooseHead(container, "one");
  await titleField(container);
  await waitFor(() => conflicts.mock.calls.length === 1 || undefined);
  compare.mockResolvedValue({
    ...compared("one"),
    behindBy: 1,
    version: "rewritten...one",
  });
  await act(async () => window.dispatchEvent(new window.Event("focus")));
  await waitFor(
    () =>
      container.querySelector("h2")?.textContent === "Conflicts with main" ||
      undefined
  );
  expect(conflicts).toHaveBeenCalledTimes(2);
});

test("a branch search uses the loaded branches and asks GitHub only without a match", async () => {
  const { branches, container } = await prepareNew();

  const search = await waitFor(() =>
    document.querySelector<HTMLInputElement>(
      'input[aria-label="Search head branches"]'
    )
  );

  await typeIn(search, "TW");
  expect(
    [...document.querySelectorAll("[role=option]")].map((option) =>
      option.getAttribute("data-value")
    )
  ).toEqual(["two"]);
  expect(document.querySelector("[cmdk-list] [role=status]")).toBeNull();

  branches.mockResolvedValueOnce({
    ...branchList,
    heads: [{ name: "fresh", updatedAt: "2026-01-02T00:00:00Z" }],
  });
  await typeIn(search, "fresh");
  await chooseOption("fresh");
  expect(branches.mock.calls[1]?.[1]).toBe("fresh");
  expect((await titleField(container)).value).toBe("Commit fresh");
});

test("the open head picker searches GitHub for branches outside the initial list", async () => {
  const { branches, container, path } = await prepareNew();

  const distant = {
    name: "branch-outside-the-first-page",
    updatedAt: "2026-01-01T00:00:00Z",
  };

  branches.mockResolvedValueOnce({ ...branchList, heads: [distant] });

  const search = await waitFor(() =>
    document.querySelector<HTMLInputElement>(
      'input[aria-label="Search head branches"]'
    )
  );

  await typeIn(search, distant.name);
  await chooseOption(distant.name);

  expect(branches).toHaveBeenCalledWith(
    path,
    distant.name,
    expect.any(AbortSignal)
  );
  expect((await titleField(container)).value).toBe(`Commit ${distant.name}`);
});

test("the draft stays with its project when the active project changes", async () => {
  const { container, path } = await prepareNew();
  await chooseHead(container, "one");
  await typeIn(await titleField(container), "Project draft");
  await act(async () => selectCodeProject("~/personal/app"));
  await clickNew(container);
  await waitFor(() =>
    document.querySelector('input[aria-label="Search head branches"]')
  );
  expect(container.querySelector('input[aria-label="Title"]')).toBeNull();

  await act(async () => selectCodeProject(path));
  await clickNew(container);
  expect((await titleField(container)).value).toBe("Project draft");
});

test("a branch without typed text is not kept after navigation", async () => {
  const { compare, container } = await prepareNew();
  await chooseHead(container, "one");
  await titleField(container);
  await clickNamed("History back", container);
  await clickNew(container);
  await buttonNamed("Head branch", container);
  expect(container.querySelector('input[aria-label="Title"]')).toBeNull();
  expect(compare).toHaveBeenCalledTimes(1);
});

test("the title bar Back asks before it discards typed text", async () => {
  const { container } = await prepareNew();
  await chooseHead(container, "one");
  await typeIn(await titleField(container), "My draft");
  await clickNamed("Back", container);
  await clickNamed("Cancel");
  expect((await titleField(container)).value).toBe("My draft");

  await clickNamed("Back", container);
  await clickNamed("Discard");
  await clickNew(container);
  await buttonNamed("Head branch", container);
  expect(container.querySelector('input[aria-label="Title"]')).toBeNull();
});

test("remembers the draft after navigation and deletes it after Discard", async () => {
  const { container } = await prepareNew();
  await chooseHead(container, "one");
  await typeIn(await titleField(container), "My draft");
  await clickNamed("History back", container);
  await clickNew(container);
  expect((await titleField(container)).value).toBe("My draft");

  const back = await waitFor(() =>
    container.querySelector<HTMLAnchorElement>(
      'a[aria-label="Back to pull requests"]'
    )
  );

  await act(async () => back.click());
  await clickNamed("Discard");
  await clickNew(container);

  const blankBack = await waitFor(() =>
    container.querySelector<HTMLAnchorElement>(
      'a[aria-label="Back to pull requests"]'
    )
  );

  await act(async () => blankBack.click());
  await waitFor(() => container.querySelector('a[href="/pull-requests/new"]'));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

test("after a missing base a new choice opens the base picker", async () => {
  const { compare, container } = await prepareNew();
  compare.mockResolvedValueOnce({
    ...compared("empty"),
    missingBranch: "base",
    status: "not-found",
  });
  await chooseHead(container, "one");
  await clickNamed("Choose another branch", container);

  await waitFor(() =>
    document.querySelector('input[aria-label="Search base branches"]')
  );
  expect(
    container
      .querySelector('button[aria-label="Head branch: one"]')
      ?.getAttribute("aria-expanded")
  ).toBe("false");
});
