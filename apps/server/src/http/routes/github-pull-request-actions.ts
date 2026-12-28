import { type CodePullRequestAction, NakamaApiError } from "@nakama/core";
import {
  ACTION_FAILURES,
  ADD_THREAD,
  GRAPHQL_STATUSES,
  REPLY_TO_THREAD,
  RESOLVE_THREAD,
  REVIEW_EVENTS,
  TARGET_QUERY,
  UNREADABLE,
  UNRESOLVE_THREAD,
  UPDATE_BRANCH,
  UPDATE_METHODS,
} from "./github-pull-request-detail-queries";
import {
  droppedThreadSchema,
  graphqlErrorSchema,
  restErrorSchema,
  targetSchema,
} from "./github-pull-request-detail-schemas";
import { parseGhJson, runGh } from "./github-repositories";

export function graphqlArgs(query: string, repository: string) {
  const [owner, name] = repository.split("/");

  return [
    "api",
    "graphql",
    "-f",
    `query=${query}`,
    "-f",
    `owner=${owner}`,
    "-f",
    `name=${name}`,
  ];
}

interface GhCall {
  args: string[];
  input?: string;
}

export function apiCall(
  method: string,
  endpoint: string,
  body?: Record<string, boolean | number | string | string[] | undefined>
): GhCall {
  return {
    args: [
      "api",
      "--method",
      method,
      endpoint,
      ...(body ? ["--input", "-"] : []),
    ],
    input: body ? JSON.stringify(body) : undefined,
  };
}

function graphqlCall(
  query: string,
  variables: Record<string, number | string>
): GhCall {
  return {
    args: ["api", "graphql", "--input", "-"],
    input: JSON.stringify({ query, variables }),
  };
}

/** Actions that first read the pull request, for its GraphQL id and head. */
type TargetAction = Extract<
  CodePullRequestAction,
  { action: "line-comment" | "reply" | "resolve" | "review" | "update-branch" }
>;

export function isTargetAction(
  action: CodePullRequestAction
): action is TargetAction {
  return [
    "line-comment",
    "reply",
    "resolve",
    "review",
    "update-branch",
  ].includes(action.action);
}

export async function targetCall(
  action: TargetAction,
  repository: string,
  number: number
): Promise<GhCall> {
  const pull = `repos/${repository}/pulls/${number}`;
  const threadId = "threadId" in action ? action.threadId : null;

  const reply = await runAction(action.action, {
    args: [
      ...graphqlArgs(TARGET_QUERY, repository),
      "-F",
      `number=${number}`,
      "-f",
      `thread=${threadId ?? ""}`,
      "-F",
      `hasThread=${threadId !== null}`,
    ],
  });

  const target = parseGhJson(reply, targetSchema)?.data;

  if (!target) {
    throw new NakamaApiError(UNREADABLE, 502);
  }

  const { headRefOid, id, reviews } = target.repository.pullRequest;
  const pending = reviews?.nodes[0];

  if (threadId !== null && target.node?.pullRequest?.id !== id) {
    throw new NakamaApiError(
      "This pull request does not have the thread.",
      404
    );
  }

  if (
    "headSha" in action &&
    action.headSha !== headRefOid &&
    (pending ||
      action.action === "line-comment" ||
      action.action === "update-branch")
  ) {
    throw new NakamaApiError(
      "The pull request has new commits. Reload the page and look at them first.",
      409
    );
  }

  switch (action.action) {
    case "line-comment": {
      const side = action.side === "left" ? "LEFT" : "RIGHT";
      const { body, file, headSha, line } = action;

      return pending
        ? graphqlCall(ADD_THREAD, {
            body,
            line,
            path: file,
            review: pending.id,
            side,
          })
        : apiCall("POST", `${pull}/comments`, {
            body,
            commit_id: headSha,
            line,
            path: file,
            side,
          });
    }

    case "reply":
      return graphqlCall(REPLY_TO_THREAD, {
        body: action.body,
        thread: action.threadId,
      });
    case "resolve":
      return graphqlCall(action.on ? RESOLVE_THREAD : UNRESOLVE_THREAD, {
        thread: action.threadId,
      });
    case "review": {
      const event = REVIEW_EVENTS[action.event];

      if (pending) {
        return apiCall(
          "POST",
          `${pull}/reviews/${pending.fullDatabaseId}/events`,
          { body: action.body, event }
        );
      }

      if (action.event === "comment" && !action.body.trim()) {
        throw new NakamaApiError("Write a review comment first.", 400);
      }

      return apiCall("POST", `${pull}/reviews`, {
        body: action.body,
        commit_id: action.headSha,
        event,
      });
    }

    case "update-branch":
      return graphqlCall(UPDATE_BRANCH, {
        head: action.headSha,
        method: UPDATE_METHODS[action.method],
        pull: id,
      });

    default:
      return action satisfies never;
  }
}

