import { execFile } from "node:child_process";
import { mkdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { z } from "@hono/zod-openapi";
import {
  type CodeProjectResponse,
  type GithubAccountResponse,
  type GithubRepositoriesResponse,
  NakamaApiError,
} from "@nakama/core";
import { getPathKey, getToolExecutionEnv } from "../../lib/ensure-process-path";
import {
  requireActiveOrgIdFromContext,
  requireOrgAdminFromContext,
} from "../org-guards";
import { json, readJson } from "../shared";
import type { HonoApp } from "../types";
import {
  addStoredProject,
  homeDir,
  PROJECTS_DIR_NAME,
  REQUEST_BODY_MAX_BYTES,
  shownPath,
  toCodeProject,
} from "./code-projects";

export { findSavedCodeProject, readStoredProjects } from "./code-projects";

const GH_TIMEOUT_MS = 15_000;

// 100 repositories fit well under this; a larger reply is not ours to parse.
const GH_MAX_OUTPUT_BYTES = 2 * 1024 * 1024;

// `gh` exits with 4 when it has no login.
const GH_AUTH_EXIT_CODE = 4;

// A large repository can take minutes; past this the clone is stopped.
const GIT_CLONE_TIMEOUT_MS = 10 * 60_000;

// `git clone` prints progress to stderr; keep enough to log a failure.
const GIT_MAX_OUTPUT_BYTES = 1024 * 1024;

// Only GitHub, in the HTTPS and SSH forms `gh` and github.com hand out.
// Groups: owner, repository.
const GITHUB_CLONE_URL =
  /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/;

const cloneRequestSchema = z.object({ url: z.string().max(500) });

const repositoriesSchema = z.array(
  z.object({
    clone_url: z.string(),
    description: z.string().nullable(),
    full_name: z.string(),
    private: z.boolean(),
    pushed_at: z.string().nullable(),
  })
);

/** Where `gh` is on the PATH that `runGh` uses, or null when it is not found. */
export function findGh() {
  return Bun.which("gh", { PATH: getToolExecutionEnv()[getPathKey()] ?? "" });
}

/** `failure` is the message a member sees when `gh` fails for another reason. */
export function runGh(
  args: string[],
  failure: string,
  signal?: AbortSignal,
  input?: string
) {
  return new Promise<
    | { kind: "ok"; stdout: string }
    | { error: NakamaApiError; kind: "failed"; stdout: string }
    | { kind: "missing" }
    | { kind: "signed-out" }
  >((resolve, reject) => {
    const child = execFile(
      "gh",
      args,
      {
        env: getToolExecutionEnv(),
        maxBuffer: GH_MAX_OUTPUT_BYTES,
        signal,
        timeout: GH_TIMEOUT_MS,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ kind: "ok", stdout });

          return;
        }

        // SAFETY: execFile sets `code` to the exit code, or to an errno name.
        const { code } = error as { code?: number | string };

        if (code === "ENOENT") {
          resolve({ kind: "missing" });
        } else if (signal?.aborted) {
          reject(new NakamaApiError("The client closed the request.", 400));
        } else if (
          code === GH_AUTH_EXIT_CODE ||
          // A revoked or expired token: `gh api` exits 1 with HTTP 401.
          stderr.includes("HTTP 401")
        ) {
          resolve({ kind: "signed-out" });
        } else {
          // The raw `gh` text can name accounts and scopes: log it, do not send it.
          console.error("[github-repositories] gh failed", {
            code,
            killed: error.killed,
            stderr: stderr.slice(0, 500),
          });
          resolve({
            error: new NakamaApiError(
              error.killed ? "GitHub CLI took too long to answer." : failure,
              error.killed ? 504 : 502
            ),
            kind: "failed",
            stdout,
          });
        }
      }
    );

    if (input !== undefined) {
      child.stdin?.on("error", (error) =>
        console.error("[github-repositories] gh closed its input", error)
      );
      child.stdin?.end(input);
    }
  });
}

