import { z } from "@hono/zod-openapi";
import {
  type CodePullRequestCompareResponse,
  NakamaApiError,
} from "@nakama/core";
import { requireActiveOrgIdFromContext } from "../org-guards";
import { json } from "../shared";
import type { HonoApp } from "../types";
import {
  BODY_MAX_CHARS,
  EMPTY_BLOB_SHA,
  PATCH_MAX_CHARS,
  UNREADABLE,
} from "./github-pull-request-detail-queries";
import { pathSchema } from "./github-pull-request-detail-schemas";
import {
  readProjectRepository,
  requireCodeRoutes,
} from "./github-pull-requests";
import {
  findGh,
  GH_MAX_OUTPUT_BYTES,
  parseGhJson,
  readRemoteRepository,
  runGh,
} from "./github-repositories";

export const branchName = z
  .string()
  .min(1)
  .max(1024)
  .refine(
    (name) =>
      name !== "HEAD" &&
      !name.startsWith("-") &&
      !name.endsWith(".") &&
      !name.includes("..") &&
      !name.includes("@{") &&
      !Array.from(name).some(
        (char) =>
          char.charCodeAt(0) <= 32 ||
          char.charCodeAt(0) === 127 ||
          "~^:?*[\\".includes(char)
      ) &&
      name
        .split("/")
        .every(
          (part) => part && !part.startsWith(".") && !part.endsWith(".lock")
        )
  );

export const compareQuery = z.object({
  base: branchName,
  head: branchName,
  path: pathSchema,
});

const COMPARE_MAX_BYTES = 1900 * 1024;

const COMPARE_PATCH_MAX_BYTES = 1024 * 1024;

const compareFilter = `
def bytes: tojson | utf8bytelength;
(if .total_commits == 1 then 4096 else 256 end) as $titleMax |
(.commits[:100] | map({
  author: ((.author.login // .commit.author.name // "ghost")[:100]),
  login: (.author.login // null),
  date: ((.commit.author.date // "")[:40]),
  sha: .sha[:64],
  title: (((.commit.message | split("\\n")[0]) // "")[:$titleMax])
})) as $commits |
(.files // []) as $files |
(.ahead_by // .total_commits) as $commitCount |
(.behind_by // 0) as $behindBy |
(.permalink_url // "") as $version |
reduce ($files[:300][]) as $file (
  {files: [], left: (${COMPARE_MAX_BYTES} - ($commits | bytes)), patchLeft: ${COMPARE_PATCH_MAX_BYTES}};
  ($file | {
    additions, deletions, status, path: .filename,
    previousPath: .previous_filename,
    empty: (.sha == "${EMPTY_BLOB_SHA}"), patch: null, cut: false
  }) as $entry |
  ($file.patch // "" | .[:${PATCH_MAX_CHARS}]) as $patch |
  (if $patch == "" then 0 else ($patch | bytes) end) as $patchBytes |
  (if $patchBytes > .patchLeft then 0 else .patchLeft - $patchBytes end) as $remaining |
  ($entry + {
    patch: (if $patchBytes > 0 and $patchBytes <= .patchLeft then $patch else null end),
    cut: (($file.patch // "" | length) > ($patch | length)
      or $patchBytes > .patchLeft or ($patch == "" and ($entry.additions + $entry.deletions) > 0))
  }) as $bounded |
  (($bounded | bytes) + 1) as $size |
  if $size > .left then .left = 0
  else .files += [$bounded] | .left -= $size | .patchLeft = $remaining
  end
) |
{behindBy: $behindBy, commitCount: $commitCount, commits: $commits, files, filesMissing: (($files | length) >= 300 or (.files | length) < ($files | length)), version: $version} | tojson
`;

const compareReply = z.object({
  behindBy: z.number().int().nonnegative(),
  commitCount: z.number().int().nonnegative(),
  commits: z.array(
    z.object({
      author: z.string(),
      date: z.string(),
      login: z.string().nullable(),
      sha: z.string(),
      title: z.string(),
    })
  ),
  files: z.array(
    z.object({
      additions: z.number(),
      cut: z.boolean(),
      deletions: z.number(),
      empty: z.boolean(),
      patch: z.string().nullable(),
      path: z.string(),
      previousPath: z.string().nullable(),
      status: z.string(),
    })
  ),
  filesMissing: z.boolean(),
  version: z.string(),
});

