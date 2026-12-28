import { z } from "@hono/zod-openapi";
import {
  BODY_MAX_CHARS,
  CURSOR_MAX_CHARS,
} from "./github-pull-request-detail-queries";

export const numberSchema = z
  .string()
  .regex(/^[1-9]\d{0,8}$/)
  .transform(Number);

/** Set to read a reply without the fields that GitHub is slow to give. */
export const lightSchema = z.enum(["0", "1"]).default("0");

export const pathSchema = z.string().min(1).max(4096);

const bodySchema = z.string().max(BODY_MAX_CHARS);

export const loginSchema = z
  .string()
  .max(100)
  .regex(/^[\w-]+(\[bot\])?$/);

const headShaSchema = z.string().regex(/^[0-9a-f]{40,64}$/);

const threadIdSchema = z.string().regex(/^[\w=-]{1,200}$/);

const actionTarget = { path: pathSchema, repository: z.string().max(200) };

const writtenBodySchema = bodySchema.refine((body) => body.trim() !== "");

export const actionSchema = z.union([
  z.object({
    ...actionTarget,
    action: z.enum(["close", "draft", "ready", "reopen"]),
  }),
  z.object({
    ...actionTarget,
    action: z.literal("comment"),
    body: writtenBodySchema,
  }),
  z
    .object({
      ...actionTarget,
      action: z.literal("edit"),
      body: bodySchema.optional(),
      title: z.string().trim().min(1).max(256).optional(),
    })
    .refine(({ body, title }) => body !== undefined || title !== undefined),
  z.object({
    ...actionTarget,
    action: z.literal("line-comment"),
    body: writtenBodySchema,
    file: z.string().min(1).max(4096),
    headSha: headShaSchema,
    line: z.number().int().positive(),
    side: z.enum(["left", "right"]),
  }),
  z.object({
    ...actionTarget,
    action: z.literal("merge"),
    commitMessage: bodySchema.optional(),
    commitTitle: z.string().trim().min(1).max(1000).optional(),
    headSha: headShaSchema,
    method: z.enum(["merge", "rebase", "squash"]),
  }),
  z.object({
    ...actionTarget,
    action: z.literal("reply"),
    body: writtenBodySchema,
    threadId: threadIdSchema,
  }),
  z.object({
    ...actionTarget,
    action: z.literal("rerun"),
    runId: z.number().int().positive(),
    scope: z.enum(["all", "failed"]),
  }),
  z.object({
    ...actionTarget,
    action: z.literal("resolve"),
    on: z.boolean(),
    threadId: threadIdSchema,
  }),
  z.object({
    ...actionTarget,
    action: z.literal("review"),
    body: bodySchema,
    event: z.enum(["approve", "comment"]),
    headSha: headShaSchema,
  }),
  z.object({
    ...actionTarget,
    action: z.literal("review"),
    body: writtenBodySchema,
    event: z.literal("request-changes"),
    headSha: headShaSchema,
  }),
  z.object({
    ...actionTarget,
    action: z.literal("toggle"),
    field: z.enum(["assignee", "reviewer"]),
    name: loginSchema,
    on: z.boolean(),
  }),
  z.object({
    ...actionTarget,
    action: z.literal("toggle"),
    field: z.literal("label"),
    name: z.string().min(1).max(200),
    on: z.boolean(),
  }),
  z.object({
    ...actionTarget,
    action: z.literal("update-branch"),
    headSha: headShaSchema,
    method: z.enum(["merge", "rebase"]),
  }),
]);

const authorSchema = z.object({ login: z.string() }).nullable();

export const commentSchema = z.object({
  author: authorSchema,
  body: z.string(),
  createdAt: z.string(),
  id: z.string(),
  url: z.string().startsWith("https://"),
});

const reviewStateSchema = z.enum([
  "APPROVED",
  "CHANGES_REQUESTED",
  "COMMENTED",
  "DISMISSED",
  "PENDING",
]);

const labelsSchema = z.array(z.object({ color: z.string(), name: z.string() }));

const countsSchema = z
  .array(z.object({ count: z.number(), state: z.string() }))
  .nullable();

export const checkSchema = z.discriminatedUnion("__typename", [
  z.object({
    __typename: z.literal("CheckRun"),
    checkSuite: z
      .object({
        workflowRun: z
          .object({
            databaseId: z.number().nullable(),
            workflow: z.object({ name: z.string() }),
          })
          .nullable(),
      })
      .nullable(),
    conclusion: z.string().nullable(),
    detailsUrl: z.string().nullable(),
    id: z.string(),
    name: z.string(),
    status: z.string(),
  }),
  z.object({
    __typename: z.literal("StatusContext"),
    context: z.string(),
    id: z.string(),
    state: z.enum(["ERROR", "EXPECTED", "FAILURE", "PENDING", "SUCCESS"]),
    targetUrl: z.string().nullable(),
  }),
]);

