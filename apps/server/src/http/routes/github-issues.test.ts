import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import path from "node:path";
import {
  argsFile,
  codeRequest,
  fakeGh,
  fakeGhReply,
  ghArgs,
  ghArgument,
  ghFile,
  homeFolder,
  projectFolder,
  REPOSITORY,
  saveProject,
  setupFakeGh,
} from "./github-pull-requests-test-helpers";

setupFakeGh("nakama-github-issues-test-");

function row(
  number: number,
  overrides: {
    labels?: { color: string; name: string }[];
    labelCount?: number;
    state?: "CLOSED" | "OPEN";
  } = {}
) {
  const { labels = [], labelCount = labels.length, state = "OPEN" } = overrides;

  return {
    assignees: { nodes: [{ login: "dana" }] },
    author: { login: "mhdafif" },
    closedByPullRequestsReferences: {
      nodes: [
        {
          number: 12,
          repository: { nameWithOwner: "Acme/Billing-API" },
          state: "MERGED",
          title: "Speed",
          url: "https://github.com/acme/billing-api/pull/12",
        },
      ],
      totalCount: 1,
    },
    comments: { totalCount: 3 },
    labels: { nodes: labels, totalCount: labelCount },
    number,
    state,
    stateReason: state === "CLOSED" ? "COMPLETED" : null,
    title: `Issue ${number}`,
    updatedAt: "2026-12-14T10:00:00Z",
    url: `https://github.com/acme/billing-api/issues/${number}`,
  };
}

const PAGE_INFO = { endCursor: "end-_cursor=", startCursor: "start-cursor=" };

const PLAIN_REPLY = {
  data: {
    repository: {
      closedCount: { totalCount: 4 },
      hasIssuesEnabled: true,
      list: { nodes: [row(7), row(6)], pageInfo: PAGE_INFO, totalCount: 9 },
      openCount: { totalCount: 9 },
      viewerPermission: "WRITE",
    },
  },
};

const SEARCH_REPLY = {
  data: {
    closedSearch: { issueCount: 2 },
    found: {
      issueCount: 1,
      nodes: [row(5)],
      pageInfo: PAGE_INFO,
    },
    openSearch: { issueCount: 1 },
    repository: { hasIssuesEnabled: true },
  },
};

function listIssues(params: Record<string, string> = {}) {
  return codeRequest(
    `issues?${new URLSearchParams({ path: projectFolder(), ...params })}`
  );
}

