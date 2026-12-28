import { z } from "@hono/zod-openapi";
import {
  CODE_PULL_REQUEST_ASSIGNEE_LIMIT,
  CODE_PULL_REQUEST_LABEL_LIMIT,
  CODE_PULL_REQUEST_REPOSITORY_CHANGED,
  CODE_PULL_REQUEST_REVIEWER_LIMIT,
  type CodePullRequestBranchesResponse,
  type CreateCodePullRequestResponse,
  NakamaApiError,
} from "@nakama/core";
import {
  requireActiveOrgIdFromContext,
  requireOrgAdminFromContext,
} from "../org-guards";
import { errorResponse, json, readJson } from "../shared";
import type { HonoApp } from "../types";
import { createIssueSchema } from "./github-issue-schemas";
import { apiCall, graphqlArgs } from "./github-pull-request-actions";
import {
  branchName,
  canonicalName,
  checkRateLimit,
  currentRepository,
  githubError,
  projectRepositories,
} from "./github-pull-request-compare";
import {
  ACTION_MAX_BYTES,
  UNREADABLE,
} from "./github-pull-request-detail-queries";
import { loginSchema, pathSchema } from "./github-pull-request-detail-schemas";
import { requireCodeRoutes } from "./github-pull-requests";
import { findGh, parseGhJson, runGh } from "./github-repositories";

const BRANCHES_QUERY = `
query($owner: String!, $name: String!, $headOwner: String!, $headName: String!, $search: String!) {
  viewer { login }
  base: repository(owner: $owner, name: $name) {
    defaultBranchRef { name }
    pullRequestTemplates { filename body }
    ...branches
  }
  head: repository(owner: $headOwner, name: $headName) { ...branches }
}
fragment branches on Repository {
  viewerPermission
  refs(first: 100, refPrefix: "refs/heads/", query: $search) {
    totalCount
    nodes { name target { ... on Commit { committedDate } } }
  }
}`;

const branchesQuery = z.object({
  path: pathSchema,
  search: z.string().max(256).default(""),
});

const branchRepository = z.object({
  refs: z
    .object({
      nodes: z.array(
        z.object({
          name: z.string(),
          target: z.object({ committedDate: z.string() }),
        })
      ),
      totalCount: z.number(),
    })
    .nullable(),
  viewerPermission: z.string().nullable(),
});

const branchesReply = z.object({
  data: z.object({
    base: branchRepository
      .extend({
        defaultBranchRef: z.object({ name: z.string() }).nullable(),
        pullRequestTemplates: z
          .array(
            z.object({
              body: z.string(),
              filename: z.string(),
            })
          )
          .nullish(),
      })
      .nullable(),
    head: branchRepository.nullable(),
    viewer: z.object({ login: z.string() }),
  }),
});

const CREATE_FORBIDDEN =
  "Your GitHub account is not allowed to create this pull request.";

const writePermissions = ["ADMIN", "MAINTAIN", "WRITE"];

const branchErrors = z.object({
  errors: z
    .array(
      z.object({
        path: z.array(z.union([z.string(), z.number()])).optional(),
        type: z.string().optional(),
      })
    )
    .min(1),
});

function createCliError(status: "missing" | "signed-out") {
  return new NakamaApiError(
    status === "missing"
      ? "GitHub CLI is not installed."
      : "GitHub CLI is not signed in.",
    409
  );
}

const createSchema = createIssueSchema.extend({
  assignees: createIssueSchema.shape.assignees.max(
    CODE_PULL_REQUEST_ASSIGNEE_LIMIT
  ),
  base: branchName,
  draft: z.boolean(),
  head: branchName,
  headRepository: z.string().max(200),
  labels: createIssueSchema.shape.labels.max(CODE_PULL_REQUEST_LABEL_LIMIT),
  reviewers: z.array(loginSchema).max(CODE_PULL_REQUEST_REVIEWER_LIMIT),
});

const savedReply = z.object({
  assignees: z.array(z.string()),
  labels: z.array(z.string()),
});

const createdReply = z.object({ number: z.number().int().positive() });

