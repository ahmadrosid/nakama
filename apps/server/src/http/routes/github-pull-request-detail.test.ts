import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";

import {
  act,
  argsFile,
  codeRequest,
  commentEvent,
  conversationReply,
  detailReply,
  fakeGh,
  fakeGhHttpError,
  fakeGhWrite,
  ghArgs,
  ghArgument,
  ghFile,
  HEAD_SHA,
  inputFile,
  projectFolder,
  REPOSITORY,
  readConversation,
  readDetail,
  readThreads,
  reviewEvent,
  setupFakeGh,
  threadEdge,
  threadsReply,
} from "./github-pull-requests-test-helpers";

setupFakeGh("nakama-github-pull-request-detail-test-");

describe.skipIf(process.platform === "win32")("pull request detail", () => {
  test("reads the pull request, its people, checks and merge state", async () => {
    fakeGh(`printf '%s' '${JSON.stringify(detailReply())}'`);

    const response = await readDetail();

    expect(response.status).toBe(200);

    const { pullRequest, status } = await response.json();

    expect(status).toBe("ready");
    expect(pullRequest).toMatchObject({
      can: {
        merge: true,
        reopen: false,
        review: true,
        triage: true,
        updateBranch: true,
      },
      head: "mhdafif:billing",
      headSha: HEAD_SHA,
      hasPendingReview: true,
      hiddenChecks: 3,
      hiddenCheckStates: { pending: 1, success: 2 },
      mergeMethods: ["squash"],
      mergeStatus: "conflicts",
      repository: REPOSITORY,
      reviewRequired: false,
      state: "open",
    });
    expect(pullRequest.checks).toMatchObject([
      { group: "CI", name: "test", runId: 91, state: "failure" },
      { name: "deploy", runId: null, state: "pending", url: null },
    ]);
    expect(pullRequest.reviewers).toEqual([
      { kind: "user", name: "lee", state: "pending" },
      { kind: "team", name: "Core", state: "pending" },
      { kind: "user", name: "dana", state: "approved" },
    ]);
  });

  test("lists the issues the pull request closes, with their repository", async () => {
    fakeGh(`printf '%s' '${JSON.stringify(detailReply())}'`);

    const { pullRequest } = await (await readDetail()).json();

    expect(pullRequest.closingIssueCount).toBe(3);
    expect(pullRequest.closingIssues).toEqual([
      {
        number: 12,
        repository: "acme/billing-api",
        state: "open",
        stateReason: null,
        title: "Usage bar",
        url: "https://github.com/acme/billing-api/issues/12",
      },
      {
        number: 41,
        repository: "octo/shared-ui",
        state: "closed",
        stateReason: "not-planned",
        title: "Shared usage bar",
        url: "https://github.com/octo/shared-ui/issues/41",
      },
    ]);
  });

  test("still shows the pull request when GitHub hides a linked issue", async () => {
    const reply = detailReply();
    const linked = reply.data.repository.pullRequest.closingIssuesReferences;
    const path = ["repository", "pullRequest", "closingIssuesReferences"];

    const hidden = {
      data: {
        repository: {
          ...reply.data.repository,
          pullRequest: {
            ...reply.data.repository.pullRequest,
            closingIssuesReferences: {
              ...linked,
              nodes: [linked.nodes[0], null],
            },
          },
        },
      },
      errors: [{ path: [...path, "nodes", 1], type: "FORBIDDEN" }],
    };

    fakeGh(`printf '%s' '${JSON.stringify(hidden)}'\nexit 1`);

    const { pullRequest, status } = await (await readDetail()).json();

    expect(status).toBe("ready");
    expect(
      pullRequest.closingIssues.map(({ number }: { number: number }) => number)
    ).toEqual([12]);
  });

  test("offers no write action to an author with read access", async () => {
    const reply = detailReply({
      viewerDidAuthor: true,
      viewerPermission: "READ",
    });

    fakeGh(`printf '%s' '${JSON.stringify(reply)}'`);

    const { pullRequest } = await (await readDetail()).json();

    expect(pullRequest.can).toMatchObject({
      draft: true,
      merge: false,
      rerun: false,
      review: false,
      triage: false,
    });
  });

  test("reports a pull request that does not exist", async () => {
    fakeGh(
      `echo '{"errors":[{"path":["repository","pullRequest"],"type":"NOT_FOUND"}]}'\nexit 1`
    );

    const response = await readDetail();

    expect(await response.json()).toEqual({
      pullRequest: null,
      status: "not-found",
    });
  });

  test("reports signed-out with the gh it found", async () => {
    fakeGh("exit 4");

    const response = await readDetail();

    expect(await response.json()).toEqual({
      ghPath: ghFile(),
      pullRequest: null,
      status: "signed-out",
    });
  });

  test("refuses a number that is not a number before it runs gh", async () => {
    fakeGh("exit 0");

    const response = await readDetail("7%2Fmerge");

    expect(response.status).toBe(400);
    expect(existsSync(argsFile())).toBe(false);
  });

  test("merges comments, reviews and threads by date and hides empty reviews", async () => {
    fakeGh(
      `printf '%s' '${JSON.stringify(
        conversationReply({
          events: [
            reviewEvent("E3", "2026-12-14T10:30:00Z", "APPROVED", ""),
            reviewEvent("E2", "2026-12-14T10:40:00Z", "COMMENTED", " "),
            commentEvent("E1", "2026-12-14T11:00:00Z"),
          ],
          threads: [threadEdge("T1", "2026-12-14T10:50:00Z")],
        })
      )}'`
    );

    const response = await readConversation();

    expect(response.status).toBe(200);

    const { cursor, items, status } = await response.json();

    expect(status).toBe("ready");
    expect(cursor).toBeNull();
    expect(
      items.map((item: { event?: { kind: string }; kind: string }) =>
        item.event ? item.event.kind : item.kind
      )
    ).toEqual(["approved", "thread", "comment"]);
  });

  test("holds back items newer than a list that has more pages", async () => {
    fakeGh(
      `printf '%s' '${JSON.stringify(
        conversationReply({
          events: [
            commentEvent("E1", "2026-12-14T10:00:00Z"),
            commentEvent("E2", "2026-12-14T12:00:00Z"),
          ],
          moreEvents: true,
          threads: [
            threadEdge("T1", "2026-12-14T11:00:00Z"),
            threadEdge("T2", "2026-12-14T13:00:00Z"),
          ],
        })
      )}'`
    );

    const first = await (await readConversation()).json();

    expect(
      first.items.map(
        (item: { event?: { id: string }; thread?: { id: string } }) =>
          item.event?.id ?? item.thread?.id
      )
    ).toEqual(["IC_E1", "PRRT_T1", "IC_E2"]);
    expect(first.cursor).toEqual(expect.any(String));

    await readConversation(first.cursor);

    expect(ghArgument("events")).toBe("cursor-E2");
    expect(ghArgument("threads")).toBe("cursor-T1");
  });

  test("keeps a review that was submitted long after it started", async () => {
    fakeGh(
      `printf '%s' '${JSON.stringify(
        conversationReply({
          events: [
            reviewEvent(
              "E0",
              "2026-12-14T10:59:00Z",
              "APPROVED",
              "",
              "2026-12-14T10:00:00Z"
            ),
            ...Array.from({ length: 9 }, (_, index) =>
              commentEvent(`E${index + 1}`, `2026-12-14T10:1${index}:00Z`)
            ),
          ],
          moreEvents: true,
          threads: [],
        })
      )}'`
    );

    const { cursor, items } = await (await readConversation()).json();

    expect(items).toHaveLength(10);
    expect(items[0].event.id).toBe("PRR_E0");

    await readConversation(cursor);

    expect(ghArgument("events")).toBe("cursor-E9");
  });

  test("refuses a cursor it did not make before it runs gh", async () => {
    fakeGh("exit 0");

    const response = await readConversation("not-a-cursor");

    expect(response.status).toBe(400);
    expect(existsSync(argsFile())).toBe(false);
  });

  test("reads review threads a page at a time", async () => {
    fakeGh(`printf '%s' '${JSON.stringify(threadsReply("T40"))}'`);

    const response = await readThreads("T20");

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      cursor: "T40",
      status: "ready",
      threads: [
        {
          canReply: true,
          canResolve: true,
          comments: [
            { id: "IC_1", isPending: false },
            { id: "IC_9", isPending: true },
          ],
          hiddenComments: 2,
          line: 4,
          path: "a.ts",
          side: "left",
          snippet: "@@ -4 +4 @@\n-old",
        },
      ],
      total: 25,
    });
    expect(ghArgument("cursor")).toBe("T20");
  });

  test("starts the threads at the first page and stops at the last", async () => {
    fakeGh(`printf '%s' '${JSON.stringify(threadsReply(null))}'`);

    const response = await readThreads();

    expect((await response.json()).cursor).toBeNull();
    expect(ghArgument("cursor")).toBe("null");
  });

  test("refuses a thread page that is too long before it runs gh", async () => {
    fakeGh("exit 0");

    const response = await readThreads("x".repeat(1001));

    expect(response.status).toBe(400);
    expect(existsSync(argsFile())).toBe(false);
  });

  test("lists changed files and marks a cut diff", async () => {
    const file = { additions: 1, deletions: 0, previous_filename: null };

    const files = [
      { ...file, filename: "a.ts", patch: "x".repeat(12_000), status: "added" },
      { ...file, filename: "b.png", patch: null, status: "added" },
    ];

    fakeGh(`printf '%s' '${JSON.stringify(files)}'`);

    const response = await codeRequest(
      `pull-requests/7/files?${new URLSearchParams({ page: "2", path: projectFolder() })}`
    );

    expect((await response.json()).files).toMatchObject([
      { cut: true, path: "a.ts" },
      { cut: false, patch: null, path: "b.png" },
    ]);
    expect(ghArgs()).toContain(
      "repos/acme/billing-api/pulls/7/files?per_page=20&page=2"
    );
  });
});

