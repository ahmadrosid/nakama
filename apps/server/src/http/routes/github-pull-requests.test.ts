import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import path from "node:path";
import { createInMemoryDatabaseAdapter } from "@nakama/db";
import { createMinimalHonoApp } from "../test-app-helpers";
import { setupFreshInstallSession } from "../test-session-helpers";

import {
  argsFile,
  BASE,
  fakeGh,
  ghArgument,
  ghFile,
  homeFolder,
  projectFolder,
  saveProject,
  setupFakeGh,
} from "./github-pull-requests-test-helpers";

setupFakeGh("nakama-github-pull-requests-test-");

function row(
  number: number,
  overrides: { isDraft?: boolean; reviewDecision?: "APPROVED" | null } = {}
) {
  return {
    additions: 12,
    author: { login: "mhdafif" },
    commits: {
      nodes: [
        {
          commit: {
            statusCheckRollup: {
              contexts: { checkRunCountsByState: [] },
              state: "SUCCESS",
            },
          },
        },
      ],
    },
    deletions: 3,
    headRefName: `feature/${number}`,
    id: `PR_${number}`,
    isDraft: false,
    latestOpinionatedReviews: { nodes: [] },
    number,
    reviewDecision: "APPROVED",
    state: "OPEN",
    title: `Pull request ${number}`,
    updatedAt: "2026-12-14T10:00:00Z",
    url: `https://github.com/acme/billing-api/pull/${number}`,
    ...overrides,
  };
}

const PAGE_INFO = { endCursor: "end-_cursor=", startCursor: "start-cursor=" };

const PLAIN_REPLY = {
  data: {
    repository: {
      closedCount: { totalCount: 4 },
      list: { nodes: [row(7), row(6)], pageInfo: PAGE_INFO, totalCount: 9 },
      mergedCount: { totalCount: 30 },
      openCount: { totalCount: 9 },
    },
  },
};

const SEARCH_REPLY = {
  data: {
    closedSearch: { issueCount: 0 },
    found: {
      issueCount: 1,
      nodes: [row(5, { isDraft: true, reviewDecision: null })],
      pageInfo: PAGE_INFO,
    },
    mergedSearch: { issueCount: 2 },
    openSearch: { issueCount: 1 },
    repository: {},
  },
};

type GhReply = typeof PLAIN_REPLY | typeof SEARCH_REPLY;

function fakeGhReply(reply: GhReply) {
  fakeGh(`printf '%s' '${JSON.stringify(reply)}'`);
}

async function listPullRequests(params: Record<string, string> = {}) {
  const databaseAdapter = createInMemoryDatabaseAdapter();
  const { app } = createMinimalHonoApp({ databaseAdapter });

  const session = await setupFreshInstallSession(
    app,
    databaseAdapter,
    "admin@org.com"
  );

  const query = new URLSearchParams({ path: projectFolder(), ...params });

  return app.fetch(
    new Request(`${BASE}/v1/code/github/pull-requests?${query}`, {
      headers: session.headers({}, session.orgId!),
    })
  );
}