function toggleCall(
  { field, name, on }: Extract<CodePullRequestAction, { action: "toggle" }>,
  pull: string,
  issue: string
) {
  const method = on ? "POST" : "DELETE";

  if (field === "assignee") {
    return apiCall(method, `${issue}/assignees`, { assignees: [name] });
  }

  if (field === "reviewer") {
    return apiCall(method, `${pull}/requested_reviewers`, {
      reviewers: [name],
    });
  }

  return on
    ? apiCall(method, `${issue}/labels`, { labels: [name] })
    : apiCall(method, `${issue}/labels/${encodeURIComponent(name)}`);
}

export function actionCall(
  action: Exclude<CodePullRequestAction, TargetAction>,
  repository: string,
  number: number
): GhCall {
  const pull = `repos/${repository}/pulls/${number}`;
  const issue = `repos/${repository}/issues/${number}`;

  switch (action.action) {
    case "close":
      return apiCall("PATCH", pull, { state: "closed" });
    case "reopen":
      return apiCall("PATCH", pull, { state: "open" });
    case "draft":
      return {
        args: ["pr", "ready", String(number), "--repo", repository, "--undo"],
      };
    case "ready":
      return { args: ["pr", "ready", String(number), "--repo", repository] };
    case "comment":
      return apiCall("POST", `${issue}/comments`, { body: action.body });
    case "edit":
      return apiCall("PATCH", pull, { body: action.body, title: action.title });
    case "merge":
      return apiCall("PUT", `${pull}/merge`, {
        commit_message: action.commitMessage,
        commit_title: action.commitTitle,
        merge_method: action.method,
        sha: action.headSha,
      });
    case "rerun":
      return apiCall(
        "POST",
        `repos/${repository}/actions/runs/${action.runId}/${action.scope === "all" ? "rerun" : "rerun-failed-jobs"}`
      );
    case "toggle":
      return toggleCall(action, pull, issue);
    default:
      return action satisfies never;
  }
}

function actionError(
  action: CodePullRequestAction["action"],
  status: number | undefined,
  fallback: NakamaApiError
) {
  if (status === 403) {
    return new NakamaApiError(
      "Your GitHub account is not allowed to do this.",
      403
    );
  }

  if (status === 404) {
    return new NakamaApiError(
      "GitHub cannot find this, or your account is not allowed to do it.",
      404
    );
  }

  if (action === "merge" && status === 409) {
    return new NakamaApiError(
      "The pull request has new commits. Look at them before you merge.",
      409
    );
  }

  return status === 405 || status === 409 || status === 422
    ? new NakamaApiError(ACTION_FAILURES[action], 409)
    : fallback;
}

export async function runAction(
  action: CodePullRequestAction["action"],
  { args, input }: GhCall
) {
  const result = await runGh(args, ACTION_FAILURES[action], undefined, input);

  if (result.kind === "failed") {
    const type = parseGhJson(result.stdout, graphqlErrorSchema)?.errors[0].type;

    throw actionError(
      action,
      type
        ? GRAPHQL_STATUSES.get(type)
        : parseGhJson(result.stdout, restErrorSchema)?.status,
      result.error
    );
  }

  if (result.kind !== "ok") {
    throw new NakamaApiError(
      result.kind === "missing"
        ? "GitHub CLI is not installed."
        : "GitHub CLI is not signed in.",
      409
    );
  }

  if (parseGhJson(result.stdout, droppedThreadSchema)) {
    throw new NakamaApiError(ACTION_FAILURES[action], 409);
  }

  return result.stdout;
}