describe.skipIf(process.platform === "win32")("pull request actions", () => {
  const PULL = "repos/acme/billing-api/pulls/7";
  const ISSUE = "repos/acme/billing-api/issues/7";

  test.each([
    [{ action: "close" }, "PATCH", PULL, { state: "closed" }],
    [{ action: "reopen" }, "PATCH", PULL, { state: "open" }],
    [
      { action: "comment", body: "@file" },
      "POST",
      `${ISSUE}/comments`,
      { body: "@file" },
    ],
    [{ action: "edit", title: "New" }, "PATCH", PULL, { title: "New" }],
    [
      { action: "edit", body: "", title: "New" },
      "PATCH",
      PULL,
      { body: "", title: "New" },
    ],
    [
      { action: "merge", headSha: HEAD_SHA, method: "squash" },
      "PUT",
      `${PULL}/merge`,
      { merge_method: "squash", sha: HEAD_SHA },
    ],
    [
      {
        action: "merge",
        commitMessage: "Body",
        commitTitle: "Title (#7)",
        headSha: HEAD_SHA,
        method: "merge",
      },
      "PUT",
      `${PULL}/merge`,
      {
        commit_message: "Body",
        commit_title: "Title (#7)",
        merge_method: "merge",
        sha: HEAD_SHA,
      },
    ],
    [
      { action: "toggle", field: "label", name: "bug", on: true },
      "POST",
      `${ISSUE}/labels`,
      { labels: ["bug"] },
    ],
    [
      { action: "toggle", field: "assignee", name: "dana", on: false },
      "DELETE",
      `${ISSUE}/assignees`,
      { assignees: ["dana"] },
    ],
    [
      { action: "toggle", field: "reviewer", name: "dana", on: true },
      "POST",
      `${PULL}/requested_reviewers`,
      { reviewers: ["dana"] },
    ],
  ])("sends %j to GitHub", async (action, method, endpoint, input) => {
    fakeGhWrite();

    const response = await act(action);

    expect(response.status).toBe(204);
    expect(ghArgs().slice(0, 4)).toEqual(["api", "--method", method, endpoint]);
    expect(JSON.parse(readFileSync(inputFile(), "utf8"))).toEqual(input);
  });

  test.each([
    [
      { action: "toggle", field: "label", name: "a/../b", on: false },
      ["api", "--method", "DELETE", `${ISSUE}/labels/a%2F..%2Fb`],
    ],
    [
      { action: "rerun", runId: 91, scope: "failed" },
      [
        "api",
        "--method",
        "POST",
        "repos/acme/billing-api/actions/runs/91/rerun-failed-jobs",
      ],
    ],
    [
      { action: "rerun", runId: 91, scope: "all" },
      [
        "api",
        "--method",
        "POST",
        "repos/acme/billing-api/actions/runs/91/rerun",
      ],
    ],
    [{ action: "draft" }, ["pr", "ready", "7", "--repo", REPOSITORY, "--undo"]],
    [{ action: "ready" }, ["pr", "ready", "7", "--repo", REPOSITORY]],
  ])("runs gh for %j", async (action, args) => {
    fakeGhWrite();

    const response = await act(action);

    expect(response.status).toBe(204);
    expect(ghArgs().filter(Boolean)).toEqual(args);
  });

  test.each([
    [{ action: "merge", method: "squash" }],
    [{ action: "update-branch", method: "rebase" }],
    [{ action: "update-branch", headSha: HEAD_SHA, method: "squash" }],
    [{ action: "comment", body: "  " }],
    [{ action: "edit" }],
    [{ action: "reply", body: "Yes", threadId: "1/../2" }],
    [
      {
        action: "review",
        body: "",
        event: "request-changes",
        headSha: HEAD_SHA,
      },
    ],
    [{ action: "toggle", field: "assignee", name: "a/b", on: true }],
    [{ action: "delete" }],
  ])("refuses %j before it runs gh", async (action) => {
    fakeGhWrite();

    const response = await act(action);

    expect(response.status).toBe(400);
    expect(existsSync(argsFile())).toBe(false);
  });

  test("refuses a member who is not an organization admin", async () => {
    fakeGhWrite();

    const response = await act({ action: "close" }, true);

    expect(response.status).toBe(403);
    expect(existsSync(argsFile())).toBe(false);
  });

  test("refuses when the project now has another repository", async () => {
    fakeGhWrite();

    const response = await act({ action: "close", repository: "acme/other" });

    expect(response.status).toBe(409);
    expect(existsSync(argsFile())).toBe(false);
  });

  test("is not served outside the desktop app", async () => {
    delete process.env.NAKAMA_DESKTOP;
    fakeGhWrite();

    const response = await act({ action: "close" });

    expect(response.status).toBe(404);
    expect(existsSync(argsFile())).toBe(false);
  });

  test.each([
    [403, 403],
    [404, 404],
    [405, 409],
    [409, 409],
    [500, 502],
  ])("turns GitHub status %d into %d with no GitHub text", async (from, to) => {
    fakeGhHttpError(from);

    const response = await act({
      action: "merge",
      headSha: HEAD_SHA,
      method: "squash",
    });

    expect(response.status).toBe(to);
    expect(await response.text()).not.toContain("secret detail");
  });
});

