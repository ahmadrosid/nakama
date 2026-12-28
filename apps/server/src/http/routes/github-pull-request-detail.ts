import { z } from "@hono/zod-openapi";
import {
  type CodePullRequestConversationResponse,
  type CodePullRequestDetailResponse,
  type CodePullRequestFilesResponse,
  type CodePullRequestOptionsResponse,
  type CodePullRequestThreadsResponse,
  NakamaApiError,
} from "@nakama/core";
import {
  requireActiveOrgIdFromContext,
  requireOrgAdminFromContext,
} from "../org-guards";
import { json, readJson } from "../shared";
import type { HonoApp } from "../types";
import {
  actionCall,
  graphqlArgs,
  isTargetAction,
  runAction,
  targetCall,
} from "./github-pull-request-actions";
import {
  parseCursor,
  parseNumber,
  parsePath,
  readFromGh,
  toConversation,
  toDetail,
  toThread,
} from "./github-pull-request-detail-mapping";
import {
  ACTION_MAX_BYTES,
  CONVERSATION_FILTER,
  CONVERSATION_QUERY,
  CURSOR_MAX_CHARS,
  DETAIL_QUERY,
  FILES_FILTER,
  FILES_PER_PAGE,
  OPTIONS_QUERY,
  PATCH_MAX_CHARS,
  THREADS_FILTER,
  THREADS_QUERY,
} from "./github-pull-request-detail-queries";
import {
  actionSchema,
  conversationSchema,
  detailSchema,
  filesSchema,
  lightPullRequestSchema,
  optionsSchema,
  pullRequestSchema,
  threadsSchema,
} from "./github-pull-request-detail-schemas";
import {
  readProjectRepository,
  requireCodeRoutes,
} from "./github-pull-requests";
import { findGh } from "./github-repositories";

