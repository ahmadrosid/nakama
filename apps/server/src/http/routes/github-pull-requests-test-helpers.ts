import { afterEach, beforeEach } from "bun:test";
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { JsonValue } from "@nakama/core";
import { getUserConfigDir } from "@nakama/core";
import { createInMemoryDatabaseAdapter } from "@nakama/db";
import { setupTestConfigDir } from "../../test-config-dir";
import { createMinimalHonoApp } from "../test-app-helpers";
import {
  loginUserSession,
  seedOrgAdmin,
  setupFreshInstallSession,
} from "../test-session-helpers";

export const BASE = "http://localhost:4310";

const saved = {
  desktop: process.env.NAKAMA_DESKTOP,
  fixPath: process.env.NAKAMA_DISABLE_FIX_PATH,
  home: process.env.HOME,
  path: process.env.PATH,
};

let binDir: string;

let homeDir: string;

let folder: string;

export function projectFolder() {
  return folder;
}

export function homeFolder() {
  return homeDir;
}

function restore(key: string, value: string | undefined) {
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
}

export function argsFile() {
  return path.join(binDir, "args.txt");
}

export function ghFile() {
  return path.join(binDir, "gh");
}

export function fakeGh(script: string) {
  const file = ghFile();

  writeFileSync(
    file,
    `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsFile()}'\n${script}\n`
  );
  chmodSync(file, 0o755);
}

export function ghArgs() {
  return readFileSync(argsFile(), "utf8").split("\n");
}

export function ghArgument(name: string) {
  return ghArgs()
    .find((line) => line.startsWith(`${name}=`))
    ?.slice(name.length + 1);
}

