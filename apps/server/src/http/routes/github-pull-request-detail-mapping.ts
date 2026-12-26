import type { z } from "@hono/zod-openapi";
import {
  type CodePullRequestCheck,
  type CodePullRequestConversationItem,
  type CodePullRequestConversationResponse,
  type CodePullRequestDetail,
  type CodePullRequestIssue,
  type CodePullRequestReviewer,
  type CodePullRequestThread,
  type CodePullRequestTimelineItem,
  NakamaApiError,
} from "@nakama/core";
import {
  CHECK_RUN_STATES,
  CHECK_RUN_WAITING,
  COMMENT_MAX_CHARS,
  CONTEXT_STATES,
  CONVERSATION_PAGE,
  ISSUE_STATE_REASONS,
  MERGE_STATUSES,
  REVIEW_STATES,
  THREAD_COMMENT_MAX_CHARS,
  TIMELINE_KINDS,
  UNREADABLE,
} from "./github-pull-request-detail-queries";
import {
  type ConversationRow,
  type checkSchema,
  type commentSchema,
  cursorSchema,
  type DetailRepository,
  type eventSchema,
  linkedErrorsSchema,
  notFoundSchema,
  numberSchema,
  type PullRequestRow,
  pathSchema,
  restErrorSchema,
  type threadSchema,
} from "./github-pull-request-detail-schemas";
import { noAccessSchema, readProjectRepository } from "./github-pull-requests";
import { parseGhJson, runGh } from "./github-repositories";

function httpsUrl(url: string | null) {
  return url?.startsWith("https://") ? url : null;
}

function toComment(
  { author, body, createdAt, id, url }: z.infer<typeof commentSchema>,
  maxChars: number
) {
  return {
    author: author?.login ?? "ghost",
    body,
    createdAt,
    cut: Array.from(body).length >= maxChars,
    id,
    isPending: false,
    url,
  };
}

function toEvent(
  event: z.infer<typeof eventSchema>
): CodePullRequestTimelineItem | null {
  if (event.__typename === "IssueComment") {
    return { ...toComment(event, COMMENT_MAX_CHARS), kind: "comment" };
  }

  if (
    event.state === "PENDING" ||
    (event.state === "COMMENTED" && !event.body.trim())
  ) {
    return null;
  }

  return {
    ...toComment(
      { ...event, createdAt: event.submittedAt ?? event.createdAt },
      COMMENT_MAX_CHARS
    ),
    kind: TIMELINE_KINDS[event.state],
  };
}

interface ConversationEntry {
  cursor: string;
  date: string;
  item: CodePullRequestConversationItem | null;
  list: keyof z.infer<typeof cursorSchema>;
}

export function toConversation(
  { reviewThreads, timelineItems }: ConversationRow,
  from: z.infer<typeof cursorSchema>
): Omit<CodePullRequestConversationResponse, "status"> {
  const events = timelineItems.edges.map(
    ({ cursor, node }): ConversationEntry => {
      const event = toEvent(node);

      return {
        cursor,
        date:
          node.__typename === "PullRequestReview"
            ? (node.submittedAt ?? node.createdAt)
            : node.createdAt,
        item: event ? { event, kind: "event" } : null,
        list: "events",
      };
    }
  );

  const threads = reviewThreads.edges.map(
    ({ cursor, node }): ConversationEntry => ({
      cursor,
      date: node.root.nodes[0]?.createdAt ?? "",
      item: { kind: "thread", thread: toThread(node) },
      list: "threads",
    })
  );

  const items: CodePullRequestConversationItem[] = [];
  const next = { ...from };
  let event = 0;
  let thread = 0;

  while (items.length < CONVERSATION_PAGE) {
    const head = events[event];
    const other = threads[thread];

    if (
      (!head && timelineItems.pageInfo.hasNextPage) ||
      (!other && reviewThreads.pageInfo.hasNextPage)
    ) {
      break;
    }

    const entry = head && (!other || head.date <= other.date) ? head : other;

    if (!entry) {
      break;
    }

    if (entry === head) {
      event += 1;
    } else {
      thread += 1;
    }

    next[entry.list] = entry.cursor;

    if (entry.item) {
      items.push(entry.item);
    }
  }

  const done =
    event === events.length &&
    thread === threads.length &&
    !timelineItems.pageInfo.hasNextPage &&
    !reviewThreads.pageInfo.hasNextPage;

  return {
    cursor: done
      ? null
      : Buffer.from(JSON.stringify(next)).toString("base64url"),
    items,
  };
}

export function parseCursor(value: string | undefined) {
  if (!value) {
    return { events: null, threads: null };
  }

  const data = cursorSchema.safeParse(
    (() => {
      try {
        return JSON.parse(Buffer.from(value, "base64url").toString());
      } catch {
        return null;
      }
    })()
  ).data;

  if (!data) {
    throw new NakamaApiError("The page is not valid.", 400);
  }

  return data;
}