const threadCommentSchema = commentSchema.extend({
  state: z.enum(["PENDING", "SUBMITTED"]),
});

export const threadSchema = z.object({
  comments: z.object({
    nodes: z.array(threadCommentSchema),
    totalCount: z.number(),
  }),
  diffSide: z.enum(["LEFT", "RIGHT"]),
  id: z.string(),
  isOutdated: z.boolean(),
  isResolved: z.boolean(),
  line: z.number().nullable(),
  path: z.string(),
  root: z.object({
    nodes: z.array(
      threadCommentSchema.extend({ diffHunk: z.string().nullable() })
    ),
  }),
  subjectType: z.enum(["FILE", "LINE"]),
  viewerCanReply: z.boolean(),
  viewerCanResolve: z.boolean(),
  viewerCanUnresolve: z.boolean(),
});

export const pullRequestSchema = z.object({
  additions: z.number(),
  assignees: z.object({ nodes: z.array(z.object({ login: z.string() })) }),
  author: authorSchema,
  baseRefName: z.string(),
  body: z.string(),
  changedFiles: z.number(),
  closedAt: z.string().nullable(),
  closingIssuesReferences: z.object({
    nodes: z
      .array(
        z
          .object({
            number: z.number(),
            repository: z.object({ nameWithOwner: z.string() }),
            state: z.enum(["CLOSED", "OPEN"]),
            stateReason: z.string().nullable(),
            title: z.string(),
            url: z.string().startsWith("https://"),
          })
          .nullable()
      )
      .transform((nodes) => nodes.filter((node) => node !== null)),
    totalCount: z.number(),
  }),
  commits: z.object({
    nodes: z.array(
      z.object({
        commit: z.object({
          statusCheckRollup: z
            .object({
              contexts: z.object({
                checkRunCountsByState: countsSchema,
                nodes: z.array(checkSchema),
                statusContextCountsByState: countsSchema,
                totalCount: z.number(),
              }),
            })
            .nullable(),
        }),
      })
    ),
  }),
  createdAt: z.string(),
  deletions: z.number(),
  headRefName: z.string(),
  headRefOid: z.string(),
  headRepositoryOwner: z.object({ login: z.string() }).nullable(),
  isCrossRepository: z.boolean(),
  isDraft: z.boolean(),
  labels: z.object({ nodes: labelsSchema }).nullable(),
  lastEditedAt: z.string().nullable(),
  latestReviews: z
    .object({
      nodes: z.array(
        z.object({ author: authorSchema, state: reviewStateSchema })
      ),
    })
    .nullable(),
  locked: z.boolean(),
  mergedAt: z.string().nullable(),
  mergeStateStatus: z.string(),
  reviewDecision: z.string().nullable(),
  number: z.number(),
  pendingReviews: z.object({ totalCount: z.number() }).nullable(),
  reviewRequests: z
    .object({
      nodes: z.array(
        z.object({
          requestedReviewer: z
            .object({
              login: z.string().optional(),
              name: z.string().optional(),
            })
            .nullable(),
        })
      ),
    })
    .nullable(),
  state: z.enum(["CLOSED", "MERGED", "OPEN"]),
  title: z.string(),
  updatedAt: z.string(),
  url: z.string().startsWith("https://"),
  viewerCanClose: z.boolean(),
  viewerCanReopen: z.boolean(),
  viewerCanUpdate: z.boolean(),
  viewerCanUpdateBranch: z.boolean(),
  viewerDidAuthor: z.boolean(),
});

/** Without checks, reviews, linked issues and merge state. */
export const lightPullRequestSchema = pullRequestSchema
  .omit({
    closingIssuesReferences: true,
    commits: true,
    latestReviews: true,
    mergeStateStatus: true,
    pendingReviews: true,
    reviewDecision: true,
    reviewRequests: true,
    viewerCanUpdateBranch: true,
  })
  .transform((row): PullRequestRow => ({
    ...row,
    closingIssuesReferences: { nodes: [], totalCount: 0 },
    commits: { nodes: [] },
    latestReviews: null,
    mergeStateStatus: "UNKNOWN",
    pendingReviews: null,
    reviewDecision: null,
    reviewRequests: null,
    viewerCanUpdateBranch: false,
  }));

