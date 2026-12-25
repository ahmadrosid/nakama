import { z } from "@hono/zod-openapi";
import { NO_ASSIGNEE } from "@nakama/core";
import {
  BODY_MAX_CHARS,
  CURSOR_MAX_CHARS,
} from "./github-pull-request-detail-queries";
import {
  lightSchema,
  loginSchema,
  pathSchema,
} from "./github-pull-request-detail-schemas";

export const ISSUE_STATES = {
  closed: { filter: "is:closed", value: "CLOSED" },
  open: { filter: "is:open", value: "OPEN" },
} as const;

export const ISSUE_SORTS = {
  comments: { direction: "DESC", field: "COMMENTS", filter: "comments-desc" },
  newest: { direction: "DESC", field: "CREATED_AT", filter: "created-desc" },
  oldest: { direction: "ASC", field: "CREATED_AT", filter: "created-asc" },
  updated: { direction: "DESC", field: "UPDATED_AT", filter: "updated-desc" },
} as const;

export const ISSUE_SHOWS = {
  assigned: "assignee:@me",
  created: "author:@me",
  everyone: "",
} as const;

export const failedDetailSchema = z.object({
  data: z.object({
    repository: z.object({
      hasIssuesEnabled: z.boolean(),
      issueOrPullRequest: z.object({ __typename: z.string() }).nullish(),
    }),
  }),
});

export const failedTimelineSchema = z.object({
  data: z.object({
    repository: z.object({ hasIssuesEnabled: z.boolean() }),
  }),
});

export const suggestionsQuerySchema = z.object({
  kind: z.enum(["issues", "people", "references"]),
  path: pathSchema,
  search: z.string().max(100).default(""),
});

export const peopleSchema = z.object({
  data: z.object({
    repository: z.object({
      mentionableUsers: z.object({
        nodes: z.array(
          z.object({ login: z.string(), name: z.string().nullable() })
        ),
      }),
    }),
  }),
});

const suggestedReferenceSchema = z.object({
  __typename: z.enum(["Issue", "PullRequest"]),
  number: z.number(),
  state: z.enum(["CLOSED", "MERGED", "OPEN"]),
  title: z.string(),
});

export const referencesSchema = z.object({
  data: z.object({
    repository: z.object({
      issueOrPullRequest: suggestedReferenceSchema.nullish(),
    }),
    search: z.object({ nodes: z.array(suggestedReferenceSchema) }),
  }),
});

export const savedRepliesSchema = z.object({
  data: z.object({
    viewer: z.object({
      savedReplies: z.object({
        nodes: z.array(
          z.object({ body: z.string(), id: z.string(), title: z.string() })
        ),
      }),
    }),
  }),
});

export const emojisSchema = z.record(z.string(), z.string());

export const missingScopeSchema = z.object({
  errors: z
    .array(z.object({ type: z.string().optional() }))
    .refine((errors) =>
      errors.some(({ type }) => type === "INSUFFICIENT_SCOPES")
    ),
});

export const listQuerySchema = z
  .object({
    after: z
      .string()
      .max(CURSOR_MAX_CHARS)
      .regex(/^[A-Za-z0-9+/=_-]*$/)
      .default(""),
    assignee: z.union([z.enum(["", NO_ASSIGNEE]), loginSchema]).default(""),
    before: z
      .string()
      .max(CURSOR_MAX_CHARS)
      .regex(/^[A-Za-z0-9+/=_-]*$/)
      .default(""),
    label: z.string().max(100).default(""),
    light: lightSchema,
    last: z.coerce.number().int().min(1).max(50).optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.enum(["10", "25", "50"]).default("25"),
    path: pathSchema,
    search: z.string().max(200).default(""),
    show: z.enum(["assigned", "created", "everyone"]).default("everyone"),
    sort: z
      .enum(["comments", "newest", "oldest", "updated"])
      .default("updated"),
    state: z.enum(["closed", "open"]).default("open"),
  })
  .refine(
    (query) =>
      [
        query.after !== "",
        query.before !== "",
        query.last !== undefined,
      ].filter(Boolean).length === (query.page === 1 ? 0 : 1)
  )
  .refine((query) => (query.last ?? 0) <= Number(query.pageSize));

