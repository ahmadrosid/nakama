import type { z } from "@hono/zod-openapi";
import type {
  CodeIssue,
  CodeIssueDetail,
  CodeIssuePullRequestReference,
  CodeIssueStateReason,
  CodeIssueTimelineItem,
  CodeSuggestionsResponse,
} from "@nakama/core";
import type {
  detailSchema,
  emojisSchema,
  issueRowSchema,
  referenceSchema,
  referencesSchema,
  timelineEventSchema,
} from "./github-issue-schemas";
import {
  COMMENT_MAX_CHARS,
  ISSUE_STATE_REASONS,
} from "./github-pull-request-detail-queries";

/** Parts of flags and keycaps, which have no joiner between them. */
const UNJOINED = /[\p{Regional_Indicator}\u20E3\u{E0020}-\u{E007F}]/u;

export function toEmojis(images: z.infer<typeof emojisSchema>) {
  const entries = Object.entries(images).sort(([one], [two]) =>
    one < two ? -1 : 1
  );

  return entries.flatMap(([name, image]) => {
    const [, code] =
      /\/unicode\/([\da-f]+(?:-[\da-f]+)*)\.png/.exec(image) ?? [];

    if (!code) {
      return [];
    }

    const parts = code
      .split("-")
      .map((part) => String.fromCodePoint(Number.parseInt(part, 16)));

    // GitHub leaves the joiners and variation selectors out of its file names.
    const joiner = parts.some((part) => UNJOINED.test(part)) ? "" : "\u200D";

    return [
      {
        emoji: parts
          .map((part) =>
            UNJOINED.test(part) || /\p{Emoji_Presentation}/u.test(part)
              ? part
              : `${part}\uFE0F`
          )
          .join(joiner),
        name,
      },
    ];
  });
}

function stateReason(value: string | null | undefined): CodeIssueStateReason {
  return value ? (ISSUE_STATE_REASONS.get(value) ?? null) : null;
}

export function toIssue(row: z.infer<typeof issueRowSchema>): CodeIssue {
  return {
    assignees: row.assignees.nodes.map(({ login }) => login),
    author: row.author?.login ?? "ghost",
    comments: row.comments.totalCount,
    labelCount: row.labels.totalCount,
    labels: row.labels.nodes,
    linkedPullRequests: row.closedByPullRequestsReferences.totalCount,
    number: row.number,
    pullRequests: row.closedByPullRequestsReferences.nodes.map(toReference),
    state: row.state === "OPEN" ? "open" : "closed",
    stateReason: stateReason(row.stateReason),
    title: row.title,
    updatedAt: row.updatedAt,
    url: row.url,
  };
}

const PULL_STATES = new Map<string, CodeIssuePullRequestReference["state"]>([
  ["CLOSED", "closed"],
  ["MERGED", "merged"],
  ["OPEN", "open"],
]);

function toReference(pull: z.infer<typeof referenceSchema>) {
  return {
    number: pull.number,
    repository: pull.repository.nameWithOwner.toLowerCase(),
    state: PULL_STATES.get(pull.state) ?? "open",
    title: pull.title,
    url: pull.url,
  };
}

export function toDetail(
  repository: string,
  row: NonNullable<
    z.infer<typeof detailSchema>["data"]["repository"]["issueOrPullRequest"]
  >,
  viewerPermission: string
): CodeIssueDetail {
  const permission = (field: keyof typeof row) => row[field] === true;

  return {
    assignees: (row.assignees?.nodes ?? []).map(({ login }) => login),
    author: row.author?.login ?? "ghost",
    body: row.body ?? "",
    can: {
      close: row.state === "OPEN" && permission("viewerCanClose"),
      comment:
        !row.locked ||
        ["ADMIN", "MAINTAIN", "WRITE"].includes(viewerPermission),
      edit: permission("viewerCanUpdate"),
      reopen: row.state === "CLOSED" && permission("viewerCanReopen"),
      triage: permission("viewerCanAssign") || permission("viewerCanLabel"),
    },
    closedAt: row.closedAt ?? null,
    comments: row.comments?.totalCount ?? 0,
    createdAt: row.createdAt ?? "",
    duplicateOf: row.duplicateOf ? toReference(row.duplicateOf) : null,
    labels: row.labels?.nodes ?? [],
    locked: row.locked ?? false,
    milestone: row.milestone?.title ?? null,
    number: row.number ?? 0,
    pullRequestCount: row.closedByPullRequestsReferences?.totalCount ?? 0,
    pullRequests: (row.closedByPullRequestsReferences?.nodes ?? []).map(
      toReference
    ),
    repository,
    state: row.state === "OPEN" ? "open" : "closed",
    stateReason: stateReason(row.stateReason),
    subIssues: row.subIssuesSummary ?? { completed: 0, total: 0 },
    title: row.title ?? "",
    type: row.issueType?.name ?? null,
    updatedAt: row.updatedAt ?? "",
    url: row.url ?? "",
  };
}

export function toTimelineItem(
  event: z.infer<typeof timelineEventSchema>
): CodeIssueTimelineItem | null {
  if (event.__typename === "IssueComment") {
    return {
      comment: {
        author: event.author?.login ?? "ghost",
        body: event.body,
        createdAt: event.createdAt,
        cut: Array.from(event.body).length >= COMMENT_MAX_CHARS,
        id: event.id,
        url: event.url,
      },
      kind: "comment",
    };
  }

  const base = {
    actor: event.actor?.login ?? null,
    createdAt: event.createdAt,
  };

  switch (event.__typename) {
    case "ClosedEvent":
      return {
        ...base,
        id: event.id,
        kind: "closed",
        stateReason: stateReason(event.stateReason),
      };
    case "ReopenedEvent":
      return { ...base, id: event.id, kind: "reopened" };
    case "LabeledEvent":
    case "UnlabeledEvent":
      return {
        ...base,
        color: event.label.color,
        id: event.id,
        kind: event.__typename === "LabeledEvent" ? "labeled" : "unlabeled",
        name: event.label.name,
      };
    case "AssignedEvent":
    case "UnassignedEvent":
      return {
        ...base,
        id: event.id,
        kind: event.__typename === "AssignedEvent" ? "assigned" : "unassigned",
        name: event.assignee?.login ?? "someone",
      };
    case "RenamedTitleEvent":
      return {
        ...base,
        id: event.id,
        kind: "renamed",
        title: event.currentTitle,
      };
    case "CrossReferencedEvent": {
      const source = event.source;

      return {
        ...base,
        id: event.id,
        kind: "referenced",
        pullRequest: source && "number" in source ? toReference(source) : null,
      };
    }

    default:
      return event satisfies never;
  }
}

export function toReferences({
  data: {
    repository: { issueOrPullRequest: exact },
    search,
  },
}: z.infer<typeof referencesSchema>): CodeSuggestionsResponse["references"] {
  const found = search.nodes.filter(({ number }) => number !== exact?.number);

  return (exact ? [exact, ...found] : found).map(
    ({ __typename, number, state, title }) => ({
      kind: __typename === "Issue" ? "issue" : "pull-request",
      number,
      state: ({ CLOSED: "closed", MERGED: "merged", OPEN: "open" } as const)[
        state
      ],
      title,
    })
  );
}