const existingReply = z.object({
  existing: z
    .object({
      assignees: z.array(z.string()),
      body: z.string().nullable(),
      labels: z.array(z.string()),
      number: z.number().int().positive(),
      reviewers: z.array(z.string()),
      title: z.string(),
    })
    .nullable(),
  hasRows: z.boolean(),
});

export const githubError = z.object({
  errors: z
    .array(
      z.object({ message: z.string().optional(), type: z.string().optional() })
    )
    .optional(),
  message: z.string().optional(),
  status: z.coerce.number().optional(),
});

export function checkRateLimit(stdout: string) {
  const failure = parseGhJson(stdout, githubError);

  if (
    failure?.status === 429 ||
    /rate limit/i.test(failure?.message ?? "") ||
    failure?.errors?.some(
      ({ message, type }) =>
        type === "RATE_LIMITED" || /rate limit/i.test(message ?? "")
    )
  ) {
    throw new NakamaApiError(
      "GitHub's rate limit was reached. Try again later.",
      429
    );
  }
}

const repositoryName = z.object({
  full_name: z
    .string()
    .regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/)
    .max(200),
});

export async function currentRepository(
  repository: string,
  signal?: AbortSignal
) {
  return runGh(
    ["api", `repos/${repository}`, "--jq", "{full_name}"],
    "GitHub CLI could not read the head repository.",
    signal
  );
}

export function canonicalName(stdout: string) {
  const name = parseGhJson(stdout, repositoryName)?.full_name.toLowerCase();

  if (!name) {
    throw new NakamaApiError(UNREADABLE, 502);
  }

  return name;
}

export async function projectRepositories(path: string) {
  const repository = await readProjectRepository(path);

  const headRepository = repository
    ? ((await readRemoteRepository(path, ["origin"])) ?? repository)
    : null;

  return { headRepository, repository };
}

