import type {
  CodeIssueStateReason,
  CodePullRequestAction,
  CodePullRequestCheck,
  CodePullRequestDetail,
} from "@nakama/core";

export const COMMENT_MAX_CHARS = 4000;

export const THREAD_COMMENT_MAX_CHARS = 1000;

export const PATCH_MAX_CHARS = 12_000;

export const FILES_PER_PAGE = 20;

export const BODY_MAX_CHARS = 65_536;

export const ACTION_MAX_BYTES = 512 * 1024;

export const UNREADABLE = "GitHub CLI sent a reply we cannot read.";

export const CONVERSATION_PAGE = 10;

export const CURSOR_MAX_CHARS = 1000;

const THREADS_PAGE = 20;

const THREAD_FIELDS =
  "id isResolved isOutdated viewerCanReply viewerCanResolve viewerCanUnresolve path line diffSide subjectType root: comments(first: 1) { nodes { id state diffHunk author { login } body createdAt url } } comments(last: 5) { totalCount nodes { id state author { login } body createdAt url } }";

export const DETAIL_QUERY = `
query($owner: String!, $name: String!, $number: Int!, $full: Boolean!) {
  repository(owner: $owner, name: $name) {
    viewerPermission mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed
    pullRequest(number: $number) {
      number title url state isDraft locked body createdAt lastEditedAt updatedAt mergedAt closedAt
      additions deletions changedFiles baseRefName headRefName headRefOid isCrossRepository
      headRepositoryOwner { login } author { login }
      mergeStateStatus @include(if: $full) viewerCanUpdateBranch @include(if: $full) reviewDecision @include(if: $full) viewerDidAuthor viewerCanUpdate viewerCanClose viewerCanReopen
      labels(first: 30) { nodes { name color } }
      assignees(first: 20) { nodes { login } }
      closingIssuesReferences(first: 10) @include(if: $full) { totalCount nodes { number title state stateReason url repository { nameWithOwner } } }
      reviewRequests(first: 30) @include(if: $full) { nodes { requestedReviewer { ... on User { login } ... on Bot { login } ... on Mannequin { login } ... on Team { name } } } }
      latestReviews(first: 30) @include(if: $full) { nodes { author { login } state } }
      pendingReviews: reviews(first: 1, states: [PENDING]) @include(if: $full) { totalCount }
      commits(last: 1) @include(if: $full) { nodes { commit { statusCheckRollup { contexts(first: 100) { totalCount checkRunCountsByState { state count } statusContextCountsByState { state count } nodes {
        __typename
        ... on CheckRun { id name status conclusion detailsUrl checkSuite { workflowRun { databaseId workflow { name } } } }
        ... on StatusContext { id context state targetUrl }
      } } } } } }
    }
  }
}`;

const SNIPPET_LINES = 3;

const SNIPPET_LINE_MAX_CHARS = 300;

const THREAD_FILTER = `def snippet:
  (split("\\n") | map(select(startswith("\\\\") | not))) as $lines
  | ($lines[0] // "" | capture("^@@ -(?<old>[0-9]+)[^+]*[+](?<cur>[0-9]+)")) as $start
  | $lines[1:-${SNIPPET_LINES}] as $skipped
  | (($start.old | tonumber) + ($skipped | map(select(startswith("+") | not)) | length)) as $old
  | (($start.cur | tonumber) + ($skipped | map(select(startswith("-") | not)) | length)) as $cur
  | ["@@ -\\($old) +\\($cur) @@"] + ($lines[1:][-${SNIPPET_LINES}:] | map(.[0:${SNIPPET_LINE_MAX_CHARS}])) | join("\\n");
def thread:
  .root.nodes[].diffHunk |= ([snippet] | .[0])
  | .root.nodes[].body |= .[0:${THREAD_COMMENT_MAX_CHARS}]
  | .comments.nodes[].body |= .[0:${THREAD_COMMENT_MAX_CHARS}];
`;

export const THREADS_QUERY = `
query($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: ${THREADS_PAGE}, after: $cursor) { totalCount pageInfo { hasNextPage endCursor } nodes { ${THREAD_FIELDS} } }
    }
  }
}`;

export const THREADS_FILTER = `${THREAD_FILTER}
if .data.repository.pullRequest then .data.repository.pullRequest.reviewThreads.nodes[] |= thread else . end`;

export const CONVERSATION_QUERY = `
query($owner: String!, $name: String!, $number: Int!, $events: String, $threads: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      timelineItems(first: ${CONVERSATION_PAGE}, after: $events, itemTypes: [ISSUE_COMMENT, PULL_REQUEST_REVIEW]) { pageInfo { hasNextPage } edges { cursor node {
        __typename
        ... on IssueComment { id author { login } body createdAt url }
        ... on PullRequestReview { id author { login } state body createdAt submittedAt url }
      } } }
      reviewThreads(first: ${CONVERSATION_PAGE}, after: $threads) { pageInfo { hasNextPage } edges { cursor node { ${THREAD_FIELDS} } } }
    }
  }
}`;

export const CONVERSATION_FILTER = `${THREAD_FILTER}
if .data.repository.pullRequest then .data.repository.pullRequest |= (
  .timelineItems.edges[].node.body |= .[0:${COMMENT_MAX_CHARS}]
  | .reviewThreads.edges[].node |= thread
) else . end`;

