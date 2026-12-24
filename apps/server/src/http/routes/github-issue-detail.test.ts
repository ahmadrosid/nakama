import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import type { JsonValue } from "@nakama/core";
import {
  argsFile,
  codeRequest,
  fakeGh,
  fakeGhReply,
  ghArgument,
  projectFolder,
  REPOSITORY,
  setupFakeGh,
} from "./github-pull-requests-test-helpers";

setupFakeGh("nakama-github-issue-detail-test-");

function detailReply(
  overrides: {
    locked?: boolean;
    state?: "CLOSED" | "OPEN";
    viewerCanUpdate?: boolean;
    viewerPermission?: string;
  } = {}
) {
  const {
    locked = false,
    state = "OPEN",
    viewerCanUpdate = true,
    viewerPermission = "WRITE",
  } = overrides;

  return {
    data: {
      repository: {
        hasIssuesEnabled: true,
        issueOrPullRequest: {
          __typename: "Issue",
          assignees: { nodes: [{ login: "dana" }], totalCount: 1 },
          author: { login: "mhdafif" },
          body: "The page is slow",
          closedAt: null,
          closedByPullRequestsReferences: {
            nodes: [
              null,
              {
                number: 12,
                repository: { nameWithOwner: "Acme/Billing-API" },
                state: "MERGED",
                title: "Speed",
                url: "https://github.com/acme/billing-api/pull/12",
              },
            ],
            totalCount: 2,
          },
          comments: { totalCount: 3 },
          createdAt: "2026-12-13T09:00:00Z",
          issueType: null,
          labels: { nodes: [{ color: "ff0000", name: "bug" }], totalCount: 2 },
          locked,
          milestone: { title: "v1" },
          number: 7,
          state,
          stateReason: state === "CLOSED" ? "NOT_PLANNED" : null,
          subIssuesSummary: { completed: 2, total: 5 },
          title: "Slow page",
          updatedAt: "2026-12-14T10:00:00Z",
          url: "https://github.com/acme/billing-api/issues/7",
          viewerCanAssign: true,
          viewerCanClose: true,
          viewerCanLabel: true,
          viewerCanReopen: false,
          viewerCanUpdate,
        },
        viewerPermission,
      },
    },
  };
}

function readIssue(number = "7") {
  return codeRequest(
    `issues/${number}?${new URLSearchParams({ path: projectFolder() })}`
  );
}

function readTimeline(after?: string) {
  const query = new URLSearchParams({ path: projectFolder() });

  if (after) {
    query.set("after", after);
  }

  return codeRequest(`issues/7/timeline?${query}`);
}

