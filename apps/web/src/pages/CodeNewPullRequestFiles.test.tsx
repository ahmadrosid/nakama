import { expect, spyOn, test } from "bun:test";
import { act } from "react";
import { client } from "@/lib/client";
import { queryKeys } from "@/lib/query-keys";
import {
  buttonNamed,
  changedFile,
  chooseHead,
  chooseOption,
  clickNamed,
  compared,
  prepareNew,
  pressEnter,
  titleField,
  typeIn,
} from "./code-new-pull-request-test-helpers";
import {
  cleanups,
  openRow,
  PULL_REQUEST,
  renderPage,
  setUpCodeMode,
  waitFor,
} from "./code-pull-request-test-helpers";

setUpCodeMode();

test("without triage the sidebar has no metadata pickers", async () => {
  const { container, options } = await prepareNew(false);
  await chooseHead(container, "one");
  await buttonNamed("Create pull request", container);
  expect(
    container.querySelector('button[aria-label="Edit reviewers"]')
  ).toBeNull();
  expect(
    container.querySelector('button[aria-label="Edit assignees"]')
  ).toBeNull();
  expect(
    container.querySelector('button[aria-label="Edit labels"]')
  ).toBeNull();
  expect(options).not.toHaveBeenCalled();
});

test("files with changes and no patch link to the comparison without line comments", async () => {
  const { compare, container } = await prepareNew(false, true);
  compare.mockResolvedValueOnce({
    ...compared("one"),
    files: [{ ...changedFile, cut: true, patch: null }],
    filesMissing: true,
  });
  await chooseHead(container, "one");
  await clickNamed("Files 1+", container);

  const link = await waitFor(() =>
    container.querySelector<HTMLAnchorElement>("section a")
  );

  expect(link.href).toBe(compared("one").url!);
  expect(link.closest("section")?.querySelector("p")).not.toBeNull();
  expect(
    container.querySelector('button[aria-label^="Comment on line"]')
  ).toBeNull();
  expect(container.querySelector("aside")).toBeNull();
});

test("the detail Files tab keeps threads, line drafts, and the file filter and jump", async () => {
  const { container } = await renderPage("/repo", true);
  spyOn(client, "getCodePullRequest").mockResolvedValue({
    pullRequest: { ...PULL_REQUEST, changedFiles: 2 },
    status: "ready",
  });

  const files = spyOn(client, "listCodePullRequestFiles").mockResolvedValue({
    files: [changedFile, { ...changedFile, path: "src/two.ts" }],
    status: "ready",
  });

  const threads = spyOn(client, "listCodePullRequestThreads").mockResolvedValue(
    {
      cursor: null,
      status: "ready",
      threads: [
        {
          canReply: true,
          canResolve: true,
          comments: [
            {
              author: "lee",
              body: "Review note",
              createdAt: "2026-01-01T00:00:00Z",
              cut: false,
              id: "comment-1",
              isPending: false,
              url: "https://github.com/acme/app/pull/1#comment-1",
            },
          ],
          hiddenComments: 0,
          id: "thread-1",
          isOutdated: false,
          isResolved: false,
          line: 1,
          path: changedFile.path,
          side: "right",
          snippet: null,
        },
      ],
      total: 1,
    }
  );

  cleanups.push(() => {
    files.mockRestore();
    threads.mockRestore();
  });

  await openRow(container, "Change 1");
  await clickNamed("Files 2", container);

  const firstCard = await waitFor(() =>
    [...container.querySelectorAll("section")].find((section) =>
      section.textContent?.includes("Review note")
    )
  );

  await clickNamed("Comment on line 1", firstCard);

  const editor = await waitFor(() =>
    firstCard.querySelector<HTMLTextAreaElement>("textarea")
  );

  await typeIn(editor, "Keep this review draft");
  await clickNamed("Conversation", container);
  await clickNamed("Files 2", container);
  expect(
    (
      await waitFor(() =>
        container.querySelector<HTMLTextAreaElement>(
          'textarea[aria-label="Comment on line R1"]'
        )
      )
    ).value
  ).toBe("Keep this review draft");

  const filter = await waitFor(() =>
    container.querySelector<HTMLInputElement>(
      'input[aria-label="Filter files"]'
    )
  );

  await typeIn(filter, "two.ts");

  const tree = await waitFor(() =>
    container.querySelector('nav[aria-label="Changed files"]')
  );

  expect(tree.querySelector('[title="src/one.ts"]')).toBeNull();

  const card = await waitFor(() =>
    container.querySelector<HTMLButtonElement>(
      'section button:has([title="src/two.ts"])'
    )
  );

  await act(async () => card.click());
  expect(card.getAttribute("aria-expanded")).toBe("false");
  await clickNamed("two.ts", tree);
  expect(card.getAttribute("aria-expanded")).toBe("true");
});

