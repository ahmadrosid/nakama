import { z } from "@hono/zod-openapi";
import {
  type CodePullRequest,
  type CodePullRequestsResponse,
  NakamaApiError,
} from "@nakama/core";
import { requireActiveOrgIdFromContext } from "../org-guards";
import { json } from "../shared";
import type { HonoApp } from "../types";
import { readStoredProjects } from "./code-projects";
import { lightSchema } from "./github-pull-request-detail-schemas";
import {
  findGh,
  parseGhJson,
  readRemoteRepository,
  runGh,
} from "./github-repositories";

const PULL_REQUESTS_QUERY = `
query($owner: String!, $name: String!, $states: [PullRequestState!], $order: IssueOrder!, $search: String!, $open: String!, $merged: String!, $closed: String!, $find: Boolean!, $full: Boolean!, $first: Int, $last: Int, $after: String, $before: String) {
  repository(owner: $owner, name: $name) {
    list: pullRequests(states: $states, first: $first, last: $last, after: $after, before: $before, orderBy: $order) @skip(if: $find) {
      totalCount
      pageInfo { startCursor endCursor }
      nodes { ...row }
    }
    openCount: pullRequests(states: OPEN) @skip(if: $find) { totalCount }
    mergedCount: pullRequests(states: MERGED) @skip(if: $find) { totalCount }
    closedCount: pullRequests(states: CLOSED) @skip(if: $find) { totalCount }
  }
  found: search(query: $search, type: ISSUE, first: $first, last: $last, after: $after, before: $before) @include(if: $find) {
    issueCount
    pageInfo { startCursor endCursor }
    nodes { ...row }
  }
  openSearch: search(query: $open, type: ISSUE, first: 0) @include(if: $find) { issueCount }
  mergedSearch: search(query: $merged, type: ISSUE, first: 0) @include(if: $find) { issueCount }
  closedSearch: search(query: $closed, type: ISSUE, first: 0) @include(if: $find) { issueCount }
}
fragment row on PullRequest {
  id state number title url isDraft headRefName updatedAt author { login }
  additions @include(if: $full) deletions @include(if: $full) reviewDecision @include(if: $full)
  latestOpinionatedReviews(first: 20, writersOnly: true) @include(if: $full) { nodes { state } }
  commits(last: 1) @include(if: $full) { nodes { commit { statusCheckRollup { state contexts(first: 1) { checkRunCountsByState { state count } } } } } }
}`;

const PULL_REQUEST_STATES = {
  closed: { filter: "is:closed is:unmerged", value: "CLOSED" },
  merged: { filter: "is:merged", value: "MERGED" },
  open: { filter: "is:open", value: "OPEN" },
} as const;

const PULL_REQUEST_REVIEWS = {
  any: "",
  approved: "review:approved",
  "changes-requested": "review:changes_requested",
  awaiting: "review:none",
} as const;

const PULL_REQUEST_SHOWS = {
  everyone: "",
  mine: "author:@me",
  reviewing: "review-requested:@me",
} as const;

const PULL_REQUEST_SORTS = {
  newest: { direction: "DESC", field: "CREATED_AT", filter: "created-desc" },
  oldest: { direction: "ASC", field: "CREATED_AT", filter: "created-asc" },
  updated: { direction: "DESC", field: "UPDATED_AT", filter: "updated-desc" },
} as const;