describe.skipIf(process.platform === "win32")("pull requests route", () => {
  test("lists a page with the counts of each tab", async () => {
    fakeGhReply(PLAIN_REPLY);

    const response = await listPullRequests();

    expect(response.status).toBe(200);

    const body = await response.json();

    expect(body).toMatchObject({
      counts: { closed: 4, merged: 30, open: 9 },
      endCursor: "end-_cursor=",
      page: 1,
      pageSize: 25,
      startCursor: "start-cursor=",
      status: "ready",
      total: 9,
    });
    expect(body.pullRequests[0]).toEqual({
      additions: 12,
      author: "mhdafif",
      branch: "feature/7",
      checks: "passing",
      deletions: 3,
      isDraft: false,
      number: 7,
      review: "approved",
      title: "Pull request 7",
      updatedAt: "2026-12-14T10:00:00Z",
      url: "https://github.com/acme/billing-api/pull/7",
    });
    expect(ghArgument("find")).toBe("false");
  });

  test("a light read lists the rows without the slow fields", async () => {
    const {
      additions: _additions,
      commits: _commits,
      deletions: _deletions,
      latestOpinionatedReviews: _reviews,
      reviewDecision: _decision,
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

    const response = await listPullRequests({ light: "1" });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      counts: { closed: 4, merged: 30, open: 9 },
      pullRequests: [{ checks: null, number: 7, title: "Pull request 7" }],
      status: "ready",
    });
    expect(ghArgument("full")).toBe("false");

    // A full read must not take a reply without them for a real one.
    expect((await listPullRequests()).status).toBe(502);
    expect(ghArgument("full")).toBe("true");
  });

  test("turns the filters into a GitHub search", async () => {
    fakeGhReply(SEARCH_REPLY);

    const response = await listPullRequests({
      review: "awaiting",
      show: "mine",
    });

    expect(response.status).toBe(200);

    const body = await response.json();

    expect(body).toMatchObject({
      counts: { closed: 0, merged: 2, open: 1 },
      total: 1,
    });
    expect(body.pullRequests).toHaveLength(1);
    expect(body.pullRequests[0]).toMatchObject({
      isDraft: true,
      review: "awaiting",
    });
    expect(ghArgument("find")).toBe("true");
    const search = ghArgument("search") ?? "";

    expect(search).toContain("repo:acme/billing-api");
    expect(search).toContain("is:open");
    expect(search).toContain("review:none");
    expect(search).toContain("author:@me");
    expect(search).not.toContain('""');
  });

  test("keeps search text inside its quotes", async () => {
    fakeGhReply(SEARCH_REPLY);

    const response = await listPullRequests({
      search: 'x" repo:cli/cli "',
    });

    expect(response.status).toBe(200);

    const search = ghArgument("search") ?? "";

    expect(search.startsWith("repo:acme/billing-api is:pr is:open")).toBe(true);
    expect(search.split('"')).toHaveLength(3);
    expect(ghArgument("merged")).toContain('"x  repo:cli/cli"');
  });

  test("passes a cursor with a dash or an underscore to the next page", async () => {
    fakeGhReply(PLAIN_REPLY);

    const response = await listPullRequests({
      after: "Y3Vyc29yOnYy-O5pEc_g==",
      page: "2",
    });

    expect(response.status).toBe(200);
    expect(ghArgument("after")).toBe("Y3Vyc29yOnYy-O5pEc_g==");
  });

  test("refuses a filter it does not know before it runs gh", async () => {
    fakeGhReply(PLAIN_REPLY);

    const response = await listPullRequests({ review: "bogus" });

    expect(response.status).toBe(400);
    expect(existsSync(argsFile())).toBe(false);
  });

  test("refuses a later page with no cursor", async () => {
    fakeGhReply(PLAIN_REPLY);

    const response = await listPullRequests({ page: "3" });

    expect(response.status).toBe(400);
    expect(existsSync(argsFile())).toBe(false);
  });

  test("answers 404 for a folder that is not a saved project", async () => {
    fakeGhReply(PLAIN_REPLY);

    const response = await listPullRequests({
      path: path.join(homeFolder(), "elsewhere"),
    });

    expect(response.status).toBe(404);
    expect(existsSync(argsFile())).toBe(false);
  });

  test("reports a project with no GitHub remote", async () => {
    saveProject(null);
    fakeGhReply(PLAIN_REPLY);

    const response = await listPullRequests();

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      pullRequests: [],
      status: "no-remote",
    });
    expect(existsSync(argsFile())).toBe(false);
  });

  test("reports signed-out when gh has no login", async () => {
    fakeGh("exit 4");

    const response = await listPullRequests();

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ghPath: ghFile(),
      pullRequests: [],
      status: "signed-out",
    });
  });

  test("reports no-access when GitHub cannot find the repository", async () => {
    fakeGh(
      `echo '{"errors":[{"path":["repository"],"type":"NOT_FOUND"}]}'\nexit 1`
    );

    const response = await listPullRequests();

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      pullRequests: [],
      status: "no-access",
    });
  });

  test("is not served outside the desktop app", async () => {
    delete process.env.NAKAMA_DESKTOP;
    fakeGhReply(PLAIN_REPLY);

    const response = await listPullRequests();

    expect(response.status).toBe(404);
    expect(existsSync(argsFile())).toBe(false);
  });
});