test("on Files the shortcut submits from the title but not from the filter", async () => {
  const { container, create } = await prepareNew(false, true);
  await chooseHead(container, "one");
  await clickNamed("Files 1", container);

  const filter = await waitFor(() =>
    container.querySelector<HTMLElement>('input[aria-label="Filter files"]')
  );

  await pressEnter(filter, true);
  expect(create).not.toHaveBeenCalled();
  await pressEnter(await titleField(container), true);
  await waitFor(() => create.mock.calls[0]);
  expect(create).toHaveBeenCalledTimes(1);
});

test("a new commit keeps a closed detail file closed through loading", async () => {
  const { container, queryClient } = await renderPage("/repo", true);
  const details = { ...PULL_REQUEST, changedFiles: 1 };
  spyOn(client, "getCodePullRequest").mockResolvedValue({
    pullRequest: details,
    status: "ready",
  });

  const files = spyOn(client, "listCodePullRequestFiles").mockResolvedValue({
    files: [changedFile],
    status: "ready",
  });

  const threads = spyOn(client, "listCodePullRequestThreads").mockResolvedValue(
    { cursor: null, status: "ready", threads: [], total: 0 }
  );

  cleanups.push(() => {
    files.mockRestore();
    threads.mockRestore();
  });
  await openRow(container, "Change 1");
  await clickNamed("Files 1", container);

  const fileCard = () =>
    container.querySelector<HTMLButtonElement>(
      'section button:has([title="src/one.ts"])'
    );

  const card = await waitFor(fileCard);
  await act(async () => card.click());

  const next =
    Promise.withResolvers<
      Awaited<ReturnType<typeof client.listCodePullRequestFiles>>
    >();

  files.mockImplementationOnce(() => next.promise);

  await act(async () => {
    queryClient.setQueryData(queryKeys.codePullRequest("/repo", 1), {
      pullRequest: { ...details, headSha: "b".repeat(40) },
      status: "ready",
    });
  });
  await waitFor(() => !fileCard() || undefined);
  await act(async () =>
    next.resolve({ files: [changedFile], status: "ready" })
  );
  expect((await waitFor(fileCard)).getAttribute("aria-expanded")).toBe("false");
});

test.each([
  ["Edit assignees", 10],
  ["Edit labels", 20],
] as const)(
  "stops the %s picker at its selection limit",
  async (picker, limit) => {
    const { container, options } = await prepareNew();

    const names = Array.from(
      { length: limit + 1 },
      (_, index) => `choice-${index}`
    );

    options.mockResolvedValueOnce({
      hiddenLabels: 0,
      hiddenPeople: 0,
      labels: names.map((name) => ({ color: "222222", name })),
      people: names,
      status: "ready",
    });
    await chooseHead(container, "one");
    await clickNamed(picker, container);

    for (const name of names.slice(0, limit)) {
      await chooseOption(name);
    }

    const extra = await waitFor(() =>
      document.querySelector<HTMLElement>(
        `[role=option][data-value="choice-${limit}"][aria-disabled="true"]`
      )
    );

    await chooseOption("choice-0");
    await waitFor(
      () => extra.getAttribute("aria-disabled") === "false" || undefined
    );
  }
);

test("an unlinked commit author uses an initial without a GitHub image", async () => {
  const { compare, container } = await prepareNew(false);
  const reply = compared("one");
  compare.mockResolvedValueOnce({
    ...reply,
    commits: reply.commits.map((commit) => ({ ...commit, login: null })),
  });
  await chooseHead(container, "one");
  await clickNamed("Commits 1", container);
  const row = await waitFor(() => container.querySelector("ol li"));

  expect(row.querySelector("img")).toBeNull();
  expect(row.querySelector('[aria-hidden="true"]')?.textContent).toBe("a");
});