describe.skipIf(process.platform === "win32")("issue detail route", () => {
  test("reads the issue, its people, its labels and the pull requests", async () => {
    fakeGhReply(detailReply());

    const response = await readIssue();

    expect(response.status).toBe(200);

    const { issue, status } = await response.json();

    expect(status).toBe("ready");
    expect(issue).toMatchObject({
      assignees: ["dana"],
      author: "mhdafif",
      body: "The page is slow",
      comments: 3,
      createdAt: "2026-12-13T09:00:00Z",
      labels: [{ color: "ff0000", name: "bug" }],
      milestone: "v1",
      number: 7,
      pullRequestCount: 2,
      repository: "acme/billing-api",
      state: "open",
      subIssues: { completed: 2, total: 5 },
      title: "Slow page",
      url: "https://github.com/acme/billing-api/issues/7",
    });
    expect(issue.can).toEqual({
      close: true,
      comment: true,
      edit: true,
      reopen: false,
      triage: true,
    });
    expect(issue.pullRequests).toEqual([
      {
        number: 12,
        repository: "acme/billing-api",
        state: "merged",
        title: "Speed",
        url: "https://github.com/acme/billing-api/pull/12",
      },
    ]);
  });

  test("hides editing when GitHub does not allow it", async () => {
    fakeGhReply(detailReply({ state: "CLOSED", viewerCanUpdate: false }));

    const response = await readIssue();

    const { issue } = await response.json();

    expect(issue.can).toMatchObject({
      close: false,
      edit: false,
      reopen: false,
    });
    expect(issue.stateReason).toBe("not-planned");
  });

  test.each([
    ["READ", false],
    ["WRITE", true],
  ])(
    "lets %s access comment on a locked issue: %p",
    async (viewerPermission, comment) => {
      fakeGhReply(detailReply({ locked: true, viewerPermission }));

      const { issue } = await (await readIssue()).json();

      expect(issue.can.comment).toBe(comment);
    }
  );

  test("sends a pull request number to the pull request page", async () => {
    fakeGhReply({
      data: {
        repository: {
          hasIssuesEnabled: true,
          issueOrPullRequest: { __typename: "PullRequest" },
        },
      },
    });

    const response = await readIssue();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      issue: null,
      status: "is-pull-request",
    });
  });

  test("reports a number GitHub cannot find", async () => {
    fakeGhReply({
      data: {
        repository: { hasIssuesEnabled: true, issueOrPullRequest: null },
      },
    });

    const response = await readIssue();

    expect(await response.json()).toEqual({
      issue: null,
      status: "not-found",
    });
  });

  test("reports issues turned off on the repository", async () => {
    fakeGhReply({
      data: {
        repository: { hasIssuesEnabled: false, issueOrPullRequest: null },
      },
    });

    const response = await readIssue();

    expect(await response.json()).toEqual({
      issue: null,
      repository: REPOSITORY,
      status: "issues-disabled",
    });
  });

  test("reports issues turned off when GitHub fails the lookup", async () => {
    fakeGh(
      `printf '%s' '{"data":{"repository":{"hasIssuesEnabled":false,"issueOrPullRequest":null}},"errors":[{"type":"NOT_FOUND","path":["repository","issueOrPullRequest"],"message":"Could not resolve to an issue or pull request with the number of 22."}]}'\nexit 1`
    );

    const response = await readIssue();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      issue: null,
      repository: REPOSITORY,
      status: "issues-disabled",
    });
  });

  test("reports a number GitHub cannot find when the repository has issues", async () => {
    fakeGh(
      `printf '%s' '{"data":{"repository":{"hasIssuesEnabled":true,"issueOrPullRequest":null}},"errors":[{"type":"NOT_FOUND","path":["repository","issueOrPullRequest"],"message":"Could not resolve to an issue or pull request with the number of 22."}]}'\nexit 1`
    );

    const response = await readIssue();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      issue: null,
      status: "not-found",
    });
  });

  test("refuses a number that is not one before it runs gh", async () => {
    fakeGhReply(detailReply());

    const response = await readIssue("0");

    expect(response.status).toBe(400);
    expect(existsSync(argsFile())).toBe(false);
  });
});

