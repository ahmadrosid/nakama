import { z } from "@hono/zod-openapi";
import {
  type CodeSessionPullRequestState,
  type CodeSessionPullRequestsResponse,
  NakamaApiError,
} from "@nakama/core";
import { parseGhJson, runGh } from "./github-repositories";

const pullRequestStatesSchema = z.object({
  data: z.record(
    z.string(),
    z
      .object({
        commits: z.object({
          nodes: z.array(
            z.object({
              commit: z.object({
                statusCheckRollup: z.object({ state: z.string() }).nullable(),
              }),
            })
          ),
        }),
        state: z.enum(["CLOSED", "MERGED", "OPEN"]),
      })
      .nullable()
  ),
});

/** Reads every link in one GitHub request, whatever repository it is in. */
export async function readPullRequestStates(
  urls: string[],
  signal: AbortSignal
): Promise<CodeSessionPullRequestsResponse["states"]> {
  if (urls.length === 0) {
    return {};
  }

  const variables = urls.map((_, index) => `$u${index}: URI!`).join(", ");

  const fields = urls
    .map((_, index) => `p${index}: resource(url: $u${index}) { ...state }`)
    .join("\n");

  const result = await runGh(
    [
      "api",
      "graphql",
      "-f",
      `query=query(${variables}) {
${fields}
}
fragment state on PullRequest {
  state
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
}`,
      ...urls.flatMap((url, index) => ["-f", `u${index}=${url}`]),
    ],
    "GitHub CLI could not read the pull requests.",
    signal
  );

  // The pull requests page asks the person to install `gh` or sign in.
  if (result.kind === "missing" || result.kind === "signed-out") {
    return {};
  }

  // One link GitHub refuses fails the command, but the others are in its reply.
  const data = parseGhJson(result.stdout, pullRequestStatesSchema)?.data;

  if (!data) {
    throw result.kind === "failed"
      ? result.error
      : new NakamaApiError("GitHub CLI sent a reply we cannot read.", 502);
  }

  const states: Record<string, CodeSessionPullRequestState> = {};

  for (const [index, url] of urls.entries()) {
    const pullRequest = data[`p${index}`];

    if (!pullRequest) {
      continue;
    }

    const checks = pullRequest.commits.nodes[0]?.commit.statusCheckRollup;

    if (pullRequest.state === "MERGED") {
      states[url] = "merged";
    } else if (pullRequest.state === "CLOSED") {
      states[url] = "closed";
    } else {
      states[url] =
        checks?.state === "FAILURE" || checks?.state === "ERROR"
          ? "failing"
          : "open";
    }
  }

  return states;
}