function createValidationMessage(error: z.infer<typeof githubError>) {
  const messages = [
    error.message,
    ...(error.errors ?? []).map(({ message }) => message),
  ].join(" ");

  if (/pull request already exists/i.test(messages)) {
    return "A pull request already exists.";
  }

  if (/no commits between/i.test(messages)) {
    return "There are no new commits on this branch.";
  }

  if (/draft/i.test(messages)) {
    return "This repository does not allow drafts.";
  }

  return "GitHub did not accept this pull request.";
}

function sortedBranches(repository: z.infer<typeof branchRepository>) {
  return (repository.refs?.nodes ?? [])
    .map(({ name, target }) => ({ name, updatedAt: target.committedDate }))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** GitHub sends the first 100 by name, so the newest branch can be hidden. */
function hiddenBranches({ refs }: z.infer<typeof branchRepository>) {
  return refs ? refs.totalCount - refs.nodes.length : 0;
}

/** GitHub redirects the old name of a moved repository, but `gh` cannot resend a body. */
async function resolveName(repository: string) {
  const resolved = await currentRepository(repository);

  if (resolved.kind === "failed") {
    checkRateLimit(resolved.stdout);

    const status = parseGhJson(resolved.stdout, githubError)?.status;

    throw status === 403 || status === 404
      ? new NakamaApiError(CREATE_FORBIDDEN, 403)
      : resolved.error;
  }

  if (resolved.kind !== "ok") {
    throw createCliError(resolved.kind);
  }

  return canonicalName(resolved.stdout);
}

async function saveDetails({ args, input }: ReturnType<typeof apiCall>) {
  try {
    const result = await runGh(
      args,
      "GitHub did not save the pull request details.",
      undefined,
      input
    );

    return result.kind === "ok" ? result.stdout : null;
  } catch (error) {
    console.error(
      "[github-pull-request-create] post-create update failed",
      error
    );

    return null;
  }
}

function isMissing(wanted: string[], saved: string[] = []) {
  const names = new Set(saved.map((name) => name.toLowerCase()));

  return wanted.some((name) => !names.has(name.toLowerCase()));
}

export function registerGithubPullRequestCreateRoutes(app: HonoApp): void {
  app.get("/v1/code/github/pull-request-branches", async (c) => {
    requireActiveOrgIdFromContext(c);
    requireCodeRoutes();

    const query = branchesQuery.safeParse(c.req.query()).data;

    if (!query) {
      throw new NakamaApiError("The branch search is not valid.", 400);
    }

    const { repository, headRepository } = await projectRepositories(
      query.path
    );

    const empty = (status: CodePullRequestBranchesResponse["status"]) =>
      json<CodePullRequestBranchesResponse>({
        bases: [],
        canCreate: false,
        canTriage: false,
        defaultBase: null,
        ghPath: status === "signed-out" ? (findGh() ?? undefined) : undefined,
        headRepository,
        heads: [],
        hiddenBases: 0,
        hiddenHeads: 0,
        repository,
        status,
        template: "",
        viewer: null,
      });

    if (!(repository && headRepository)) {
      return empty("no-remote");
    }

    const [headOwner, headName] = headRepository.split("/");

    const result = await runGh(
      [
        ...graphqlArgs(BRANCHES_QUERY, repository),
        "-f",
        `headOwner=${headOwner}`,
        "-f",
        `headName=${headName}`,
        "-f",
        `search=${query.search}`,
      ],
      "GitHub CLI could not list branches.",
      c.req.raw.signal
    );

    if (result.kind === "missing" || result.kind === "signed-out") {
      return empty(result.kind);
    }

    const data = parseGhJson(result.stdout, branchesReply)?.data;

    if (result.kind === "failed") {
      checkRateLimit(result.stdout);

      const errors = parseGhJson(result.stdout, branchErrors)?.errors;

      if (
        !errors?.every(
          ({ path }) =>
            path?.[0] === "base" && path[1] === "pullRequestTemplates"
        )
      ) {
        if (
          errors?.every(
            ({ type }) => type === "FORBIDDEN" || type === "NOT_FOUND"
          )
        ) {
          return empty("no-access");
        }

        throw result.error;
      }
    }

    if (!data) {
      throw new NakamaApiError(UNREADABLE, 502);
    }

    const { base, head, viewer } = data;

    if (!(base && head)) {
      return empty("no-access");
    }

    const template = base.pullRequestTemplates?.find(({ filename }) =>
      /^(?:(?:\.github|docs)\/)?pull_request_template(?:\.(?:md|txt))?$/i.test(
        filename
      )
    );

    return json<CodePullRequestBranchesResponse>({
      bases: sortedBranches(base),
      canCreate: writePermissions.includes(head.viewerPermission ?? ""),
      canTriage: [...writePermissions, "TRIAGE"].includes(
        base.viewerPermission ?? ""
      ),
      defaultBase: base.defaultBranchRef?.name ?? null,
      headRepository,
      heads: sortedBranches(head),
      hiddenBases: hiddenBranches(base),
      hiddenHeads: hiddenBranches(head),
      repository,
      status: "ready",
      template: template?.body ?? "",
      viewer: viewer.login,
    });
  });

  app.post("/v1/code/github/pull-requests", async (c) => {
    requireOrgAdminFromContext(c);
    requireCodeRoutes();

    const form = await readJson(c.req.raw, createSchema, ACTION_MAX_BYTES);
    const { repository, headRepository } = await projectRepositories(form.path);

    if (
      repository !== form.repository ||
      headRepository !== form.headRepository
    ) {
      return errorResponse(
        "This project now uses another GitHub repository.",
        409,
        { code: CODE_PULL_REQUEST_REPOSITORY_CHANGED }
      );
    }

    c.set("auditResourceId", repository);

    const canonicalBase = await resolveName(repository);

    const canonicalHead =
      headRepository === repository
        ? canonicalBase
        : await resolveName(headRepository);

    const [headOwner, headRepo] = canonicalHead.split("/");
    const pulls = `repos/${canonicalBase}/pulls`;

    const create = apiCall("POST", pulls, {
      base: form.base,
      body: form.body,
      draft: form.draft,
      head: `${headOwner}:${form.head}`,
      head_repo: canonicalHead === canonicalBase ? undefined : headRepo,
      title: form.title,
    });

    const result = await runGh(
      [...create.args, "--jq", "{number}"],
      "GitHub did not create the pull request.",
      undefined,
      create.input
    );

    if (result.kind === "failed") {
      checkRateLimit(result.stdout);

      const error = parseGhJson(result.stdout, githubError);

      if (error?.status === 422) {
        throw new NakamaApiError(createValidationMessage(error), 409);
      }

      if (error?.status === 403 || error?.status === 404) {
        throw new NakamaApiError(CREATE_FORBIDDEN, 403);
      }

      throw result.error;
    }

    if (result.kind !== "ok") {
      throw createCliError(result.kind);
    }

    const created = parseGhJson(result.stdout, createdReply);

    if (!created) {
      throw new NakamaApiError(UNREADABLE, 502);
    }

    const { number } = created;
    c.set("auditResourceId", `${repository}#${number}`);
    const { assignees, labels, reviewers } = form;

    const update = apiCall("PATCH", `repos/${canonicalBase}/issues/${number}`, {
      assignees: assignees.length ? assignees : undefined,
      labels: labels.length ? labels : undefined,
    });

    const [issue, review] = await Promise.all([
      assignees.length || labels.length
        ? saveDetails({
            ...update,
            args: [
              ...update.args,
              "--jq",
              "{assignees: [.assignees[]?.login], labels: [.labels[]?.name]}",
            ],
          })
        : null,
      reviewers.length
        ? saveDetails(
            apiCall("POST", `${pulls}/${number}/requested_reviewers`, {
              reviewers,
            })
          )
        : null,
    ]);

    const saved = issue === null ? null : parseGhJson(issue, savedReply);
    const failed: CreateCodePullRequestResponse["failed"] = [];

    if (isMissing(assignees, saved?.assignees)) {
      failed.push("assignees");
    }

    if (isMissing(labels, saved?.labels)) {
      failed.push("labels");
    }

    if (reviewers.length && review === null) {
      failed.push("reviewers");
    }

    return json<CreateCodePullRequestResponse>({ failed, number });
  });
}
