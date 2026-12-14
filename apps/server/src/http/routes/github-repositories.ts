import { execFile } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { z } from "@hono/zod-openapi";
import {
  type GithubCloneResponse,
  type GithubRepositoriesResponse,
  NakamaApiError,
} from "@nakama/core";
import { getToolExecutionEnv } from "../../lib/ensure-process-path";
import { requireActiveOrgIdFromContext } from "../org-guards";
import { json, readJson } from "../shared";
import type { HonoApp } from "../types";

const GH_TIMEOUT_MS = 15_000;

// 100 repositories fit well under this; a larger reply is not ours to parse.
const GH_MAX_OUTPUT_BYTES = 2 * 1024 * 1024;

// `gh` exits with 4 when it has no login.
const GH_AUTH_EXIT_CODE = 4;

// A large repository can take minutes; past this the clone is stopped.
const GIT_CLONE_TIMEOUT_MS = 10 * 60_000;

// `git clone` prints progress to stderr; keep enough to log a failure.
const GIT_MAX_OUTPUT_BYTES = 1024 * 1024;

const CLONE_BODY_MAX_BYTES = 4096;

// The folder the web app names `~/code`.
const PROJECTS_DIR_NAME = "code";

// Only GitHub, in the HTTPS and SSH forms `gh` and github.com hand out.
const GITHUB_CLONE_URL =
  /^(?:https:\/\/github\.com\/|git@github\.com:)[A-Za-z0-9-]+\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/;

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

function runGh(args: string[]) {
  return new Promise<
    | { kind: "ok"; stdout: string }
    | { kind: "missing" }
    | { kind: "signed-out" }
  >((resolve, reject) => {
    execFile(
      "gh",
      args,
      {
        env: getToolExecutionEnv(),
        maxBuffer: GH_MAX_OUTPUT_BYTES,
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
        } else if (code === GH_AUTH_EXIT_CODE) {
          resolve({ kind: "signed-out" });
        } else {
          // The raw `gh` text can name accounts and scopes: log it, do not send it.
          console.error("[github-repositories] gh failed", {
            code,
            killed: error.killed,
            stderr: stderr.slice(0, 500),
          });
          reject(
            new NakamaApiError(
              error.killed
                ? "GitHub CLI took too long to answer."
                : "GitHub CLI could not list repositories.",
              error.killed ? 504 : 502
            )
          );
        }
      }
    );
  });
}

function gitClone(url: string, target: string, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    execFile(
      "git",
      ["clone", "--", url, target],
      {
        // A private repository with no saved login must fail, not wait for a password.
        env: { ...getToolExecutionEnv(), GIT_TERMINAL_PROMPT: "0" },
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

    const result = await runGh([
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
    ]);

    if (result.kind !== "ok") {
      return json<GithubRepositoriesResponse>({
        repositories: [],
        status: result.kind,
      });
    }

    let payload: unknown;

    try {
      payload = JSON.parse(result.stdout);
    } catch {
      throw new NakamaApiError("GitHub CLI sent a reply we cannot read.", 502);
    }

    const parsed = repositoriesSchema.safeParse(payload);

    if (!parsed.success) {
      throw new NakamaApiError("GitHub CLI sent a reply we cannot read.", 502);
    }

    return json<GithubRepositoriesResponse>({
      repositories: parsed.data.map((repository) => ({
        cloneUrl: repository.clone_url,
        description: repository.description,
        fullName: repository.full_name,
        isPrivate: repository.private,
        pushedAt: repository.pushed_at,
      })),
      status: "ready",
    });
  });

  // Clones into the user's home folder as the user of this computer, so only
  // the desktop app serves it.
  app.post("/v1/code/github/clone", async (c) => {
    requireActiveOrgIdFromContext(c);

    if (process.env.NAKAMA_DESKTOP !== "1") {
      throw new NakamaApiError("Not found", 404);
    }

    const body = await readJson(
      c.req.raw,
      cloneRequestSchema,
      CLONE_BODY_MAX_BYTES
    );

    const url = body.url.trim();
    const name = GITHUB_CLONE_URL.exec(url)?.[1];

    if (!name || name === "." || name === "..") {
      throw new NakamaApiError("Paste a GitHub repository URL.", 400);
    }

    // Same home lookup as the bash tool: `HOME` first, as the shell sees it.
    const home = process.env.HOME ? path.resolve(process.env.HOME) : homedir();
    const projectsDir = path.join(home, PROJECTS_DIR_NAME);
    const target = path.join(projectsDir, name);
    const shownPath = `~/${PROJECTS_DIR_NAME}/${name}`;

    await mkdir(projectsDir, { recursive: true });

    // Making the folder first claims it, so a failed clone only removes our own.
    try {
      await mkdir(target);
    } catch (error) {
      // SAFETY: fs/promises rejects with an errno error that carries `code`.
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        throw new NakamaApiError(`${shownPath} already exists.`, 409);
      }

      throw error;
    }

    try {
      await gitClone(url, target, c.req.raw.signal);
    } catch (error) {
      await rm(target, { force: true, recursive: true });
      throw error;
    }

    return json<GithubCloneResponse>({ path: shownPath }, 201);
  });
}