export const detailSchema = (row: z.ZodType<PullRequestRow>) =>
  z.object({
    data: z.object({
      repository: z.object({
        mergeCommitAllowed: z.boolean(),
        pullRequest: row,
        rebaseMergeAllowed: z.boolean(),
        squashMergeAllowed: z.boolean(),
        viewerPermission: z.string().nullable(),
      }),
    }),
  });

const pageInfoSchema = z.object({ hasNextPage: z.boolean() });

export const eventSchema = z.discriminatedUnion("__typename", [
  commentSchema.extend({ __typename: z.literal("IssueComment") }),
  commentSchema.extend({
    __typename: z.literal("PullRequestReview"),
    state: reviewStateSchema,
    submittedAt: z.string().nullable(),
  }),
]);

export const conversationSchema = z.object({
  data: z.object({
    repository: z.object({
      pullRequest: z.object({
        reviewThreads: z.object({
          edges: z.array(z.object({ cursor: z.string(), node: threadSchema })),
          pageInfo: pageInfoSchema,
        }),
        timelineItems: z.object({
          edges: z.array(z.object({ cursor: z.string(), node: eventSchema })),
          pageInfo: pageInfoSchema,
        }),
      }),
    }),
  }),
});

export const threadsSchema = z.object({
  data: z.object({
    repository: z.object({
      pullRequest: z.object({
        reviewThreads: z.object({
          nodes: z.array(threadSchema),
          pageInfo: z.object({
            endCursor: z.string().max(CURSOR_MAX_CHARS).nullable(),
            hasNextPage: z.boolean(),
          }),
          totalCount: z.number(),
        }),
      }),
    }),
  }),
});

export const cursorSchema = z.object({
  events: z.string().max(CURSOR_MAX_CHARS).nullable(),
  threads: z.string().max(CURSOR_MAX_CHARS).nullable(),
});

export const notFoundSchema = z.object({
  errors: z.array(z.unknown()).refine((errors) =>
    errors.some(
      (error) =>
        z
          .object({
            path: z.tuple([
              z.literal("repository"),
              z.enum(["issue", "issueOrPullRequest", "pullRequest"]),
            ]),
            type: z.literal("NOT_FOUND"),
          })
          .safeParse(error).success
    )
  ),
});

const LINKED_FIELDS = new Set<unknown>([
  "closedByPullRequestsReferences",
  "closingIssuesReferences",
  "duplicateOf",
  "source",
]);

export const linkedErrorsSchema = z.object({
  data: z.object({ repository: z.unknown() }),
  errors: z
    .array(
      z.object({
        path: z
          .array(z.unknown())
          .refine((path) => path.some((part) => LINKED_FIELDS.has(part))),
      })
    )
    .min(1),
});

export const restErrorSchema = z.object({ status: z.coerce.number() });

export const graphqlErrorSchema = z.object({
  errors: z.array(z.object({ type: z.string() })).min(1),
});

export const droppedThreadSchema = z.object({
  data: z.object({
    addPullRequestReviewThread: z.object({ thread: z.null() }),
  }),
});

export const targetSchema = z.object({
  data: z.object({
    node: z
      .object({ pullRequest: z.object({ id: z.string() }).optional() })
      .nullish(),
    repository: z.object({
      pullRequest: z.object({
        headRefOid: z.string(),
        id: z.string(),
        reviews: z
          .object({
            nodes: z.array(
              z.object({ fullDatabaseId: z.string(), id: z.string() })
            ),
          })
          .nullable(),
      }),
    }),
  }),
});

export const filesSchema = z.array(
  z.object({
    additions: z.number(),
    deletions: z.number(),
    empty: z.boolean().optional(),
    filename: z.string(),
    patch: z.string().nullable(),
    previous_filename: z.string().nullable(),
    status: z.string(),
  })
);

export const optionsSchema = z.object({
  data: z.object({
    repository: z.object({
      assignableUsers: z.object({
        nodes: z.array(z.object({ login: z.string() })),
        totalCount: z.number(),
      }),
      labels: z.object({ nodes: labelsSchema, totalCount: z.number() }),
    }),
  }),
});

export type DetailRepository = z.infer<
  ReturnType<typeof detailSchema>
>["data"]["repository"];

export type PullRequestRow = z.infer<typeof pullRequestSchema>;

export type ConversationRow = z.infer<
  typeof conversationSchema
>["data"]["repository"]["pullRequest"];