const pullRequestsQuerySchema = z
  .object({
    after: z
      .string()
      .max(500)
      .regex(/^[A-Za-z0-9+/=_-]*$/)
      .default(""),
    before: z
      .string()
      .max(500)
      .regex(/^[A-Za-z0-9+/=_-]*$/)
      .default(""),
    light: lightSchema,
    last: z.coerce.number().int().min(1).max(50).optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.enum(["10", "25", "50"]).default("25"),
    path: z.string().min(1).max(4096),
    review: z
      .enum(["any", "approved", "awaiting", "changes-requested"])
      .default("any"),
    search: z.string().max(200).default(""),
    show: z.enum(["everyone", "mine", "reviewing"]).default("everyone"),
    sort: z.enum(["newest", "oldest", "updated"]).default("updated"),
    state: z.enum(["closed", "merged", "open"]).default("open"),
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

const pullRequestSchema = z.object({
  additions: z.number(),
  author: z.object({ login: z.string() }).nullable(),
  commits: z.object({
    nodes: z.array(
      z.object({
        commit: z.object({
          statusCheckRollup: z
            .object({
              contexts: z.object({
                checkRunCountsByState: z
                  .array(z.object({ count: z.number(), state: z.string() }))
                  .nullable(),
              }),
              state: z.enum([
                "ERROR",
                "EXPECTED",
                "FAILURE",
                "PENDING",
                "SUCCESS",
              ]),
            })
            .nullable(),
        }),
      })
    ),
  }),
  deletions: z.number(),
  headRefName: z.string(),
  id: z.string(),
  isDraft: z.boolean(),
  latestOpinionatedReviews: z
    .object({ nodes: z.array(z.object({ state: z.string() })) })
    .nullable(),
  number: z.number(),
  reviewDecision: z
    .enum(["APPROVED", "CHANGES_REQUESTED", "REVIEW_REQUIRED"])
    .nullable(),
  state: z.enum(["CLOSED", "MERGED", "OPEN"]),
  title: z.string(),
  updatedAt: z.string(),
  url: z.string().startsWith("https://"),
});

type PullRequestRow = z.infer<typeof pullRequestSchema>;

/** A row with the slow fields empty. The page shows them as loading. */
const lightPullRequestSchema = pullRequestSchema
  .omit({
    additions: true,
    commits: true,
    deletions: true,
    latestOpinionatedReviews: true,
    reviewDecision: true,
  })
  .transform((row): PullRequestRow => ({
    ...row,
    additions: 0,
    commits: { nodes: [] },
    deletions: 0,
    latestOpinionatedReviews: null,
    reviewDecision: null,
  }));

const pageSchema = (row: z.ZodType<PullRequestRow>) =>
  z.object({
    nodes: z.array(row),
    pageInfo: z.object({
      endCursor: z.string().nullable(),
      startCursor: z.string().nullable(),
    }),
  });

const pullRequestsSchema = (row: z.ZodType<PullRequestRow>) =>
  z.object({
    data: z.object({
      closedSearch: issueCountSchema.optional(),
      found: pageSchema(row).extend({ issueCount: z.number() }).optional(),
      mergedSearch: issueCountSchema.optional(),
      openSearch: issueCountSchema.optional(),
      repository: z.object({
        closedCount: countSchema.optional(),
        list: pageSchema(row).extend(countSchema.shape).optional(),
        mergedCount: countSchema.optional(),
        openCount: countSchema.optional(),
      }),
    }),
  });

export const noAccessSchema = z.object({
  errors: z
    .array(z.object({ path: z.array(z.unknown()), type: z.string() }))
    .refine((errors) =>
      errors.some(
        ({ path: errorPath, type }) =>
          errorPath.length === 1 &&
          errorPath[0] === "repository" &&
          (type === "NOT_FOUND" || type === "FORBIDDEN")
      )
    ),
});

function toPullRequest(row: PullRequestRow): CodePullRequest {
  const rollup = row.commits.nodes[0]?.commit.statusCheckRollup;
  let checks: CodePullRequest["checks"] = null;

  if (rollup?.state === "SUCCESS") {
    checks = "passing";
  } else if (rollup?.state === "FAILURE" || rollup?.state === "ERROR") {
    checks = "failing";
  } else if (rollup) {
    checks = rollup.contexts.checkRunCountsByState?.some(
      ({ count, state }) => state === "IN_PROGRESS" && count > 0
    )
      ? "running"
      : "pending";
  }

  const decisions = row.reviewDecision
    ? [row.reviewDecision]
    : (row.latestOpinionatedReviews?.nodes.map(({ state }) => state) ?? []);

  let review: CodePullRequest["review"] = "awaiting";

  if (decisions.includes("CHANGES_REQUESTED")) {
    review = "changes-requested";
  } else if (decisions.includes("APPROVED")) {
    review = "approved";
  }

  return {
    additions: row.additions,
    author: row.author?.login ?? "ghost",
    branch: row.headRefName,
    checks,
    deletions: row.deletions,
    isDraft: row.isDraft,
    number: row.number,
    review,
    title: row.title,
    updatedAt: row.updatedAt,
    url: row.url,
  };
}

export function searchText(value: string) {
  return value.replace(/["\\\p{Cc}]/gu, " ").trim();
}

export function requireCodeRoutes() {
  if (process.env.NAKAMA_DESKTOP !== "1") {
    throw new NakamaApiError("Not found", 404);
  }
}

export async function readProjectRepository(folder: string) {
  const projects = await readStoredProjects();

  if (!projects.some((project) => project.path === folder)) {
    throw new NakamaApiError("That project is not in the list.", 404);
  }

  return readRemoteRepository(folder, ["upstream", "origin"]);
}

export function registerGithubPullRequestRoutes(app: HonoApp): void {
  app.get("/v1/code/github/pull-requests", async (c) => {
    requireActiveOrgIdFromContext(c);
    requireCodeRoutes();

    const query = pullRequestsQuerySchema.safeParse(c.req.query()).data;

    if (!query) {
      throw new NakamaApiError("The pull request filter is not valid.", 400);
    }

    const pageSize = Number(query.pageSize);

    const withoutRows = (
      status: Exclude<CodePullRequestsResponse["status"], "ready">,
      ghPath?: string | null
    ) =>
      json<CodePullRequestsResponse>({
        counts: { closed: 0, merged: 0, open: 0 },
        endCursor: null,
        ghPath: ghPath ?? undefined,
        page: query.page,
        pageSize,
        pullRequests: [],
        startCursor: null,
        status,
        total: 0,
      });

    const repository = await readProjectRepository(query.path);

    if (!repository) {
      return withoutRows("no-remote");
    }

    const [owner, name] = repository.split("/");
    const state = PULL_REQUEST_STATES[query.state];
    const sort = PULL_REQUEST_SORTS[query.sort];
    const text = searchText(query.search);

    const filters = [
      PULL_REQUEST_REVIEWS[query.review],
      PULL_REQUEST_SHOWS[query.show],
    ].filter(Boolean);

    const find = text !== "" || filters.length > 0;

    const searchQuery = (stateFilter: string, extra: string[]) =>
      [
        `repo:${repository}`,
        "is:pr",
        stateFilter,
        ...extra,
        `sort:${sort.filter}`,
      ]
        .filter(Boolean)
        .join(" ");

    const terms = text ? [...filters, `"${text}"`] : filters;
    const search = searchQuery(state.filter, terms);

    const pageArguments = find
      ? [
          "-F",
          `first=${query.last ?? pageSize}`,
          "-f",
          `after=${Buffer.from(`cursor:${(query.page - 1) * pageSize}`).toString("base64")}`,
        ]
      : query.last
        ? ["-F", `last=${query.last}`]
        : query.before
          ? ["-F", `last=${pageSize}`, "-f", `before=${query.before}`]
          : [
              "-F",
              `first=${pageSize}`,
              ...(query.after ? ["-f", `after=${query.after}`] : []),
            ];

    const result = await runGh(
      [
        "api",
        "graphql",
        "-f",
        `query=${PULL_REQUESTS_QUERY}`,
        "-f",
        `owner=${owner}`,
        "-f",
        `name=${name}`,
        "-f",
        `states[]=${state.value}`,
        "-f",
        `order[field]=${sort.field}`,
        "-f",
        `order[direction]=${sort.direction}`,
        "-f",
        `search=${search}`,
        "-f",
        `open=${searchQuery("is:open", terms)}`,
        "-f",
        `merged=${searchQuery("is:merged", terms)}`,
        "-f",
        `closed=${searchQuery("is:closed is:unmerged", terms)}`,
        "-F",
        `find=${find}`,
        "-F",
        `full=${query.light === "0"}`,
        ...pageArguments,
      ],
      "GitHub CLI could not list pull requests.",
      c.req.raw.signal
    );

    if (result.kind === "failed") {
      if (parseGhJson(result.stdout, noAccessSchema)) {
        return withoutRows("no-access");
      }

      throw result.error;
    }

    if (result.kind === "signed-out") {
      return withoutRows(result.kind, findGh());
    }

    if (result.kind !== "ok") {
      return withoutRows(result.kind);
    }

    const data = parseGhJson(
      result.stdout,
      pullRequestsSchema(
        query.light === "1" ? lightPullRequestSchema : pullRequestSchema
      )
    )?.data;

    if (!data) {
      throw new NakamaApiError("GitHub CLI sent a reply we cannot read.", 502);
    }

    const rows = find ? data.found : data.repository.list;

    if (!rows) {
      throw new NakamaApiError("GitHub CLI sent a reply we cannot read.", 502);
    }

    const closed = find
      ? data.closedSearch?.issueCount
      : data.repository.closedCount?.totalCount;

    const merged = find
      ? data.mergedSearch?.issueCount
      : data.repository.mergedCount?.totalCount;

    const open = find
      ? data.openSearch?.issueCount
      : data.repository.openCount?.totalCount;

    if (closed === undefined || merged === undefined || open === undefined) {
      throw new NakamaApiError("GitHub CLI sent a reply we cannot read.", 502);
    }

    const counts = {
      closed,
      merged,
      open,
    };

    return json<CodePullRequestsResponse>({
      counts,
      endCursor: rows.pageInfo.endCursor,
      page: query.page,
      pageSize,
      pullRequests: rows.nodes.map(toPullRequest),
      startCursor: rows.pageInfo.startCursor,
      status: "ready",
      total: "issueCount" in rows ? rows.issueCount : rows.totalCount,
    });
  });
}