function toCheck(check: z.infer<typeof checkSchema>): CodePullRequestCheck {
  if (check.__typename === "StatusContext") {
    return {
      group: null,
      id: check.id,
      name: check.context,
      runId: null,
      state: CONTEXT_STATES[check.state],
      url: httpsUrl(check.targetUrl),
    };
  }

  const run = check.checkSuite?.workflowRun;
  let state: CodePullRequestCheck["state"] = "pending";

  if (check.status === "COMPLETED") {
    state = CHECK_RUN_STATES.get(check.conclusion ?? "") ?? "skipped";
  } else if (check.status === "IN_PROGRESS") {
    state = "running";
  }

  return {
    group: run?.workflow.name ?? null,
    id: check.id,
    name: check.name,
    runId: run?.databaseId ?? null,
    state,
    url: httpsUrl(check.detailsUrl),
  };
}

type Contexts = NonNullable<
  PullRequestRow["commits"]["nodes"][number]["commit"]["statusCheckRollup"]
>["contexts"];

const CONTEXT_STATE_MAP = new Map<string, CodePullRequestCheck["state"]>(
  Object.entries(CONTEXT_STATES)
);

function hiddenCheckStates(
  contexts: Contexts | undefined,
  checks: CodePullRequestCheck[]
): Partial<Record<CodePullRequestCheck["state"], number>> {
  const counts = new Map<CodePullRequestCheck["state"], number>();

  const add = (state: CodePullRequestCheck["state"], count: number) =>
    counts.set(state, (counts.get(state) ?? 0) + count);

  for (const { count, state } of contexts?.checkRunCountsByState ?? []) {
    add(
      CHECK_RUN_WAITING.get(state) ?? CHECK_RUN_STATES.get(state) ?? "skipped",
      count
    );
  }

  for (const { count, state } of contexts?.statusContextCountsByState ?? []) {
    add(CONTEXT_STATE_MAP.get(state) ?? "pending", count);
  }

  for (const { state } of checks) {
    add(state, -1);
  }

  return Object.fromEntries([...counts].filter(([, count]) => count > 0));
}

function toReviewers(row: PullRequestRow): CodePullRequestReviewer[] {
  const requested = (row.reviewRequests?.nodes ?? []).flatMap(
    ({ requestedReviewer: reviewer }): CodePullRequestReviewer[] => {
      const name = reviewer?.login ?? reviewer?.name;

      return name
        ? [{ kind: reviewer?.login ? "user" : "team", name, state: "pending" }]
        : [];
    }
  );

  const reviewed = (row.latestReviews?.nodes ?? []).flatMap(
    ({ author, state }): CodePullRequestReviewer[] =>
      !author ||
      author.login === row.author?.login ||
      requested.some(
        ({ kind, name }) => kind === "user" && name === author.login
      )
        ? []
        : [{ kind: "user", name: author.login, state: REVIEW_STATES[state] }]
  );

  return [...requested, ...reviewed];
}

export function toThread({
  comments: { nodes: latest, totalCount },
  root,
  ...thread
}: z.infer<typeof threadSchema>): CodePullRequestThread {
  const comments = [
    ...root.nodes.filter(({ id }) => !latest.some((row) => row.id === id)),
    ...latest,
  ];

  return {
    canReply: thread.viewerCanReply,
    canResolve: thread.isResolved
      ? thread.viewerCanUnresolve
      : thread.viewerCanResolve,
    comments: comments.map((comment) => ({
      ...toComment(comment, THREAD_COMMENT_MAX_CHARS),
      isPending: comment.state === "PENDING",
    })),
    hiddenComments: totalCount - comments.length,
    id: thread.id,
    isOutdated: thread.isOutdated,
    isResolved: thread.isResolved,
    line: thread.subjectType === "FILE" ? null : thread.line,
    path: thread.path,
    side: thread.diffSide === "LEFT" ? "left" : "right",
    snippet: root.nodes[0]?.diffHunk ?? null,
  };
}

function toClosedIssue({
  number,
  repository,
  state,
  stateReason,
  title,
  url,
}: DetailRepository["pullRequest"]["closingIssuesReferences"]["nodes"][number]): CodePullRequestIssue {
  return {
    number,
    repository: repository.nameWithOwner.toLowerCase(),
    state: state === "CLOSED" ? "closed" : "open",
    stateReason: stateReason
      ? (ISSUE_STATE_REASONS.get(stateReason) ?? null)
      : null,
    title,
    url,
  };
}

const NO_ACTIONS: CodePullRequestDetail["can"] = {
  close: false,
  comment: false,
  draft: false,
  edit: false,
  merge: false,
  reopen: false,
  rerun: false,
  review: false,
  triage: false,
  updateBranch: false,
};