export const EMPTY_BLOB_SHA = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";

export const FILES_FILTER = `[.[] | {empty: (.sha == "${EMPTY_BLOB_SHA}"), filename, status, additions, deletions, previous_filename, patch: (if .patch then .patch[0:${PATCH_MAX_CHARS}] else null end)}]`;

export const TARGET_QUERY = `
query($owner: String!, $name: String!, $number: Int!, $thread: ID!, $hasThread: Boolean!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      id headRefOid
      reviews(first: 1, states: [PENDING]) { nodes { id fullDatabaseId } }
    }
  }
  node(id: $thread) @include(if: $hasThread) { ... on PullRequestReviewThread { pullRequest { id } } }
}`;

export const ADD_THREAD = `
mutation($review: ID!, $path: String!, $line: Int!, $side: DiffSide!, $body: String!) {
  addPullRequestReviewThread(input: { pullRequestReviewId: $review, path: $path, line: $line, side: $side, body: $body }) { thread { id } }
}`;

export const REPLY_TO_THREAD = `
mutation($thread: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $thread, body: $body }) { comment { id } }
}`;

export const RESOLVE_THREAD = `
mutation($thread: ID!) { resolveReviewThread(input: { threadId: $thread }) { thread { id } } }`;

export const UNRESOLVE_THREAD = `
mutation($thread: ID!) { unresolveReviewThread(input: { threadId: $thread }) { thread { id } } }`;

export const UPDATE_BRANCH = `
mutation($pull: ID!, $head: GitObjectID!, $method: PullRequestBranchUpdateMethod!) {
  updatePullRequestBranch(input: { pullRequestId: $pull, expectedHeadOid: $head, updateMethod: $method }) { pullRequest { id } }
}`;

export const OPTIONS_QUERY = `
query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    labels(first: 100, orderBy: { field: NAME, direction: ASC }) { totalCount nodes { name color } }
    assignableUsers(first: 100) { totalCount nodes { login } }
  }
}`;

export const CHECK_RUN_STATES = new Map<string, CodePullRequestCheck["state"]>([
  ["ACTION_REQUIRED", "failure"],
  ["CANCELLED", "cancelled"],
  ["FAILURE", "failure"],
  ["NEUTRAL", "skipped"],
  ["SKIPPED", "skipped"],
  ["STALE", "skipped"],
  ["STARTUP_FAILURE", "failure"],
  ["SUCCESS", "success"],
  ["TIMED_OUT", "failure"],
]);

export const CHECK_RUN_WAITING = new Map<string, CodePullRequestCheck["state"]>(
  [
    ["IN_PROGRESS", "running"],
    ["PENDING", "pending"],
    ["QUEUED", "pending"],
    ["REQUESTED", "pending"],
    ["WAITING", "pending"],
  ]
);

export const CONTEXT_STATES = {
  ERROR: "failure",
  EXPECTED: "pending",
  FAILURE: "failure",
  PENDING: "pending",
  SUCCESS: "success",
} as const;

export const MERGE_STATUSES = new Map<
  string,
  CodePullRequestDetail["mergeStatus"]
>([
  ["BEHIND", "behind"],
  ["BLOCKED", "blocked"],
  ["CLEAN", "clean"],
  ["DIRTY", "conflicts"],
  ["HAS_HOOKS", "clean"],
  ["UNSTABLE", "unstable"],
]);

export const REVIEW_STATES = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes-requested",
  COMMENTED: "commented",
  DISMISSED: "dismissed",
  PENDING: "pending",
} as const;

export const ISSUE_STATE_REASONS = new Map<string, CodeIssueStateReason>([
  ["COMPLETED", "completed"],
  ["DUPLICATE", "duplicate"],
  ["NOT_PLANNED", "not-planned"],
  ["REOPENED", "reopened"],
]);

export const TIMELINE_KINDS = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes-requested",
  COMMENTED: "reviewed",
  DISMISSED: "dismissed",
} as const;

export const REVIEW_EVENTS = {
  approve: "APPROVE",
  comment: "COMMENT",
  "request-changes": "REQUEST_CHANGES",
} as const;

export const UPDATE_METHODS = { merge: "MERGE", rebase: "REBASE" } as const;

export const ACTION_FAILURES: Record<CodePullRequestAction["action"], string> =
  {
    close: "GitHub did not close the pull request.",
    comment: "GitHub did not add the comment.",
    draft: "GitHub did not convert the pull request to a draft.",
    edit: "GitHub did not save the pull request.",
    "line-comment": "GitHub did not add the comment to this line.",
    merge:
      "GitHub did not merge the pull request. Check its reviews, checks and conflicts.",
    ready: "GitHub did not mark the pull request as ready.",
    reopen: "GitHub did not reopen the pull request.",
    reply: "GitHub did not add the reply.",
    rerun: "GitHub did not rerun the checks.",
    resolve: "GitHub did not save the state of the thread.",
    review: "GitHub did not add the review.",
    toggle: "GitHub did not save the change.",
    "update-branch":
      "GitHub did not update the branch. It can have conflicts with the base branch.",
  };

export const GRAPHQL_STATUSES = new Map([
  ["FORBIDDEN", 403],
  ["NOT_FOUND", 404],
  ["UNPROCESSABLE", 422],
]);