const countSchema = z.object({ totalCount: z.number() });

const issueCountSchema = z.object({ issueCount: z.number() });

const pageInfoSchema = z.object({
  endCursor: z.string().nullable(),
  startCursor: z.string().nullable(),
});

const labelsSchema = z.object({
  nodes: z.array(z.object({ color: z.string(), name: z.string() })),
  totalCount: z.number(),
});

export const referenceSchema = z.object({
  number: z.number(),
  repository: z.object({ nameWithOwner: z.string() }),
  state: z.string(),
  title: z.string(),
  url: z.string().startsWith("https://"),
});

const referencesListSchema = z
  .array(referenceSchema.nullable())
  .transform((nodes) => nodes.filter((node) => node !== null));

export const issueRowSchema = z.object({
  assignees: z.object({ nodes: z.array(z.object({ login: z.string() })) }),
  author: z.object({ login: z.string() }).nullable(),
  closedByPullRequestsReferences: countSchema.extend({
    nodes: referencesListSchema,
  }),
  comments: countSchema,
  labels: labelsSchema,
  number: z.number(),
  state: z.enum(["CLOSED", "OPEN"]),
  stateReason: z.string().nullable(),
  title: z.string(),
  updatedAt: z.string(),
  url: z.string().startsWith("https://"),
});

type IssueRow = z.infer<typeof issueRowSchema>;

/** A row with the slow fields empty. The page shows them as loading. */
export const lightIssueRowSchema = issueRowSchema
  .omit({ closedByPullRequestsReferences: true, comments: true, labels: true })
  .transform((row): IssueRow => ({
    ...row,
    closedByPullRequestsReferences: { nodes: [], totalCount: 0 },
    comments: { totalCount: 0 },
    labels: { nodes: [], totalCount: 0 },
  }));

const issuePageSchema = (row: z.ZodType<IssueRow>) =>
  z.object({
    nodes: z.array(row),
    pageInfo: pageInfoSchema,
  });

export const listSchema = (row: z.ZodType<IssueRow>) =>
  z.object({
    data: z.object({
      closedSearch: issueCountSchema.optional(),
      found: issuePageSchema(row).extend({ issueCount: z.number() }).optional(),
      openSearch: issueCountSchema.optional(),
      repository: z.object({
        closedCount: countSchema.optional(),
        hasIssuesEnabled: z.boolean(),
        list: issuePageSchema(row).extend(countSchema.shape).optional(),
        openCount: countSchema.optional(),
        viewerPermission: z.string().nullish(),
      }),
    }),
  });

export const detailSchema = z.object({
  data: z.object({
    repository: z.object({
      hasIssuesEnabled: z.boolean(),
      issueOrPullRequest: z
        .object({
          __typename: z.string(),
          assignees: z
            .object({ nodes: z.array(z.object({ login: z.string() })) })
            .optional(),
          author: z.object({ login: z.string() }).nullish(),
          body: z.string().optional(),
          closedAt: z.string().nullish(),
          closedByPullRequestsReferences: z
            .object({
              nodes: referencesListSchema,
              totalCount: z.number(),
            })
            .optional(),
          comments: countSchema.optional(),
          createdAt: z.string().optional(),
          duplicateOf: referenceSchema.nullish(),
          issueType: z.object({ name: z.string() }).nullish(),
          labels: labelsSchema.optional(),
          locked: z.boolean().optional(),
          milestone: z.object({ title: z.string() }).nullish(),
          number: z.number().optional(),
          state: z.enum(["CLOSED", "OPEN"]).optional(),
          stateReason: z.string().nullish(),
          subIssuesSummary: z
            .object({ completed: z.number(), total: z.number() })
            .optional(),
          title: z.string().optional(),
          updatedAt: z.string().optional(),
          url: z.string().optional(),
          viewerCanAssign: z.boolean().optional(),
          viewerCanClose: z.boolean().optional(),
          viewerCanLabel: z.boolean().optional(),
          viewerCanReopen: z.boolean().optional(),
          viewerCanUpdate: z.boolean().optional(),
        })
        .nullable(),
      viewerPermission: z.string().nullish(),
    }),
  }),
});