/** A light reply does not hold the current state, so it allows no action. */
export function toDetail(
  repository: string,
  data: DetailRepository,
  light: boolean
): CodePullRequestDetail {
  const row = data.pullRequest;
  const contexts = row.commits.nodes[0]?.commit.statusCheckRollup?.contexts;
  const checks = contexts?.nodes.map(toCheck) ?? [];
  const permission = data.viewerPermission ?? "";
  const write = ["ADMIN", "MAINTAIN", "WRITE"].includes(permission);

  return {
    additions: row.additions,
    assignees: row.assignees.nodes.map(({ login }) => login),
    author: row.author?.login ?? "ghost",
    base: row.baseRefName,
    body: row.body,
    can: light
      ? NO_ACTIONS
      : {
          close: row.state === "OPEN" && row.viewerCanClose,
          comment: !row.locked || write,
          draft: row.state === "OPEN" && (write || row.viewerDidAuthor),
          edit: row.viewerCanUpdate,
          merge: row.state === "OPEN" && write,
          reopen: row.state === "CLOSED" && row.viewerCanReopen,
          rerun: write,
          review: row.state === "OPEN" && !row.viewerDidAuthor,
          triage: write || permission === "TRIAGE",
          updateBranch: row.state === "OPEN" && row.viewerCanUpdateBranch,
        },
    changedFiles: row.changedFiles,
    checks,
    closedAt: row.closedAt,
    closingIssues: row.closingIssuesReferences.nodes.map(toClosedIssue),
    closingIssueCount: row.closingIssuesReferences.totalCount,
    createdAt: row.createdAt,
    deletions: row.deletions,
    hasPendingReview: (row.pendingReviews?.totalCount ?? 0) > 0,
    head:
      row.isCrossRepository && row.headRepositoryOwner
        ? `${row.headRepositoryOwner.login}:${row.headRefName}`
        : row.headRefName,
    headSha: row.headRefOid,
    hiddenChecks: contexts ? contexts.totalCount - contexts.nodes.length : 0,
    hiddenCheckStates: hiddenCheckStates(contexts, checks),
    isDraft: row.isDraft,
    labels: row.labels?.nodes ?? [],
    lastEditedAt: row.lastEditedAt,
    mergedAt: row.mergedAt,
    mergeMethods: [
      ...(data.mergeCommitAllowed ? (["merge"] as const) : []),
      ...(data.squashMergeAllowed ? (["squash"] as const) : []),
      ...(data.rebaseMergeAllowed ? (["rebase"] as const) : []),
    ],
    mergeStatus: MERGE_STATUSES.get(row.mergeStateStatus) ?? "unknown",
    number: row.number,
    repository,
    reviewers: toReviewers(row),
    reviewRequired: row.reviewDecision === "REVIEW_REQUIRED",
    state: ({ CLOSED: "closed", MERGED: "merged", OPEN: "open" } as const)[
      row.state
    ],
    title: row.title,
    updatedAt: row.updatedAt,
    url: row.url,
  };
}

export function parseNumber(value: string, what = "pull request") {
  const { data } = numberSchema.safeParse(value);

  if (!data) {
    throw new NakamaApiError(`The ${what} number is not valid.`, 400);
  }

  return data;
}

export function parsePath(value: string | undefined) {
  const { data } = pathSchema.safeParse(value);

  if (!data) {
    throw new NakamaApiError("A project path is required.", 400);
  }

  return data;
}

type ReadResult<T> =
  | { data: T; repository: string; status: "ready" }
  | { repository: string; status: "not-found"; stdout: string }
  | { status: "missing" | "no-access" | "no-remote" | "signed-out" };

/**
 * `gh` fails when GitHub hides one linked issue or pull request, for example
 * behind the SAML sign-in of another organization. The rest of the reply is good.
 */
export async function runGhRead(
  args: string[],
  failure: string,
  signal: AbortSignal
): ReturnType<typeof runGh> {
  const result = await runGh(args, failure, signal);

  return result.kind === "failed" &&
    parseGhJson(result.stdout, linkedErrorsSchema)
    ? { kind: "ok", stdout: result.stdout }
    : result;
}

export async function readFromGh<T>(
  folder: string,
  args: (repository: string) => string[],
  schema: z.ZodType<T>,
  failure: string,
  signal: AbortSignal
): Promise<ReadResult<T>> {
  const repository = await readProjectRepository(folder);

  if (!repository) {
    return { status: "no-remote" };
  }

  const result = await runGhRead(args(repository), failure, signal);

  if (result.kind === "failed") {
    if (parseGhJson(result.stdout, noAccessSchema)) {
      return { status: "no-access" };
    }

    if (
      parseGhJson(result.stdout, notFoundSchema) ||
      parseGhJson(result.stdout, restErrorSchema)?.status === 404
    ) {
      return { repository, status: "not-found", stdout: result.stdout };
    }

    throw result.error;
  }

  if (result.kind !== "ok") {
    return { status: result.kind };
  }

  const data = parseGhJson(result.stdout, schema);

  if (!data) {
    throw new NakamaApiError(UNREADABLE, 502);
  }

  return { data, repository, status: "ready" };
}
