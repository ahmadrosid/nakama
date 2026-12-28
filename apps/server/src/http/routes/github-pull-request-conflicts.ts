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

  const fetchBranch = (from: string, branch: string, side: "base" | "head") =>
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
        "fetch",
        "--quiet",
        "--no-tags",
        "--no-write-fetch-head",
        `https://github.com/${from}.git`,
        `+refs/heads/${branch}:refs/nakama/${side}`,
      ],
      false,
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

    const fetched = await Promise.allSettled([
      fetchBranch(repository, base, "base"),
      fetchBranch(headRepository, head, "head"),
    ]);

    const failure = fetched.find((result) => result.status === "rejected");

    if (failure) {
      throw failure.reason;
    }

    const merged = await git(
      directory,
      [
        gitDir,
        "merge-tree",
        "--write-tree",
        "--name-only",
        "refs/nakama/base",
        "refs/nakama/head",
      ],
      true,
      options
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