const actorSchema = z.object({ login: z.string() }).nullish();

export const timelineEventSchema = z.discriminatedUnion("__typename", [
  z.object({
    __typename: z.literal("IssueComment"),
    author: actorSchema,
    body: z.string(),
    createdAt: z.string(),
    id: z.string(),
    url: z.string().startsWith("https://"),
  }),
  z.object({
    __typename: z.literal("ClosedEvent"),
    actor: actorSchema,
    createdAt: z.string(),
    id: z.string(),
    stateReason: z.string().nullish(),
  }),
  z.object({
    __typename: z.literal("ReopenedEvent"),
    actor: actorSchema,
    createdAt: z.string(),
    id: z.string(),
  }),
  z.object({
    __typename: z.enum(["LabeledEvent", "UnlabeledEvent"]),
    actor: actorSchema,
    createdAt: z.string(),
    id: z.string(),
    label: z.object({ color: z.string(), name: z.string() }),
  }),
  z.object({
    __typename: z.enum(["AssignedEvent", "UnassignedEvent"]),
    actor: actorSchema,
    assignee: z.object({ login: z.string().optional() }).nullish(),
    createdAt: z.string(),
    id: z.string(),
  }),
  z.object({
    __typename: z.literal("CrossReferencedEvent"),
    actor: actorSchema,
    createdAt: z.string(),
    id: z.string(),
    source: z
      .union([
        referenceSchema.extend({ __typename: z.literal("PullRequest") }),
        z.object({ __typename: z.string() }),
      ])
      .nullish(),
  }),
  z.object({
    __typename: z.literal("RenamedTitleEvent"),
    actor: actorSchema,
    createdAt: z.string(),
    currentTitle: z.string(),
    id: z.string(),
  }),
]);

export const timelineSchema = z.object({
  data: z.object({
    repository: z.object({
      issue: z.object({
        timelineItems: z.object({
          // GitHub sends null for an event whose source it hides.
          nodes: z
            .array(timelineEventSchema.nullable())
            .transform((nodes) => nodes.filter((node) => node !== null)),
          pageInfo: z.object({
            endCursor: z.string().nullable(),
            hasNextPage: z.boolean(),
          }),
        }),
      }),
    }),
  }),
});

const bodySchema = z.string().max(BODY_MAX_CHARS);

const writtenBodySchema = bodySchema.refine((body) => body.trim() !== "");

const actionTarget = { path: pathSchema, repository: z.string().max(200) };

export const issueActionSchema = z.union([
  z.object({
    ...actionTarget,
    action: z.literal("close"),
    reason: z.enum(["completed", "not-planned"]),
  }),
  z.object({
    ...actionTarget,
    action: z.literal("close"),
    duplicateOf: z.number().int().min(1).max(999_999_999),
    reason: z.literal("duplicate"),
  }),
  z.object({ ...actionTarget, action: z.literal("reopen") }),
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
    action: z.literal("toggle"),
    field: z.literal("assignee"),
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
]);

export const createIssueSchema = z.object({
  assignees: z.array(loginSchema).max(10),
  body: bodySchema,
  labels: z.array(z.string().min(1).max(200)).max(20),
  path: pathSchema,
  repository: z.string().max(200),
  title: z.string().trim().min(1).max(256),
});

export const createdIssueSchema = z.object({
  html_url: z.string().startsWith("https://"),
  number: z.number(),
});

export const duplicateIdsSchema = z.object({
  data: z.object({
    repository: z.object({
      issue: z.object({ id: z.string() }),
      original: z.object({ id: z.string() }),
    }),
  }),
});
