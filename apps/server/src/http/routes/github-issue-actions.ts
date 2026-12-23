import type { z } from "@hono/zod-openapi";
import { NakamaApiError } from "@nakama/core";
import {
  CLOSE_DUPLICATE_QUERY,
  DUPLICATE_IDS_QUERY,
} from "./github-issue-queries";
import {
  duplicateIdsSchema,
  type issueActionSchema,
} from "./github-issue-schemas";
import { ISSUES_DISABLED } from "./github-issues";
import { apiCall, graphqlArgs } from "./github-pull-request-actions";
import {
  GRAPHQL_STATUSES,
  UNREADABLE,
} from "./github-pull-request-detail-queries";
import {
  graphqlErrorSchema,
  restErrorSchema,
} from "./github-pull-request-detail-schemas";
import { parseGhJson, runGh } from "./github-repositories";

export const ISSUE_FAILURES: Record<
  z.infer<typeof issueActionSchema>["action"],
  string
> = {
  close: "GitHub did not close the issue.",
  comment: "GitHub did not add the comment.",
  edit: "GitHub did not save the issue.",
  reopen: "GitHub did not reopen the issue.",
  toggle: "GitHub did not save the change.",
};

type GhCall = ReturnType<typeof apiCall>;

export async function closeAsDuplicate(
  repository: string,
  number: number,
  original: number
) {
  if (number === original) {
    throw new NakamaApiError("An issue cannot be a duplicate of itself.", 400);
  }

  const failure = ISSUE_FAILURES.close;

  const ids = parseGhJson(
    await runIssueCall(
      {
        args: [
          ...graphqlArgs(DUPLICATE_IDS_QUERY, repository),
          "-F",
          `number=${number}`,
          "-F",
          `original=${original}`,
        ],
      },
      failure
    ),
    duplicateIdsSchema
  )?.data.repository;

  if (!ids) {
    throw new NakamaApiError(UNREADABLE, 502);
  }

  await runIssueCall(
    {
      args: [
        "api",
        "graphql",
        "-f",
        `query=${CLOSE_DUPLICATE_QUERY}`,
        "-f",
        `issue=${ids.issue.id}`,
        "-f",
        `original=${ids.original.id}`,
      ],
    },
    failure
  );
}

type IssueCallAction = Exclude<
  z.infer<typeof issueActionSchema>,
  { reason: "duplicate" }
>;

export function issueActionCall(
  action: IssueCallAction,
  repository: string,
  number: number
): GhCall {
  const issue = `repos/${repository}/issues/${number}`;

  if (action.action === "toggle") {
    const method = action.on ? "POST" : "DELETE";

    if (action.field === "assignee") {
      return apiCall(method, `${issue}/assignees`, {
        assignees: [action.name],
      });
    }

    return action.on
      ? apiCall(method, `${issue}/labels`, { labels: [action.name] })
      : apiCall(method, `${issue}/labels/${encodeURIComponent(action.name)}`);
  }

  switch (action.action) {
    case "close":
      return apiCall("PATCH", issue, {
        state: "closed",
        state_reason:
          action.reason === "completed" ? "completed" : "not_planned",
      });
    case "reopen":
      return apiCall("PATCH", issue, { state: "open" });
    case "comment":
      return apiCall("POST", `${issue}/comments`, { body: action.body });
    case "edit": {
      const change: Record<string, string> = {};

      if (action.body !== undefined) {
        change.body = action.body;
      }

      if (action.title !== undefined) {
        change.title = action.title;
      }

      return apiCall("PATCH", issue, change);
    }

    default:
      return action satisfies never;
  }
}

export async function runIssueCall({ args, input }: GhCall, failure: string) {
  const result = await runGh(args, failure, undefined, input);

  if (result.kind === "failed") {
    const type = parseGhJson(result.stdout, graphqlErrorSchema)?.errors[0].type;

    const status = type
      ? GRAPHQL_STATUSES.get(type)
      : parseGhJson(result.stdout, restErrorSchema)?.status;

    if (status === 403) {
      throw new NakamaApiError(
        "Your GitHub account is not allowed to do this.",
        403
      );
    }

    if (status === 404) {
      throw new NakamaApiError(
        "GitHub cannot find this, or your account is not allowed to do it.",
        404
      );
    }

    if (status === 410) {
      throw new NakamaApiError(ISSUES_DISABLED, 409);
    }

    throw status === 405 || status === 409 || status === 422
      ? new NakamaApiError(failure, 409)
      : result.error;
  }

  if (result.kind !== "ok") {
    throw new NakamaApiError(
      result.kind === "missing"
        ? "GitHub CLI is not installed."
        : "GitHub CLI is not signed in.",
      409
    );
  }

  return result.stdout;
}