describe.skipIf(process.platform === "win32")("pull request reviews", () => {
  const PULL = "repos/acme/billing-api/pulls/7";

  const lineComment = {
    action: "line-comment",
    body: "Why?",
    file: "src/a.ts",
    headSha: HEAD_SHA,
    line: 4,
    side: "right",
  };

  function fakeGhReview({
    headSha = HEAD_SHA,
    pending = false,
    reply = "{}",
    threadOn = "PR_7",
  } = {}) {
    const target = {
      data: {
        node: { pullRequest: { id: threadOn } },
        repository: {
          pullRequest: {
            headRefOid: headSha,
            id: "PR_7",
            reviews: {
              nodes: pending ? [{ fullDatabaseId: "88", id: "PRR_88" }] : [],
            },
          },
        },
      },
    };

    fakeGh(
      `case "$*" in\n*--input*) /bin/cat > '${inputFile()}'; printf '%s' '${reply}';;\n*) printf '%s' '${JSON.stringify(target)}';;\nesac`
    );
  }

  function sent() {
    return JSON.parse(readFileSync(inputFile(), "utf8"));
  }

  test("adds a line comment at once when no review is pending", async () => {
    fakeGhReview();

    expect((await act(lineComment)).status).toBe(204);
    expect(ghArgs()).toContain(`${PULL}/comments`);
    expect(sent()).toEqual({
      body: "Why?",
      commit_id: HEAD_SHA,
      line: 4,
      path: "src/a.ts",
      side: "RIGHT",
    });
  });

  test("adds a line comment to the pending review", async () => {
    fakeGhReview({ pending: true });

    expect((await act(lineComment)).status).toBe(204);
    expect(sent().variables).toEqual({
      body: "Why?",
      line: 4,
      path: "src/a.ts",
      review: "PRR_88",
      side: "RIGHT",
    });
  });

  test("reports a line comment that GitHub dropped", async () => {
    fakeGhReview({
      pending: true,
      reply: '{"data":{"addPullRequestReviewThread":{"thread":null}}}',
    });

    expect((await act(lineComment)).status).toBe(409);
  });

  test("refuses a line comment on a commit that is no longer the head", async () => {
    fakeGhReview({ headSha: "b".repeat(40) });

    expect((await act(lineComment)).status).toBe(409);
    expect(existsSync(inputFile())).toBe(false);
  });

  test.each([
    [{ action: "reply", body: "Yes", threadId: "PRRT_1" }],
    [{ action: "resolve", on: true, threadId: "PRRT_1" }],
  ])("sends %j only to a thread of this pull request", async (action) => {
    fakeGhReview();

    expect((await act(action)).status).toBe(204);
    expect(sent().variables.thread).toBe("PRRT_1");

    rmSync(inputFile());
    fakeGhReview({ threadOn: "PR_8" });

    expect((await act(action)).status).toBe(404);
    expect(existsSync(inputFile())).toBe(false);
  });

  test.each([
    ["merge", "MERGE"],
    ["rebase", "REBASE"],
  ])("updates the branch with a %s", async (method, updateMethod) => {
    fakeGhReview();

    const response = await act({
      action: "update-branch",
      headSha: HEAD_SHA,
      method,
    });

    expect(response.status).toBe(204);
    expect(sent().query).toContain("updatePullRequestBranch");
    expect(sent().variables).toEqual({
      head: HEAD_SHA,
      method: updateMethod,
      pull: "PR_7",
    });
  });

  test("does not update a branch that has new commits", async () => {
    fakeGhReview({ headSha: "b".repeat(40) });

    const response = await act({
      action: "update-branch",
      headSha: HEAD_SHA,
      method: "rebase",
    });

    expect(response.status).toBe(409);
    expect(existsSync(inputFile())).toBe(false);
  });

  test("starts a review when none is pending", async () => {
    fakeGhReview();

    const response = await act({
      action: "review",
      body: "",
      event: "approve",
      headSha: HEAD_SHA,
    });

    expect(response.status).toBe(204);
    expect(ghArgs()).toContain(`${PULL}/reviews`);
    expect(sent()).toEqual({ body: "", commit_id: HEAD_SHA, event: "APPROVE" });
  });

  test("submits the pending review", async () => {
    fakeGhReview({ pending: true });

    const response = await act({
      action: "review",
      body: "",
      event: "comment",
      headSha: HEAD_SHA,
    });

    expect(response.status).toBe(204);
    expect(ghArgs()).toContain(`${PULL}/reviews/88/events`);
    expect(sent()).toEqual({ body: "", event: "COMMENT" });
  });

  test("does not approve new commits with a pending review", async () => {
    fakeGhReview({ headSha: "b".repeat(40), pending: true });

    const response = await act({
      action: "review",
      body: "",
      event: "approve",
      headSha: HEAD_SHA,
    });

    expect(response.status).toBe(409);
    expect(existsSync(inputFile())).toBe(false);
  });

  test("refuses an empty comment review when none is pending", async () => {
    fakeGhReview();

    const response = await act({
      action: "review",
      body: " ",
      event: "comment",
      headSha: HEAD_SHA,
    });

    expect(response.status).toBe(400);
    expect(existsSync(inputFile())).toBe(false);
  });
});