export function registerGithubPullRequestCompareRoutes(app: HonoApp): void {
  app.get("/v1/code/github/pull-request-compare", async (c) => {
    requireActiveOrgIdFromContext(c);
    requireCodeRoutes();

    const query = compareQuery.safeParse(c.req.query()).data;

    if (!query) {
      throw new NakamaApiError("The branch name is not valid.", 400);
    }

    const { repository, headRepository } = await projectRepositories(
      query.path
    );

    const empty = (
      status: CodePullRequestCompareResponse["status"],
      missingBranch?: "base" | "head"
    ) =>
      json<CodePullRequestCompareResponse>({
        behindBy: 0,
        commitCount: 0,
        commits: [],
        existing: null,
        files: [],
        filesMissing: false,
        ghPath: status === "signed-out" ? (findGh() ?? undefined) : undefined,
        missingBranch,
        status,
        url: null,
        version: "",
      });

    if (!(repository && headRepository)) {
      return empty("no-remote");
    }

    const { base, head } = query;
    const { signal } = c.req.raw;

    const compareAt = (headRepo: string) =>
      runGh(
        [
          "api",
          `repos/${repository}/compare/${encodeURIComponent(base)}...${encodeURIComponent(`${headRepo.replace("/", ":")}:${head}`)}?per_page=100`,
          "--jq",
          compareFilter,
        ],
        "GitHub CLI could not compare these branches.",
        signal
      );

    const openAt = (headRepo: string) => {
      const [owner] = headRepo.split("/");

      const params = new URLSearchParams({
        base,
        head: `${owner}:${head}`,
        state: "open",
      });

      return runGh(
        [
          "api",
          `repos/${repository}/pulls?${params}`,
          "--jq",
          `{hasRows: (length > 0), existing: (map(select((.head.repo.full_name // "" | ascii_downcase) == ${JSON.stringify(headRepo)}))[0] | if . then {
            assignees: [.assignees[]?.login], labels: [.labels[]?.name],
            body: (.body // "" | if length <= ${BODY_MAX_CHARS * 2} then . else null end),
            number, reviewers: [.requested_reviewers[]?.login], title
          } else null end)}`,
        ],
        "GitHub CLI could not check for an open pull request.",
        signal
      );
    };

    let [comparison, pulls] = await Promise.all([
      compareAt(headRepository),
      openAt(headRepository),
    ]);

    let canonicalHead = headRepository;

    const initialPulls =
      pulls.kind === "ok" ? parseGhJson(pulls.stdout, existingReply) : null;

    const compareNotFound =
      comparison.kind === "failed" &&
      parseGhJson(comparison.stdout, githubError)?.status === 404;

    if (compareNotFound || (initialPulls?.hasRows && !initialPulls.existing)) {
      const resolved = await currentRepository(headRepository, signal);

      if (resolved.kind === "missing" || resolved.kind === "signed-out") {
        return empty(resolved.kind);
      }

      if (resolved.kind === "failed") {
        checkRateLimit(resolved.stdout);
        const failure = parseGhJson(resolved.stdout, githubError);

        if (failure?.status === 403 || failure?.status === 404) {
          return empty("no-access");
        }

        throw resolved.error;
      }

      canonicalHead = canonicalName(resolved.stdout);

      if (canonicalHead !== headRepository) {
        const ownerChanged =
          canonicalHead.split("/")[0] !== headRepository.split("/")[0];

        [comparison, pulls] = await Promise.all([
          compareNotFound || ownerChanged
            ? compareAt(canonicalHead)
            : comparison,
          ownerChanged || initialPulls?.hasRows ? openAt(canonicalHead) : pulls,
        ]);
      }
    }

    for (const result of [pulls, comparison]) {
      if (result.kind === "missing" || result.kind === "signed-out") {
        return empty(result.kind);
      }

      if (result.kind === "failed") {
        checkRateLimit(result.stdout);

        const failure = parseGhJson(result.stdout, githubError);

        if (
          result === comparison &&
          /no common (?:ancestor|history)/i.test(failure?.message ?? "")
        ) {
          return empty("no-common-history");
        }

        if (
          failure?.status === 403 ||
          (result === pulls && failure?.status === 404)
        ) {
          return empty("no-access");
        }

        if (result === comparison && failure?.status === 404) {
          const branches = await Promise.all([
            runGh(
              [
                "api",
                `repos/${repository}/branches/${encodeURIComponent(base)}`,
                "--jq",
                "{name}",
              ],
              "GitHub CLI could not read the base branch.",
              signal
            ),
            runGh(
              [
                "api",
                `repos/${canonicalHead}/branches/${encodeURIComponent(head)}`,
                "--jq",
                "{name}",
              ],
              "GitHub CLI could not read the head branch.",
              signal
            ),
          ]);

          for (const [index, branch] of branches.entries()) {
            if (branch.kind === "missing" || branch.kind === "signed-out") {
              return empty(branch.kind);
            }

            if (branch.kind === "failed") {
              checkRateLimit(branch.stdout);

              if (parseGhJson(branch.stdout, githubError)?.status === 404) {
                return empty("not-found", index === 0 ? "base" : "head");
              }

              throw branch.error;
            }
          }
        }

        throw result.error;
      }
    }

    const compared =
      comparison.kind === "ok"
        ? parseGhJson(comparison.stdout, compareReply)
        : null;

    const open =
      pulls.kind === "ok" ? parseGhJson(pulls.stdout, existingReply) : null;

    if (!(compared && open)) {
      throw new NakamaApiError(UNREADABLE, 502);
    }

    const reply: CodePullRequestCompareResponse = {
      ...compared,
      existing: open.existing,
      status: "ready",
      url: `https://github.com/${repository}/compare/${encodeURIComponent(base)}...${canonicalHead.replace("/", ":")}:${encodeURIComponent(head)}`,
    };

    if (
      reply.existing?.body &&
      Buffer.byteLength(JSON.stringify(reply)) >= GH_MAX_OUTPUT_BYTES
    ) {
      reply.existing.body = null;
    }

    return json(reply);
  });
}
