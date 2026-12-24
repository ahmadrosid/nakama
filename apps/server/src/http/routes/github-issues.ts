import { z } from "@hono/zod-openapi";
import {
  type CodeEmojisResponse,
  type CodeIssueDetailResponse,
  type CodeIssuesResponse,
  type CodeIssueTimelineResponse,
  type CodeSavedRepliesResponse,
  type CodeSuggestionsResponse,
  type CreateCodeIssueResponse,
  NakamaApiError,
  NO_ASSIGNEE,
} from "@nakama/core";
import {
  requireActiveOrgIdFromContext,
  requireOrgAdminFromContext,
} from "../org-guards";
import { json, readJson } from "../shared";
import type { HonoApp } from "../types";
import {
  closeAsDuplicate,
  ISSUE_FAILURES,
  issueActionCall,
  runIssueCall,
} from "./github-issue-actions";
import {
  toDetail,
  toEmojis,
  toIssue,
  toReferences,
  toTimelineItem,
} from "./github-issue-mapping";
import {
  DETAIL_QUERY,
  LIST_QUERY,
  PEOPLE_QUERY,
  REFERENCES_QUERY,
  SAVED_REPLIES_QUERY,
  TIMELINE_FILTER,
  TIMELINE_FIRST_PAGE,
  TIMELINE_PAGE,
  TIMELINE_QUERY,
} from "./github-issue-queries";
import {
  createdIssueSchema,
  createIssueSchema,
  detailSchema,
  emojisSchema,
  failedDetailSchema,
  failedTimelineSchema,
  ISSUE_SHOWS,
  ISSUE_SORTS,
  ISSUE_STATES,
  issueActionSchema,
  issueRowSchema,
  lightIssueRowSchema,
  listQuerySchema,
  listSchema,
  missingScopeSchema,
  peopleSchema,
  referencesSchema,
  savedRepliesSchema,
  suggestionsQuerySchema,
  timelineSchema,
} from "./github-issue-schemas";
import { apiCall, graphqlArgs } from "./github-pull-request-actions";
import {
  parseNumber,
  parsePath,
  readFromGh,
  runGhRead,
} from "./github-pull-request-detail-mapping";
import {
  ACTION_MAX_BYTES,
  CURSOR_MAX_CHARS,
  UNREADABLE,
} from "./github-pull-request-detail-queries";
import { numberSchema } from "./github-pull-request-detail-schemas";
import {
  noAccessSchema,
  readProjectRepository,
  requireCodeRoutes,
  searchText,
} from "./github-pull-requests";
import { findGh, parseGhJson, runGh } from "./github-repositories";

const CREATE_FAILURE = "GitHub did not create the issue.";

export const ISSUES_DISABLED = "Issues are turned off for this repository.";

function readIssueNumber(value: string) {
  return parseNumber(value, "issue");
}

