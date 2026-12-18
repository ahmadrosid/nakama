import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { getUserConfigDir } from "@nakama/core";
import { createInMemoryDatabaseAdapter } from "@nakama/db";
import { setupTestConfigDir } from "../../test-config-dir";
import { createMinimalHonoApp } from "../test-app-helpers";
import { setupFreshInstallSession } from "../test-session-helpers";

setupTestConfigDir("nakama-github-pull-requests-test-");

const BASE = "http://localhost:4310";

const saved = {
  desktop: process.env.NAKAMA_DESKTOP,
  fixPath: process.env.NAKAMA_DISABLE_FIX_PATH,
  home: process.env.HOME,
  path: process.env.PATH,
};

let binDir: string;

let homeDir: string;

let folder: string;

function restore(key: string, value: string | undefined) {
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
}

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

function argsFile() {
  return path.join(binDir, "args.txt");
}

function fakeGh(script: string) {
  const file = path.join(binDir, "gh");

  writeFileSync(
    file,
    `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsFile()}'\n${script}\n`
  );
  chmodSync(file, 0o755);
}

type GhReply = typeof PLAIN_REPLY | typeof SEARCH_REPLY;

function fakeGhReply(reply: GhReply) {
  fakeGh(`printf '%s' '${JSON.stringify(reply)}'`);
}

function ghArgs() {
  return readFileSync(argsFile(), "utf8").split("\n");
}

function ghArgument(name: string) {
  return ghArgs()
    .find((line) => line.startsWith(`${name}=`))
    ?.slice(name.length + 1);
}

function saveProject(remote: string | null) {
  mkdirSync(path.join(folder, ".git"), { recursive: true });
  writeFileSync(path.join(folder, ".git", "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(
    path.join(folder, ".git", "config"),
    remote ? `[remote "origin"]\n\turl = ${remote}\n` : ""
  );
  writeFileSync(
    path.join(getUserConfigDir(), "code-projects.json"),
    JSON.stringify({ projects: [{ name: "billing-api", path: folder }] })
  );
}

async function listPullRequests(params: Record<string, string> = {}) {
  const databaseAdapter = createInMemoryDatabaseAdapter();
  const { app } = createMinimalHonoApp({ databaseAdapter });

  const session = await setupFreshInstallSession(
    app,
    databaseAdapter,
    "admin@org.com"
  );

  const query = new URLSearchParams({ path: folder, ...params });

  return app.fetch(
    new Request(`${BASE}/v1/code/github/pull-requests?${query}`, {
      headers: session.headers({}, session.orgId!),
    })
  );
}

beforeEach(() => {
  rmSync(path.join(getUserConfigDir(), "code-projects.json"), { force: true });
  binDir = mkdtempSync(path.join(tmpdir(), "nakama-fake-gh-"));
  homeDir = realpathSync(mkdtempSync(path.join(tmpdir(), "nakama-fake-home-")));
  folder = path.join(homeDir, "billing-api");
  process.env.HOME = homeDir;
  process.env.NAKAMA_DESKTOP = "1";
  process.env.NAKAMA_DISABLE_FIX_PATH = "1";
  process.env.PATH = binDir;
  saveProject("https://github.com/acme/billing-api.git");
});

afterEach(() => {
  restore("NAKAMA_DESKTOP", saved.desktop);
  restore("NAKAMA_DISABLE_FIX_PATH", saved.fixPath);
  restore("HOME", saved.home);
  restore("PATH", saved.path);
  rmSync(binDir, { force: true, recursive: true });
  rmSync(homeDir, { force: true, recursive: true });
});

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
      path: path.join(homeDir, "elsewhere"),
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
      ghPath: path.join(binDir, "gh"),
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