export function saveProject(remote: string | null) {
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

export function setupFakeGh(prefix: string) {
  setupTestConfigDir(prefix);

  beforeEach(() => {
    rmSync(path.join(getUserConfigDir(), "code-projects.json"), {
      force: true,
    });
    binDir = mkdtempSync(path.join(tmpdir(), "nakama-fake-gh-"));
    homeDir = realpathSync(
      mkdtempSync(path.join(tmpdir(), "nakama-fake-home-"))
    );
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
}

export const HEAD_SHA = "a".repeat(40);

export const REPOSITORY = "acme/billing-api";

export function inputFile() {
  return path.join(binDir, "input.json");
}

const comment = {
  author: { login: "dana" },
  body: "Looks good",
  createdAt: "2026-12-14T11:00:00Z",
  id: "IC_1",
  url: "https://github.com/acme/billing-api/pull/7#issuecomment-1",
};

export function detailReply(
  overrides: { viewerDidAuthor?: boolean; viewerPermission?: string } = {}
) {
  const { viewerDidAuthor = false, viewerPermission = "WRITE" } = overrides;

  return {
    data: {
      repository: {
        mergeCommitAllowed: false,
        pullRequest: {
          additions: 12,
          assignees: { nodes: [{ login: "dana" }] },
          author: { login: "mhdafif" },
          baseRefName: "main",
          body: "Adds billing",
          changedFiles: 2,
          closedAt: null,
          closingIssuesReferences: {
            nodes: [
              {
                number: 12,
                repository: { nameWithOwner: "Acme/Billing-API" },
                state: "OPEN",
                stateReason: null,
                title: "Usage bar",
                url: "https://github.com/acme/billing-api/issues/12",
              },
              {
                number: 41,
                repository: { nameWithOwner: "octo/shared-ui" },
                state: "CLOSED",
                stateReason: "NOT_PLANNED",
                title: "Shared usage bar",
                url: "https://github.com/octo/shared-ui/issues/41",
              },
            ],
            totalCount: 3,
          },
          commits: {
            nodes: [
              {
                commit: {
                  statusCheckRollup: {
                    contexts: {
                      checkRunCountsByState: [
                        { count: 1, state: "TIMED_OUT" },
                        { count: 1, state: "QUEUED" },
                      ],
                      nodes: [
                        {
                          __typename: "CheckRun",
                          checkSuite: {
                            workflowRun: {
                              databaseId: 91,
                              workflow: { name: "CI" },
                            },
                          },
                          conclusion: "TIMED_OUT",
                          detailsUrl: "https://github.com/run/91",
                          id: "CR_1",
                          name: "test",
                          status: "COMPLETED",
                        },
                        {
                          __typename: "StatusContext",
                          context: "deploy",
                          id: "SC_1",
                          state: "PENDING",
                          targetUrl: "javascript:alert(1)",
                        },
                      ],
                      statusContextCountsByState: [
                        { count: 1, state: "PENDING" },
                        { count: 2, state: "SUCCESS" },
                      ],
                      totalCount: 5,
                    },
                  },
                },
              },
            ],
          },
          createdAt: "2026-12-14T09:00:00Z",
          deletions: 3,
          headRefName: "billing",
          headRefOid: HEAD_SHA,
          headRepositoryOwner: { login: "mhdafif" },
          isCrossRepository: true,
          isDraft: false,
          labels: { nodes: [{ color: "ff0000", name: "bug" }] },
          lastEditedAt: null,
          latestReviews: {
            nodes: [
              { author: { login: "dana" }, state: "APPROVED" },
              { author: { login: "lee" }, state: "COMMENTED" },
            ],
          },
          locked: false,
          mergedAt: null,
          mergeStateStatus: "DIRTY",
          reviewDecision: null,
          number: 7,
          pendingReviews: { totalCount: 1 },
          reviewRequests: {
            nodes: [
              { requestedReviewer: { login: "lee" } },
              { requestedReviewer: { name: "Core" } },
              { requestedReviewer: null },
            ],
          },
          state: "OPEN",
          title: "Billing",
          updatedAt: "2026-12-14T10:00:00Z",
          url: "https://github.com/acme/billing-api/pull/7",
          viewerCanClose: true,
          viewerCanReopen: true,
          viewerCanUpdate: true,
          viewerCanUpdateBranch: true,
          viewerDidAuthor,
        },
        rebaseMergeAllowed: false,
        squashMergeAllowed: true,
        viewerPermission,
      },
    },
  };
}

export type CodeRequestBody = Record<
  string,
  boolean | number | string | string[]
>;

export async function codeRequest(
  pathname: string,
  {
    agent,
    body,
    databaseAdapter = createInMemoryDatabaseAdapter(),
    member = false,
    signal,
  }: {
    agent?: object;
    body?: CodeRequestBody;
    databaseAdapter?: ReturnType<typeof createInMemoryDatabaseAdapter>;
    member?: boolean;
    signal?: AbortSignal;
  } = {}
) {
  const { app } = createMinimalHonoApp({ agent, databaseAdapter });

  const admin = await setupFreshInstallSession(
    app,
    databaseAdapter,
    "admin@org.com"
  );

  let session: Awaited<ReturnType<typeof loginUserSession>> = admin;
  let orgId = admin.orgId!;

  if (member) {
    const user = await seedOrgAdmin(databaseAdapter, {
      email: "member@org.com",
      orgId: "org_code_member",
      role: "member",
      userId: "user_code_member",
    });

    session = await loginUserSession(
      app,
      user.email,
      user.password,
      user.orgId
    );
    orgId = user.orgId;
  }

  return app.fetch(
    new Request(`${BASE}/v1/code/github/${pathname}`, {
      body: body ? JSON.stringify(body) : undefined,
      headers: session.headers(
        {
          "content-type": "application/json",
          "X-CSRF-Token": session.csrfToken,
        },
        orgId
      ),
      method: body ? "POST" : "GET",
      signal,
    })
  );
}

export function readDetail(number = "7") {
  return codeRequest(
    `pull-requests/${number}?${new URLSearchParams({ path: folder })}`
  );
}

function reviewThread() {
  return {
    comments: {
      nodes: [{ ...comment, id: "IC_9", state: "PENDING" }],
      totalCount: 4,
    },
    diffSide: "LEFT",
    id: "PRRT_1",
    isOutdated: false,
    isResolved: false,
    line: 4,
    path: "a.ts",
    root: {
      nodes: [
        { ...comment, diffHunk: "@@ -4 +4 @@\n-old", state: "SUBMITTED" },
      ],
    },
    subjectType: "LINE",
    viewerCanReply: true,
    viewerCanResolve: true,
    viewerCanUnresolve: false,
  };
}

export function threadsReply(endCursor: string | null) {
  return {
    data: {
      repository: {
        pullRequest: {
          reviewThreads: {
            nodes: [reviewThread()],
            pageInfo: { endCursor, hasNextPage: endCursor !== null },
            totalCount: 25,
          },
        },
      },
    },
  };
}

export function readThreads(cursor?: string) {
  const query = new URLSearchParams({ path: folder });

  if (cursor) {
    query.set("cursor", cursor);
  }

  return codeRequest(`pull-requests/7/threads?${query}`);
}

export function readConversation(cursor?: string) {
  const query = new URLSearchParams({ path: folder });

  if (cursor) {
    query.set("cursor", cursor);
  }

  return codeRequest(`pull-requests/7/conversation?${query}`);
}

export function commentEvent(id: string, createdAt: string) {
  return {
    cursor: `cursor-${id}`,
    node: { ...comment, __typename: "IssueComment", createdAt, id: `IC_${id}` },
  };
}

export function reviewEvent(
  id: string,
  at: string,
  state: string,
  body: string,
  startedAt = at
) {
  return {
    cursor: `cursor-${id}`,
    node: {
      __typename: "PullRequestReview",
      author: null,
      body,
      createdAt: startedAt,
      id: `PRR_${id}`,
      state,
      submittedAt: at,
      url: "https://github.com/review/1",
    },
  };
}

export function threadEdge(id: string, createdAt: string) {
  const root = { ...comment, createdAt, id: `C_${id}`, state: "SUBMITTED" };

  return {
    cursor: `cursor-${id}`,
    node: {
      comments: { nodes: [root], totalCount: 1 },
      diffSide: "RIGHT",
      id: `PRRT_${id}`,
      isOutdated: false,
      isResolved: false,
      line: 1,
      path: "a.ts",
      root: { nodes: [{ ...root, diffHunk: null }] },
      subjectType: "LINE",
      viewerCanReply: true,
      viewerCanResolve: true,
      viewerCanUnresolve: false,
    },
  };
}

export function conversationReply({
  events,
  moreEvents = false,
  threads,
}: {
  events: unknown[];
  moreEvents?: boolean;
  threads: unknown[];
}) {
  return {
    data: {
      repository: {
        pullRequest: {
          reviewThreads: {
            edges: threads,
            pageInfo: { hasNextPage: false },
          },
          timelineItems: {
            edges: events,
            pageInfo: { hasNextPage: moreEvents },
          },
        },
      },
    },
  };
}

export function act(
  action: Record<string, boolean | number | string>,
  member = false
) {
  return codeRequest("pull-requests/7/actions", {
    body: { path: folder, repository: REPOSITORY, ...action },
    member,
  });
}

export function fakeGhWrite(script = "") {
  fakeGh(
    `case "$2" in repos/${REPOSITORY}) printf '%s' '{"full_name":"${REPOSITORY}"}'; exit 0 ;; esac
case "$*" in *--input*) /bin/cat > '${inputFile()}';; esac\n${script}`
  );
}

export function fakeGhHttpError(status: number) {
  fakeGhWrite(
    `echo '{"message":"secret detail","status":"${status}"}'\nexit 1`
  );
}

export function fakeGhReply(reply: JsonValue) {
  fakeGh(`printf '%s' '${JSON.stringify(reply)}'`);
}

export const jq = Bun.which("jq");

export function fork() {
  appendFileSync(
    path.join(projectFolder(), ".git", "config"),
    '[remote "upstream"]\n\turl = git@github.com:upstream/app.git\n'
  );
}

export function compare(head = "topic", base = "main") {
  return codeRequest(
    `pull-request-compare?${new URLSearchParams({ base, head, path: projectFolder() })}`
  );
}

export function fakeCompare(
  compareScript: string,
  pulls: unknown[] = [],
  canonical = REPOSITORY,
  missing?: "base" | "head"
) {
  const moved =
    canonical.split("/")[0].toLowerCase() !== REPOSITORY.split("/")[0];

  fakeGh(`printf '%s\\n' "$2" >> '${argsFile()}.calls'
${
  moved
    ? `case "$2" in
  */compare/*...acme%3A*) printf '%s' '{"status":"404","message":"Not Found"}'; exit 1 ;;
  */pulls*head=acme%3A*) printf '%s' '[]' | "${jq}" -r "$4"; exit 0 ;;
esac`
    : ""
}
case "$2" in
  */compare/*) printf '%s' "$2" > '${argsFile()}.compare'; ${compareScript} ;;
  */pulls[?]*) printf '%s' "$2" > '${argsFile()}.pulls'; printf '%s' '${JSON.stringify(pulls)}' | "${jq}" -r "$4" ;;
  */branches/*)
    case "$2" in
      */branches/${missing === "base" ? "main" : missing === "head" ? "topic" : "unused"})
        printf '%s' '{"status":"404","message":"Branch not found"}'; exit 1 ;;
    esac
    printf '%s' '{"name":"exists"}' ;;
  *) printf '%s' '{"full_name":"${canonical}"}' ;;
esac`);
}