function gitClone(url: string, target: string, signal: AbortSignal) {
  const env = getToolExecutionEnv();

  return new Promise<void>((resolve, reject) => {
    execFile(
      "git",
      ["clone", "--", url, target],
      {
        // A private repository with no saved login must fail, not wait for a
        // password. BatchMode stops ssh from asking about a new host key or a
        // key passphrase.
        env: {
          ...env,
          // Added to the user's own ssh command, if any, so its key and agent stay.
          GIT_SSH_COMMAND: `${env.GIT_SSH_COMMAND || "ssh"} -o BatchMode=yes`,
          GIT_TERMINAL_PROMPT: "0",
        },
        maxBuffer: GIT_MAX_OUTPUT_BYTES,
        signal,
        timeout: GIT_CLONE_TIMEOUT_MS,
        windowsHide: true,
      },
      (error, _stdout, stderr) => {
        if (!error) {
          resolve();

          return;
        }

        // SAFETY: execFile sets `code` to the exit code, or to an errno name.
        const { code } = error as { code?: number | string };

        if (code === "ENOENT") {
          reject(new NakamaApiError("Git is not installed.", 502));
        } else if (signal.aborted) {
          reject(new NakamaApiError("The client closed the request.", 400));
        } else {
          // The raw `git` text can name hosts and accounts: log it, do not send it.
          console.error("[github-clone] git failed", {
            code,
            killed: error.killed,
            stderr: stderr.slice(-500),
          });
          reject(
            new NakamaApiError(
              error.killed
                ? "Git took too long to clone the repository."
                : "Git could not clone the repository. Check that you can reach it.",
              error.killed ? 504 : 502
            )
          );
        }
      }
    );
  });
}

async function readGitConfig(folder: string) {
  const dotGit = path.join(folder, ".git");

  if ((await stat(dotGit)).isDirectory()) {
    return readFile(path.join(dotGit, "config"), "utf8");
  }

  const link = /^gitdir:\s*(.+)$/m.exec(await readFile(dotGit, "utf8"))?.[1];

  if (!link) {
    return "";
  }

  const gitDir = path.resolve(folder, link.trim());
  let commonDir = ".";

  try {
    commonDir = (await readFile(path.join(gitDir, "commondir"), "utf8")).trim();
  } catch (error) {
    if (
      !(error instanceof Error && "code" in error && error.code === "ENOENT")
    ) {
      throw error;
    }
  }

  return readFile(path.resolve(gitDir, commonDir, "config"), "utf8");
}

export async function readRemoteRepository(folder: string, remotes: string[]) {
  try {
    const config = await readGitConfig(folder);

    for (const remote of remotes) {
      const url = new RegExp(
        `\\[remote "${remote}"\\][^[]*?\\burl\\s*=\\s*(\\S+)`
      ).exec(config)?.[1];

      const match = url ? GITHUB_CLONE_URL.exec(url) : null;

      if (match) {
        return `${match[1]}/${match[2]}`.toLowerCase();
      }
    }

    return null;
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      (error.code === "ENOENT" || error.code === "ENOTDIR")
    ) {
      return null;
    }

    throw error;
  }
}

export function parseGhJson<T>(stdout: string, schema: z.ZodType<T>): T | null {
  try {
    return schema.safeParse(JSON.parse(stdout)).data ?? null;
  } catch {
    return null;
  }
}

/**
 * Lists the repositories the signed-in `gh` account can reach. It runs `gh` as
 * the user of this computer, so only the desktop app serves it: any other
 * install would show the server operator's repositories to every member.
 */