export function registerGithubIssueRoutes(app: HonoApp): void {
  app.get("/v1/code/github/suggestions", async (c) => {
    requireActiveOrgIdFromContext(c);
    requireCodeRoutes();

    const query = suggestionsQuerySchema.safeParse(c.req.query()).data;

    if (!query) {
      throw new NakamaApiError("The search is not valid.", 400);
    }

    const { kind, path } = query;
    const text = searchText(query.search);
    const failure = "GitHub CLI could not list suggestions.";
    const { signal } = c.req.raw;

    if (kind === "people") {
      const result = await readFromGh(
        path,
        (repository) => [
          ...graphqlArgs(PEOPLE_QUERY, repository),
          "-f",
          `search=${text}`,
        ],
        peopleSchema,
        failure,
        signal
      );

      if (result.status === "not-found") {
        throw new NakamaApiError(failure, 502);
      }

      return json<CodeSuggestionsResponse>({
        people:
          result.status === "ready"
            ? result.data.data.repository.mentionableUsers.nodes
            : [],
        references: [],
        status: result.status,
      });
    }

    const number = numberSchema.safeParse(text).data;

    const result = await readFromGh(
      path,
      (repository) => [
        ...graphqlArgs(REFERENCES_QUERY, repository),
        "-f",
        `search=repo:${repository} ${kind === "issues" ? "is:issue " : ""}${text ? `"${text}" in:title ` : ""}sort:updated-desc`,
        "-F",
        `number=${number ?? 1}`,
        "-F",
        `exact=${number !== undefined}`,
      ],
      referencesSchema,
      failure,
      signal
    );

    const data =
      result.status === "not-found"
        ? parseGhJson(result.stdout, referencesSchema)
        : result.status === "ready"
          ? result.data
          : null;

    if (result.status === "not-found" && !data) {
      throw new NakamaApiError(UNREADABLE, 502);
    }

    return json<CodeSuggestionsResponse>({
      people: [],
      references: data ? toReferences(data) : [],
      status: result.status === "not-found" ? "ready" : result.status,
    });
  });

  app.get("/v1/code/github/emojis", async (c) => {
    requireActiveOrgIdFromContext(c);
    requireCodeRoutes();

    const result = await runGh(
      ["api", "emojis"],
      "GitHub CLI could not list emojis.",
      c.req.raw.signal
    );

    if (result.kind === "failed") {
      throw result.error;
    }

    if (result.kind !== "ok") {
      return json<CodeEmojisResponse>({ emojis: [], status: result.kind });
    }

    const images = parseGhJson(result.stdout, emojisSchema);

    if (!images) {
      throw new NakamaApiError(UNREADABLE, 502);
    }

    return json<CodeEmojisResponse>({
      emojis: toEmojis(images),
      status: "ready",
    });
  });

  app.get("/v1/code/github/saved-replies", async (c) => {
    requireActiveOrgIdFromContext(c);
    requireCodeRoutes();

    const result = await runGh(
      ["api", "graphql", "-f", `query=${SAVED_REPLIES_QUERY}`],
      "GitHub CLI could not list saved replies.",
      c.req.raw.signal
    );

    if (result.kind === "failed") {
      if (parseGhJson(result.stdout, missingScopeSchema)) {
        return json<CodeSavedRepliesResponse>({
          replies: [],
          status: "missing-scope",
        });
      }

      throw result.error;
    }

    if (result.kind !== "ok") {
      return json<CodeSavedRepliesResponse>({
        replies: [],
        status: result.kind,
      });
    }

    const data = parseGhJson(result.stdout, savedRepliesSchema)?.data;

    if (!data) {
      throw new NakamaApiError(UNREADABLE, 502);
    }

    return json<CodeSavedRepliesResponse>({
      replies: data.viewer.savedReplies.nodes,
      status: "ready",
    });
  });

  app.get("/v1/code/github/issues", async (c) => {
    requireActiveOrgIdFromContext(c);
    requireCodeRoutes();

    const query = listQuerySchema.safeParse(c.req.query()).data;

    if (!query) {
      throw new NakamaApiError("The issue filter is not valid.", 400);
    }

    const pageSize = Number(query.pageSize);

    const repository = await readProjectRepository(query.path);

    const withoutRows = (
      status: Exclude<CodeIssuesResponse["status"], "ready">,
      ghPath?: string | null
    ) =>
      json<CodeIssuesResponse>({
        canTriage: false,
        counts: { closed: 0, open: 0 },
        endCursor: null,
        ghPath: ghPath ?? undefined,
        issues: [],
        page: query.page,
        pageSize,
        repository,
        startCursor: null,
        status,
        total: 0,
      });

    if (!repository) {
      return withoutRows("no-remote");
    }

    const [owner, name] = repository.split("/");
    const state = ISSUE_STATES[query.state];
    const sort = ISSUE_SORTS[query.sort];
    const text = searchText(query.search);
    const label = searchText(query.label);

    const assignee =
      query.assignee === NO_ASSIGNEE
        ? "no:assignee"
        : query.assignee && `assignee:${query.assignee}`;

    const searchFilters = [
      ISSUE_SHOWS[query.show],
      assignee,
      label ? `label:"${label}"` : "",
    ].filter(Boolean);

    const terms = text ? [...searchFilters, `"${text}"`] : searchFilters;

    const find = terms.length > 0;

    const searchQuery = (stateFilter: string) =>
      [
        `repo:${repository}`,
        "is:issue",
        stateFilter,
        ...terms,
        `sort:${sort.filter}`,
      ]
        .filter(Boolean)
        .join(" ");

    const search = searchQuery(state.filter);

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

    const result = await runGhRead(
      [
        ...graphqlArgs(LIST_QUERY, repository),
        "-f",
        `states[]=${state.value}`,
        "-f",
        `order[field]=${sort.field}`,
        "-f",
        `order[direction]=${sort.direction}`,
        "-f",
        `search=${search}`,
        "-f",
        `open=${searchQuery("is:open")}`,
        "-f",
        `closed=${searchQuery("is:closed")}`,
        "-F",
        `find=${find}`,
        "-F",
        `full=${query.light === "0"}`,
        ...pageArguments,
      ],
      "GitHub CLI could not list issues.",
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
      listSchema(query.light === "1" ? lightIssueRowSchema : issueRowSchema)
    )?.data;

    if (!data) {
      throw new NakamaApiError(UNREADABLE, 502);
    }

    if (!data.repository.hasIssuesEnabled) {
      return withoutRows("issues-disabled");
    }

    const rows = find ? data.found : data.repository.list;

    if (!rows) {
      throw new NakamaApiError(UNREADABLE, 502);
    }

    const closed = find
      ? data.closedSearch?.issueCount
      : data.repository.closedCount?.totalCount;

    const open = find
      ? data.openSearch?.issueCount
      : data.repository.openCount?.totalCount;

    if (closed === undefined || open === undefined) {
      throw new NakamaApiError(UNREADABLE, 502);
    }

    return json<CodeIssuesResponse>({
      canTriage: ["ADMIN", "MAINTAIN", "TRIAGE", "WRITE"].includes(
        data.repository.viewerPermission ?? ""
      ),
      counts: { closed, open },
      endCursor: rows.pageInfo.endCursor,
      issues: rows.nodes.map(toIssue),
      page: query.page,
      pageSize,
      repository,
      startCursor: rows.pageInfo.startCursor,
      status: "ready",
      total: "issueCount" in rows ? rows.issueCount : rows.totalCount,
    });
  });

  app.get("/v1/code/github/issues/:number", async (c) => {
    requireActiveOrgIdFromContext(c);
    requireCodeRoutes();

    const number = readIssueNumber(c.req.param("number"));

    const result = await readFromGh(
      parsePath(c.req.query("path")),
      (repository) => [
        ...graphqlArgs(DETAIL_QUERY, repository),
        "-F",
        `number=${number}`,
      ],
      detailSchema,
      "GitHub CLI could not read the issue.",
      c.req.raw.signal
    );

    if (result.status === "not-found") {
      const failed = parseGhJson(result.stdout, failedDetailSchema)?.data
        .repository;

      if (failed?.issueOrPullRequest?.__typename === "PullRequest") {
        return json<CodeIssueDetailResponse>({
          issue: null,
          status: "is-pull-request",
        });
      }

      if (failed?.hasIssuesEnabled === false) {
        return json<CodeIssueDetailResponse>({
          issue: null,
          repository: result.repository,
          status: "issues-disabled",
        });
      }
    }

    if (result.status !== "ready") {
      return json<CodeIssueDetailResponse>({
        ghPath:
          result.status === "signed-out" ? (findGh() ?? undefined) : undefined,
        issue: null,
        status: result.status,
      });
    }

    const { hasIssuesEnabled, issueOrPullRequest, viewerPermission } =
      result.data.data.repository;

    if (issueOrPullRequest?.__typename === "PullRequest") {
      return json<CodeIssueDetailResponse>({
        issue: null,
        status: "is-pull-request",
      });
    }

    if (!hasIssuesEnabled) {
      return json<CodeIssueDetailResponse>({
        issue: null,
        repository: result.repository,
        status: "issues-disabled",
      });
    }

    if (!issueOrPullRequest) {
      return json<CodeIssueDetailResponse>({
        issue: null,
        status: "not-found",
      });
    }

    return json<CodeIssueDetailResponse>({
      issue: toDetail(
        result.repository,
        issueOrPullRequest,
        viewerPermission ?? ""
      ),
      status: "ready",
    });
  });

  app.get("/v1/code/github/issues/:number/timeline", async (c) => {
    requireActiveOrgIdFromContext(c);
    requireCodeRoutes();

    const number = readIssueNumber(c.req.param("number"));

    const after = z
      .string()
      .min(1)
      .max(CURSOR_MAX_CHARS)
      .regex(/^[A-Za-z0-9+/=_-]*$/)
      .optional()
      .safeParse(c.req.query("after"));

    if (!after.success) {
      throw new NakamaApiError("The page is not valid.", 400);
    }

    const result = await readFromGh(
      parsePath(c.req.query("path")),
      (repository) => [
        ...graphqlArgs(TIMELINE_QUERY, repository),
        "-F",
        `number=${number}`,
        "-F",
        `first=${after.data ? TIMELINE_PAGE : TIMELINE_FIRST_PAGE}`,
        ...(after.data ? ["-f", `after=${after.data}`] : ["-F", "after=null"]),
        "--jq",
        TIMELINE_FILTER,
      ],
      timelineSchema,
      "GitHub CLI could not read the issue timeline.",
      c.req.raw.signal
    );

    if (
      result.status === "not-found" &&
      parseGhJson(result.stdout, failedTimelineSchema)?.data.repository
        .hasIssuesEnabled === false
    ) {
      return json<CodeIssueTimelineResponse>({
        cursor: null,
        items: [],
        status: "issues-disabled",
      });
    }

    if (result.status !== "ready") {
      return json<CodeIssueTimelineResponse>({
        cursor: null,
        items: [],
        status: result.status,
      });
    }

    const { nodes, pageInfo } = result.data.data.repository.issue.timelineItems;

    return json<CodeIssueTimelineResponse>({
      cursor: pageInfo.hasNextPage ? pageInfo.endCursor : null,
      items: nodes.flatMap((event) => {
        const item = toTimelineItem(event);

        return item ? [item] : [];
      }),
      status: "ready",
    });
  });

  app.post("/v1/code/github/issues/:number/actions", async (c) => {
    requireOrgAdminFromContext(c);
    requireCodeRoutes();

    const number = readIssueNumber(c.req.param("number"));

    const action = await readJson(
      c.req.raw,
      issueActionSchema,
      ACTION_MAX_BYTES
    );

    const repository = await readProjectRepository(action.path);

    if (!repository || repository !== action.repository) {
      throw new NakamaApiError(
        "This project now uses another GitHub repository. Reload the page.",
        409
      );
    }

    if (action.action === "close" && action.reason === "duplicate") {
      await closeAsDuplicate(repository, number, action.duplicateOf);
    } else {
      await runIssueCall(
        issueActionCall(action, repository, number),
        ISSUE_FAILURES[action.action]
      );
    }

    return c.body(null, 204);
  });

  app.post("/v1/code/github/issues", async (c) => {
    requireOrgAdminFromContext(c);
    requireCodeRoutes();

    const issue = await readJson(
      c.req.raw,
      createIssueSchema,
      ACTION_MAX_BYTES
    );

    const repository = await readProjectRepository(issue.path);

    if (!repository || repository !== issue.repository) {
      throw new NakamaApiError(
        "This project now uses another GitHub repository. Reload the page.",
        409
      );
    }

    const created = parseGhJson(
      await runIssueCall(
        apiCall("POST", `repos/${repository}/issues`, {
          assignees: issue.assignees,
          body: issue.body,
          labels: issue.labels,
          title: issue.title,
        }),
        CREATE_FAILURE
      ),
      createdIssueSchema
    );

    if (!created) {
      throw new NakamaApiError(UNREADABLE, 502);
    }

    return json<CreateCodeIssueResponse>({
      number: created.number,
      url: created.html_url,
    });
  });
}