describe.skipIf(process.platform === "win32")("issues list route", () => {
  test("lists a page with the counts of each tab", async () => {
    fakeGhReply(PLAIN_REPLY);

    const response = await listIssues();

    expect(response.status).toBe(200);

    const body = await response.json();

    expect(body).toMatchObject({
      canTriage: true,
      counts: { closed: 4, open: 9 },
      endCursor: "end-_cursor=",
      page: 1,
      pageSize: 25,
      repository: REPOSITORY,
      startCursor: "start-cursor=",
      status: "ready",
      total: 9,
    });
    expect(body.issues[1]).toEqual({
      assignees: ["dana"],
      author: "mhdafif",
      comments: 3,
      labelCount: 0,
      labels: [],
      linkedPullRequests: 1,
      number: 6,
      pullRequests: [
        {
          number: 12,
          repository: REPOSITORY,
          state: "merged",
          title: "Speed",
          url: "https://github.com/acme/billing-api/pull/12",
        },
      ],
      state: "open",
      stateReason: null,
      title: "Issue 6",
      updatedAt: "2026-12-14T10:00:00Z",
      url: "https://github.com/acme/billing-api/issues/6",
    });
    expect(ghArgument("find")).toBe("false");
  });

  test("a light read lists the rows without the slow fields", async () => {
    const {
      closedByPullRequestsReferences: _linked,
      comments: _comments,
      labels: _labels,
      ...lightRow
    } = row(7);

    const { repository } = PLAIN_REPLY.data;

    const reply = {
      data: {
        repository: {
          ...repository,
          list: { ...repository.list, nodes: [lightRow] },
        },
      },
    };

    fakeGh(`printf '%s' '${JSON.stringify(reply)}'`);

    const response = await listIssues({ light: "1" });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      counts: { closed: 4, open: 9 },
      issues: [{ assignees: ["dana"], number: 7, title: "Issue 7" }],
      status: "ready",
    });
    expect(ghArgument("full")).toBe("false");

    // A full read must not take a reply without them for a real one.
    expect((await listIssues()).status).toBe(502);
    expect(ghArgument("full")).toBe("true");
  });

  test("turns a label into a filter and keeps it with search", async () => {
    fakeGhReply(SEARCH_REPLY);

    const response = await listIssues({ label: "bug", search: "timeout" });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      counts: { closed: 2, open: 1 },
      total: 1,
    });
    expect(ghArgument("find")).toBe("true");

    const search = ghArgument("search") ?? "";

    expect(search).toContain("repo:acme/billing-api");
    expect(search).toContain("is:issue");
    expect(search).toContain('label:"bug"');
    expect(search).toContain('"timeout"');
    expect(ghArgument("open")).toContain('label:"bug"');
    expect(ghArgument("closed")).toContain('label:"bug"');
  });

  test("finds the issues the signed-in account created", async () => {
    fakeGhReply(SEARCH_REPLY);

    const response = await listIssues({ show: "created" });

    expect(response.status).toBe(200);
    expect(ghArgument("find")).toBe("true");
    expect(ghArgument("search")).toContain("author:@me");
    expect(ghArgs().join("\n")).not.toContain("viewer {");
  });

  test("finds the issues assigned to the signed-in account", async () => {
    fakeGhReply(SEARCH_REPLY);

    const response = await listIssues({ show: "assigned", state: "closed" });

    expect(response.status).toBe(200);
    expect(ghArgument("search")).toContain("assignee:@me");
    expect(ghArgument("search")).toContain("is:closed");
  });

  test("keeps the label filter when it shows the issues of the account", async () => {
    fakeGhReply(SEARCH_REPLY);

    const response = await listIssues({ label: "bug", show: "assigned" });

    expect(response.status).toBe(200);
    expect(ghArgument("find")).toBe("true");
    expect(ghArgument("search")).toContain('label:"bug"');
    expect(ghArgument("search")).toContain("assignee:@me");
  });

  test("finds the issues of one person and keeps the label filter", async () => {
    fakeGhReply(SEARCH_REPLY);

    const response = await listIssues({ assignee: "dana-w", label: "bug" });

    expect(response.status).toBe(200);
    expect(ghArgument("find")).toBe("true");

    for (const query of ["search", "open", "closed"]) {
      expect(ghArgument(query)).toContain("assignee:dana-w");
      expect(ghArgument(query)).toContain('label:"bug"');
    }
  });

  test("finds the issues nobody is assigned to", async () => {
    fakeGhReply(SEARCH_REPLY);

    const response = await listIssues({ assignee: "@none" });

    expect(response.status).toBe(200);
    expect(ghArgument("find")).toBe("true");
    expect(ghArgument("search")).toContain("no:assignee");
    expect(ghArgument("search")).not.toContain("@none");
  });

  test("refuses an assignee that is not a login before it runs gh", async () => {
    fakeGhReply(PLAIN_REPLY);

    const response = await listIssues({ assignee: "dana repo:cli/cli" });

    expect(response.status).toBe(400);
    expect(existsSync(argsFile())).toBe(false);
  });

  test("keeps search text inside its quotes", async () => {
    fakeGhReply(SEARCH_REPLY);

    const response = await listIssues({ search: 'x" repo:cli/cli "' });

    expect(response.status).toBe(200);

    const search = ghArgument("search") ?? "";

    expect(search.split('"')).toHaveLength(3);
    expect(ghArgument("open")).toContain('"x  repo:cli/cli"');
  });

  test("passes a cursor with a dash or an underscore to the next page", async () => {
    fakeGhReply(PLAIN_REPLY);

    const response = await listIssues({
      after: "Y3Vyc29yOnYy-O5pEc_g==",
      page: "2",
    });

    expect(response.status).toBe(200);
    expect(ghArgument("after")).toBe("Y3Vyc29yOnYy-O5pEc_g==");
  });

  test("hides the label and people pickers from a reader", async () => {
    fakeGhReply({
      data: {
        repository: {
          closedCount: { totalCount: 4 },
          hasIssuesEnabled: true,
          list: { nodes: [], pageInfo: PAGE_INFO, totalCount: 0 },
          openCount: { totalCount: 0 },
          viewerPermission: "READ",
        },
      },
    });

    const response = await listIssues();

    expect(await response.json()).toMatchObject({ canTriage: false });
  });

  test("reports issues turned off on the repository", async () => {
    fakeGhReply({ data: { repository: { hasIssuesEnabled: false } } });

    const response = await listIssues();

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      issues: [],
      status: "issues-disabled",
    });
  });

  test("refuses a filter it does not know before it runs gh", async () => {
    fakeGhReply(PLAIN_REPLY);

    const response = await listIssues({ show: "bogus" });

    expect(response.status).toBe(400);
    expect(existsSync(argsFile())).toBe(false);
  });

  test("refuses a later page with no cursor", async () => {
    fakeGhReply(PLAIN_REPLY);

    const response = await listIssues({ page: "3" });

    expect(response.status).toBe(400);
    expect(existsSync(argsFile())).toBe(false);
  });

  test("answers 404 for a folder that is not a saved project", async () => {
    fakeGhReply(PLAIN_REPLY);

    const response = await listIssues({
      path: path.join(homeFolder(), "elsewhere"),
    });

    expect(response.status).toBe(404);
    expect(existsSync(argsFile())).toBe(false);
  });

  test("reports a project with no GitHub remote", async () => {
    saveProject(null);
    fakeGhReply(PLAIN_REPLY);

    const response = await listIssues();

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      issues: [],
      status: "no-remote",
    });
    expect(existsSync(argsFile())).toBe(false);
  });

  test("reports signed-out when gh has no login", async () => {
    fakeGh("exit 4");

    const response = await listIssues();

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ghPath: ghFile(),
      issues: [],
      status: "signed-out",
    });
  });

  test("reports no-access when GitHub cannot find the repository", async () => {
    fakeGh(
      `printf '%s' '{"errors":[{"path":["repository"],"type":"NOT_FOUND"}]}'\nexit 1`
    );

    const response = await listIssues();

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      issues: [],
      status: "no-access",
    });
  });

  test("still lists issues when GitHub hides a linked pull request", async () => {
    const hidden = row(7);

    const reply = {
      data: {
        repository: {
          ...PLAIN_REPLY.data.repository,
          list: {
            ...PLAIN_REPLY.data.repository.list,
            nodes: [
              {
                ...hidden,
                closedByPullRequestsReferences: {
                  nodes: [null],
                  totalCount: 1,
                },
              },
              row(6),
            ],
          },
        },
      },
    };

    const list = ["repository", "list", "nodes", 0];

    const linked = {
      path: [...list, "closedByPullRequestsReferences", "nodes", 0],
      type: "FORBIDDEN",
    };

    fakeGh(
      `printf '%s' '${JSON.stringify({ ...reply, errors: [linked] })}'\nexit 1`
    );

    const response = await listIssues();

    expect(response.status).toBe(200);

    const { issues } = await response.json();

    expect(issues).toHaveLength(2);
    expect(issues[0]).toMatchObject({
      linkedPullRequests: 1,
      pullRequests: [],
    });

    fakeGh(
      `printf '%s' '${JSON.stringify({ ...reply, errors: [linked, { path: list, type: "FORBIDDEN" }] })}'\nexit 1`
    );

    expect((await listIssues()).status).toBe(502);
  });

  test("keeps a reply it cannot read", async () => {
    fakeGhReply({ data: { repository: { hasIssuesEnabled: true } } });

    const response = await listIssues();

    expect(response.status).toBe(502);
  });
});