export function registerGithubRepositoryRoutes(app: HonoApp): void {
  app.get("/v1/code/github/repositories", async (c) => {
    requireActiveOrgIdFromContext(c);

    if (process.env.NAKAMA_DESKTOP !== "1") {
      throw new NakamaApiError("Not found", 404);
    }

    const result = await runGh(
      [
        "api",
        "--method",
        "GET",
        "user/repos",
        "-f",
        "affiliation=owner,collaborator,organization_member",
        "-f",
        "per_page=100",
        "-f",
        "sort=pushed",
      ],
      "GitHub CLI could not list repositories."
    );

    if (result.kind === "failed") {
      throw result.error;
    }

    if (result.kind !== "ok") {
      return json<GithubRepositoriesResponse>({
        repositories: [],
        status: result.kind,
      });
    }

    const repositories = parseGhJson(result.stdout, repositoriesSchema);

    if (!repositories) {
      throw new NakamaApiError("GitHub CLI sent a reply we cannot read.", 502);
    }

    return json<GithubRepositoriesResponse>({
      repositories: repositories.map((repository) => ({
        cloneUrl: repository.clone_url,
        description: repository.description,
        fullName: repository.full_name,
        isPrivate: repository.private,
        pushedAt: repository.pushed_at,
      })),
      status: "ready",
    });
  });

  // The account `gh` uses on this computer, so only the desktop app serves it.
  app.get("/v1/code/github/account", async (c) => {
    requireActiveOrgIdFromContext(c);

    if (process.env.NAKAMA_DESKTOP !== "1") {
      throw new NakamaApiError("Not found", 404);
    }

    const result = await runGh(
      ["api", "user", "--jq", ".login"],
      "GitHub CLI could not read the account."
    );

    if (result.kind === "failed") {
      throw result.error;
    }

    if (result.kind !== "ok") {
      return json<GithubAccountResponse>({ login: null, status: result.kind });
    }

    const login = result.stdout.trim();

    // A GitHub login is at most 39 letters, digits and hyphens.
    if (!/^[A-Za-z0-9-]{1,39}$/.test(login)) {
      throw new NakamaApiError("GitHub CLI sent a reply we cannot read.", 502);
    }

    return json<GithubAccountResponse>({ login, status: "ready" });
  });

  // Clones into the user's home folder as the user of this computer, so only
  // the desktop app serves it. A folder that already holds the same GitHub
  // repository is added as it is.
  app.post("/v1/code/github/clone", async (c) => {
    requireOrgAdminFromContext(c);

    if (process.env.NAKAMA_DESKTOP !== "1") {
      throw new NakamaApiError("Not found", 404);
    }

    const body = await readJson(
      c.req.raw,
      cloneRequestSchema,
      REQUEST_BODY_MAX_BYTES
    );

    const url = body.url.trim();
    const match = GITHUB_CLONE_URL.exec(url);
    const owner = match?.[1];
    const name = match?.[2];

    if (!(owner && name) || name === "." || name === "..") {
      throw new NakamaApiError("Paste a GitHub repository URL.", 400);
    }

    const projectsDir = path.join(homeDir(), PROJECTS_DIR_NAME);
    const target = path.join(projectsDir, name);
    const project = { name, path: target };

    await mkdir(projectsDir, { recursive: true });

    // Making the folder first claims it, so a failed clone only removes our own.
    try {
      await mkdir(target);
    } catch (error) {
      if (
        !(error instanceof Error && "code" in error && error.code === "EEXIST")
      ) {
        throw error;
      }

      if (
        (await readRemoteRepository(target, ["origin"])) !==
        `${owner}/${name}`.toLowerCase()
      ) {
        throw new NakamaApiError(`${shownPath(target)} already exists.`, 409);
      }

      await addStoredProject(project);

      return json<CodeProjectResponse>({
        project: await toCodeProject(project),
      });
    }

    try {
      await gitClone(url, target, c.req.raw.signal);
    } catch (error) {
      await rm(target, { force: true, recursive: true });
      throw error;
    }

    await addStoredProject(project);

    return json<CodeProjectResponse>(
      { project: await toCodeProject(project) },
      201
    );
  });
}
