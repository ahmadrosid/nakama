import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  type CodePullRequestConflictsResponse,
  NakamaApiError,
} from "@nakama/core";
import { git } from "../../services/code-git";
import { requireActiveOrgIdFromContext } from "../org-guards";
import { json } from "../shared";
import type { HonoApp } from "../types";
import {
  compareQuery,
  projectRepositories,
} from "./github-pull-request-compare";
import { requireCodeRoutes } from "./github-pull-requests";

const CONFLICTS_TIMEOUT_MS = 20_000;

async function readConflicts({
  base,
  folder,
  head,
  headRepository,
  repository,
  signal,
}: {
  base: string;
  folder: string;
  head: string;
  headRepository: string;
  repository: string;
  signal: AbortSignal;
}) {
  const deadline = AbortSignal.any([
    signal,
    AbortSignal.timeout(CONFLICTS_TIMEOUT_MS),
  ]);

  const options = {
    failure: "Could not check for conflicts.",
    signal: deadline,
  };

  const directory = await mkdtemp(path.join(tmpdir(), "nakama-conflicts-"));
  const gitDir = `--git-dir=${directory}`;

  const sources =
    repository === headRepository
      ? [{ from: repository, refs: { base, head } }]
      : [
          { from: repository, refs: { base } },
          { from: headRepository, refs: { head } },
        ];

  // `merge-tree` reads the file contents that a filtered fetch left out from
  // these remotes, so it needs the same settings as the fetch.
  const promisors = sources.flatMap(({ from }, index) => [
    "-c",
    `remote.nakama-${index}.url=https://github.com/${from}.git`,
    "-c",
    `remote.nakama-${index}.promisor=true`,
    "-c",
    `remote.nakama-${index}.partialCloneFilter=blob:none`,
  ]);

  const run = (args: string[], filtered: boolean, allowExitOne = false) =>
    git(
      directory,
      [
        gitDir,
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "gc.auto=0",
        "-c",
        "maintenance.auto=false",
        "-c",
        "credential.helper=",
        "-c",
        "credential.helper=!gh auth git-credential",
        ...(filtered ? promisors : []),
        ...args,
      ],
      allowExitOne,
      options
    );

  try {
    const project = await git(
      folder,
      [
        "rev-parse",
        "--path-format=absolute",
        "--is-shallow-repository",
        "--git-path",
        "objects",
      ],
      false,
      options
    );

    const [shallow, objects] = project.split(/\r?\n/);

    const partial = await git(
      folder,
      [
        "config",
        "--get-regexp",
        "^(extensions\\.partialclone|remote\\..*\\.promisor)$",
      ],
      true,
      options
    );

    const filtered = shallow !== "false" || partial !== "";

    await git(
      directory,
      ["init", "--quiet", "--bare", "--template=", directory],
      false,
      options
    );

    if (shallow === "false") {
      await writeFile(
        path.join(directory, "objects", "info", "alternates"),
        `${objects}\n`
      );
    }

    // One at a time, so the second does not download the shared history again.
    for (const [index, { from, refs }] of sources.entries()) {
      await run(
        [
          "fetch",
          "--quiet",
          "--no-tags",
          "--no-write-fetch-head",
          ...(filtered
            ? ["--filter=blob:none", `nakama-${index}`]
            : [`https://github.com/${from}.git`]),
          ...Object.entries(refs).map(
            ([side, branch]) => `+refs/heads/${branch}:refs/nakama/${side}`
          ),
        ],
        filtered
      );
    }

    const merged = await run(
      [
        "merge-tree",
        "--write-tree",
        "--name-only",
        "refs/nakama/base",
        "refs/nakama/head",
      ],
      filtered,
      true
    );

    const [tree, ...details] = merged.trim().split(/\r?\n/);

    if (!tree) {
      throw new NakamaApiError(options.failure, 502);
    }

    return details.length > 0;
  } catch (error) {
    if (signal.aborted) {
      throw new NakamaApiError("The client closed the request.", 400);
    }

    throw error;
  } finally {
    await rm(directory, {
      force: true,
      maxRetries: 5,
      recursive: true,
      retryDelay: 200,
    }).catch((error) =>
      console.error(
        "[github-pull-request-conflicts] could not remove a temporary folder",
        error
      )
    );
  }
}

export function registerGithubPullRequestConflictRoutes(app: HonoApp): void {
  app.get("/v1/code/github/pull-request-conflicts", async (c) => {
    requireActiveOrgIdFromContext(c);
    requireCodeRoutes();

    const query = compareQuery.safeParse(c.req.query()).data;

    if (!query) {
      throw new NakamaApiError("The branch name is not valid.", 400);
    }

    const { repository, headRepository } = await projectRepositories(
      query.path
    );

    if (!(repository && headRepository)) {
      throw new NakamaApiError("This project has no GitHub remote.", 409);
    }

    return json<CodePullRequestConflictsResponse>({
      conflicts: await readConflicts({
        base: query.base,
        folder: query.path,
        head: query.head,
        headRepository,
        repository,
        signal: c.req.raw.signal,
      }),
    });
  });
}
