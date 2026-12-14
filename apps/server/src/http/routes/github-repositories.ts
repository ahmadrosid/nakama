import { execFile } from "node:child_process";
import { z } from "@hono/zod-openapi";
import { type GithubRepositoriesResponse, NakamaApiError } from "@nakama/core";
import { getToolExecutionEnv } from "../../lib/ensure-process-path";
import { requireActiveOrgIdFromContext } from "../org-guards";
import { json } from "../shared";
import type { HonoApp } from "../types";

const GH_TIMEOUT_MS = 15_000;

// 100 repositories fit well under this; a larger reply is not ours to parse.
const GH_MAX_OUTPUT_BYTES = 2 * 1024 * 1024;

// `gh` exits with 4 when it has no login.
const GH_AUTH_EXIT_CODE = 4;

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
}