export function registerGithubPullRequestDetailRoutes(app: HonoApp): void {
  app.get("/v1/code/github/pull-request-options", async (c) => {
    requireActiveOrgIdFromContext(c);
    requireCodeRoutes();

    const result = await readFromGh(
      parsePath(c.req.query("path")),
      (repository) => graphqlArgs(OPTIONS_QUERY, repository),
      optionsSchema,
      "GitHub CLI could not list labels and people.",
      c.req.raw.signal
    );

    if (result.status !== "ready") {
      return json<CodePullRequestOptionsResponse>({
        hiddenLabels: 0,
        hiddenPeople: 0,
        labels: [],
        people: [],
        status: result.status,
      });
    }

    const { assignableUsers, labels } = result.data.data.repository;

    return json<CodePullRequestOptionsResponse>({
      hiddenLabels: labels.totalCount - labels.nodes.length,
      hiddenPeople: assignableUsers.totalCount - assignableUsers.nodes.length,
      labels: labels.nodes,
      people: assignableUsers.nodes.map(({ login }) => login),
      status: "ready",
    });
  });

  app.get("/v1/code/github/pull-requests/:number", async (c) => {
    requireActiveOrgIdFromContext(c);
    requireCodeRoutes();

    const number = parseNumber(c.req.param("number"));
    const light = c.req.query("light") === "1";

    const result = await readFromGh(
      parsePath(c.req.query("path")),
      (repository) => [
        ...graphqlArgs(DETAIL_QUERY, repository),
        "-F",
        `number=${number}`,
        "-F",
        `full=${!light}`,
      ],
      detailSchema(light ? lightPullRequestSchema : pullRequestSchema),
      "GitHub CLI could not read the pull request.",
      c.req.raw.signal
    );

    return json<CodePullRequestDetailResponse>(
      result.status === "ready"
        ? {
            pullRequest: toDetail(
              result.repository,
              result.data.data.repository,
              light
            ),
            status: "ready",
          }
        : {
            ghPath:
              result.status === "signed-out"
                ? (findGh() ?? undefined)
                : undefined,
            pullRequest: null,
            status: result.status,
          }
    );
  });

  app.get("/v1/code/github/pull-requests/:number/conversation", async (c) => {
    requireActiveOrgIdFromContext(c);
    requireCodeRoutes();

    const number = parseNumber(c.req.param("number"));
    const from = parseCursor(c.req.query("cursor"));

    const result = await readFromGh(
      parsePath(c.req.query("path")),
      (repository) => [
        ...graphqlArgs(CONVERSATION_QUERY, repository),
        "-F",
        `number=${number}`,
        ...(from.events
          ? ["-f", `events=${from.events}`]
          : ["-F", "events=null"]),
        ...(from.threads
          ? ["-f", `threads=${from.threads}`]
          : ["-F", "threads=null"]),
        "--jq",
        CONVERSATION_FILTER,
      ],
      conversationSchema,
      "GitHub CLI could not read the conversation.",
      c.req.raw.signal
    );

    return json<CodePullRequestConversationResponse>(
      result.status === "ready"
        ? {
            ...toConversation(result.data.data.repository.pullRequest, from),
            status: "ready",
          }
        : { cursor: null, items: [], status: result.status }
    );
  });

  app.get("/v1/code/github/pull-requests/:number/threads", async (c) => {
    requireActiveOrgIdFromContext(c);
    requireCodeRoutes();

    const number = parseNumber(c.req.param("number"));

    const from = z
      .string()
      .min(1)
      .max(CURSOR_MAX_CHARS)
      .optional()
      .safeParse(c.req.query("cursor"));

    if (!from.success) {
      throw new NakamaApiError("The page is not valid.", 400);
    }

    const result = await readFromGh(
      parsePath(c.req.query("path")),
      (repository) => [
        ...graphqlArgs(THREADS_QUERY, repository),
        "-F",
        `number=${number}`,
        ...(from.data ? ["-f", `cursor=${from.data}`] : ["-F", "cursor=null"]),
        "--jq",
        THREADS_FILTER,
      ],
      threadsSchema,
      "GitHub CLI could not read the review threads.",
      c.req.raw.signal
    );

    if (result.status !== "ready") {
      return json<CodePullRequestThreadsResponse>({
        cursor: null,
        status: result.status,
        threads: [],
        total: 0,
      });
    }

    const { nodes, pageInfo, totalCount } =
      result.data.data.repository.pullRequest.reviewThreads;

    return json<CodePullRequestThreadsResponse>({
      cursor: pageInfo.hasNextPage ? pageInfo.endCursor : null,
      status: "ready",
      threads: nodes.map(toThread),
      total: totalCount,
    });
  });

  app.get("/v1/code/github/pull-requests/:number/files", async (c) => {
    requireActiveOrgIdFromContext(c);
    requireCodeRoutes();

    const number = parseNumber(c.req.param("number"));

    const page = z.coerce
      .number()
      .int()
      .min(1)
      .max(150)
      .default(1)
      .safeParse(c.req.query("page")).data;

    if (!page) {
      throw new NakamaApiError("The page is not valid.", 400);
    }

    const result = await readFromGh(
      parsePath(c.req.query("path")),
      (repository) => [
        "api",
        `repos/${repository}/pulls/${number}/files?per_page=${FILES_PER_PAGE}&page=${page}`,
        "--jq",
        FILES_FILTER,
      ],
      filesSchema,
      "GitHub CLI could not list the changed files.",
      c.req.raw.signal
    );

    return json<CodePullRequestFilesResponse>(
      result.status === "ready"
        ? {
            files: result.data.map((file) => ({
              additions: file.additions,
              cut: file.patch
                ? Array.from(file.patch).length >= PATCH_MAX_CHARS
                : false,
              deletions: file.deletions,
              empty: file.empty,
              patch: file.patch,
              path: file.filename,
              previousPath: file.previous_filename,
              status: file.status,
            })),
            status: "ready",
          }
        : { files: [], status: result.status }
    );
  });

  app.post("/v1/code/github/pull-requests/:number/actions", async (c) => {
    requireOrgAdminFromContext(c);
    requireCodeRoutes();

    const number = parseNumber(c.req.param("number"));
    const action = await readJson(c.req.raw, actionSchema, ACTION_MAX_BYTES);
    const repository = await readProjectRepository(action.path);

    if (!repository || repository !== action.repository) {
      throw new NakamaApiError(
        "This project now uses another GitHub repository. Reload the page.",
        409
      );
    }

    await runAction(
      action.action,
      isTargetAction(action)
        ? await targetCall(action, repository, number)
        : actionCall(action, repository, number)
    );

    return c.body(null, 204);
  });
}