describe.skipIf(process.platform === "win32")("issue timeline route", () => {
  function timelineReply(endCursor: string | null) {
    const nodes: JsonValue[] = [
      {
        __typename: "IssueComment",
        author: { login: "dana" },
        body: "Same here",
        createdAt: "2026-12-14T11:00:00Z",
        id: "IC_1",
        url: "https://github.com/acme/billing-api/issues/7#issuecomment-1",
      },
      {
        __typename: "LabeledEvent",
        actor: { login: "mhdafif" },
        createdAt: "2026-12-14T12:00:00Z",
        id: "LE_1",
        label: { color: "ff0000", name: "bug" },
      },
      {
        __typename: "ClosedEvent",
        actor: { login: "mhdafif" },
        createdAt: "2026-12-14T13:00:00Z",
        id: "CE_1",
        stateReason: "COMPLETED",
      },
      {
        __typename: "CrossReferencedEvent",
        actor: null,
        createdAt: "2026-12-14T14:00:00Z",
        id: "CRE_1",
        source: {
          __typename: "PullRequest",
          number: 12,
          repository: { nameWithOwner: "Acme/Billing-API" },
          state: "MERGED",
          title: "Speed",
          url: "https://github.com/acme/billing-api/pull/12",
        },
      },
      {
        __typename: "CrossReferencedEvent",
        actor: { login: "dana" },
        createdAt: "2026-12-14T15:00:00Z",
        id: "CRE_2",
        source: {
          __typename: "Issue",
          number: 9,
          repository: { nameWithOwner: "acme/billing-api" },
          state: "OPEN",
          title: "Another issue",
          url: "https://github.com/acme/billing-api/issues/9",
        },
      },
    ];

    return {
      data: {
        repository: {
          issue: {
            timelineItems: {
              nodes,
              pageInfo: { endCursor, hasNextPage: endCursor !== null },
            },
          },
        },
      },
    };
  }

  test("reads comments and the changes GitHub made", async () => {
    fakeGhReply(timelineReply("C40"));

    const response = await readTimeline();

    expect(response.status).toBe(200);

    const { cursor, items, status } = await response.json();

    expect(status).toBe("ready");
    expect(cursor).toBe("C40");
    expect(items[0]).toMatchObject({
      comment: { author: "dana", body: "Same here", cut: false },
      kind: "comment",
    });
    expect(items[1]).toMatchObject({
      actor: "mhdafif",
      color: "ff0000",
      kind: "labeled",
      name: "bug",
    });
    expect(items[2]).toMatchObject({
      kind: "closed",
      stateReason: "completed",
    });
    expect(items[3]).toMatchObject({
      kind: "referenced",
      pullRequest: {
        number: 12,
        repository: "acme/billing-api",
        state: "merged",
      },
    });
    expect(items[4]).toMatchObject({
      actor: "dana",
      kind: "referenced",
      pullRequest: null,
    });
  });

  test("reads a small first page and bigger later pages", async () => {
    fakeGhReply(timelineReply("C40"));

    await readTimeline();
    const first = Number(ghArgument("first"));

    await readTimeline("C10");

    expect(ghArgument("after")).toBe("C10");
    expect(Number(ghArgument("first"))).toBeGreaterThan(first);
  });

  test("still reads the timeline when GitHub hides a linked item", async () => {
    const { data } = timelineReply(null);
    const { nodes, pageInfo } = data.repository.issue.timelineItems;

    const hidden = {
      data: {
        repository: {
          issue: { timelineItems: { nodes: [nodes[0], null], pageInfo } },
        },
      },
      errors: [
        {
          path: ["repository", "issue", "timelineItems", "nodes", 1, "source"],
          type: "FORBIDDEN",
        },
      ],
    };

    fakeGh(`printf '%s' '${JSON.stringify(hidden)}'\nexit 1`);

    const response = await readTimeline();

    expect(response.status).toBe(200);

    const { items, status } = await response.json();

    expect(status).toBe("ready");
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      comment: { body: "Same here" },
      kind: "comment",
    });
  });

  test("reads an assignee that is not a person", async () => {
    const event = {
      __typename: "AssignedEvent",
      actor: { login: "dana" },
      createdAt: "2026-12-14T10:00:00Z",
    };

    fakeGhReply({
      data: {
        repository: {
          hasIssuesEnabled: true,
          issue: {
            timelineItems: {
              nodes: [
                { ...event, assignee: { login: "copilot" }, id: "A_1" },
                { ...event, assignee: {}, id: "A_2" },
              ],
              pageInfo: { endCursor: null, hasNextPage: false },
            },
          },
        },
      },
    });

    const response = await readTimeline();

    expect(response.status).toBe(200);
    expect((await response.json()).items).toMatchObject([
      { kind: "assigned", name: "copilot" },
      { kind: "assigned", name: "someone" },
    ]);
  });

  test("asks for the next page after a cursor and stops at the last", async () => {
    fakeGhReply(timelineReply(null));

    const response = await readTimeline("C40");

    expect((await response.json()).cursor).toBeNull();
    expect(ghArgument("after")).toBe("C40");
  });

  test("refuses a page that is too long before it runs gh", async () => {
    fakeGhReply(timelineReply(null));

    const response = await readTimeline("x".repeat(1001));

    expect(response.status).toBe(400);
    expect(existsSync(argsFile())).toBe(false);
  });

  test("answers issues-disabled when GitHub fails the lookup on a disabled repository", async () => {
    fakeGh(
      `printf '%s' '{"data":{"repository":{"hasIssuesEnabled":false,"issue":null}},"errors":[{"type":"NOT_FOUND","path":["repository","issue"],"message":"Could not resolve to an Issue with the number of 7."}]}'\nexit 1`
    );

    const response = await readTimeline();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      cursor: null,
      items: [],
      status: "issues-disabled",
    });
  });
});
