import { existsSync } from "node:fs";
import path from "node:path";
import { z } from "@hono/zod-openapi";
import {
  type CodeBranchCommitsResponse,
  type CodeBranchesResponse,
  type CodeLocalBranch,
  NakamaApiError,
} from "@nakama/core";
import type { AgentService } from "../../services/agent-service";
import {
  branchHead,
  changedFiles,
  commitsOnNoBranch,
  currentBranch,
  gitRoot,
  withFolderLock,
} from "../../services/code-folders";
import { git, repoHasHead } from "../../services/code-git";
import type { ServerOptions } from "../context";
import {
  requireActiveOrgIdFromContext,
  requireOrgAdminFromContext,
} from "../org-guards";
import { json, readJson } from "../shared";
import type { HonoApp } from "../types";
import { shownPath } from "./code-projects";
import { requireCodeProject, requireCodeSessionRoot } from "./code-sessions";
import { requireWorktreeFolder } from "./code-worktree-manager";

const MAX_BRANCHES = 200;

const MAX_COMMITS = 50;

const MAX_LISTED_FILES = 50;

const SWITCH_TIMEOUT_MS = 180_000;

const UNFINISHED_GIT_WORK = [
  "MERGE_HEAD",
  "CHERRY_PICK_HEAD",
  "REVERT_HEAD",
  "rebase-merge",
  "rebase-apply",
];

const branchChangeSchema = z.object({
  name: z.string().trim().min(1).max(255),
  projectPath: z.string().min(1).optional(),
  sessionId: z.string().min(1).optional(),
  worktree: z.string().min(1).optional(),
});

const branchCreateSchema = branchChangeSchema.extend({
  base: z.string().min(1).max(255).optional(),
});

function lines(text: string) {
  return text.split(/\r?\n/).filter(Boolean);
}

async function requireBranch(root: string, name: string) {
  const head = await branchHead(root, name);

  if (!head) {
    throw new NakamaApiError("This branch is gone.", 409);
  }

  return head;
}

async function mainBranch(root: string, current: string | null) {
  const remote = (
    await git(
      root,
      ["symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD"],
      true
    )
  )
    .trim()
    .replace(/^origin\//, "");

  for (const name of [remote, "main", "master"]) {
    if (name && (await branchHead(root, name))) {
      return name;
    }
  }

  return current;
}

async function commitsNotInMain(
  root: string,
  main: string | null,
  names: string[]
): Promise<Map<string, number>> {
  if (!main || names.length === 0) {
    return new Map();
  }

  try {
    const counts = await git(root, [
      "for-each-ref",
      `--format=%(refname:lstrip=2)%00%(ahead-behind:refs/heads/${main})`,
      ...names.map((name) => `refs/heads/${name}`),
    ]);

    return new Map(
      lines(counts).map((line) => {
        const [name = "", count = ""] = line.split("\0");

        return [name, Number(count.split(" ")[0])];
      })
    );
  } catch (error) {
    if (error instanceof NakamaApiError && error.status !== 504) {
      return new Map();
    }

    throw error;
  }
}

async function readBranches(root: string): Promise<CodeLocalBranch[]> {
  const refs = await git(root, [
    "for-each-ref",
    "--sort=-committerdate",
    "--format=%(refname:lstrip=2)%00%(objectname)%00%(worktreepath)",
    "refs/heads",
  ]);

  return lines(refs).map((line) => {
    const [name = "", head = "", folder = ""] = line.split("\0");

    return {
      commitsNotInMain: null,
      head,
      name,
      openIn: folder ? path.normalize(folder) : null,
    };
  });
}

async function listBranches(
  agent: AgentService,
  root: string,
  query: string
): Promise<CodeBranchesResponse> {
  const current = await currentBranch(root);
  const main = await mainBranch(root, current);
  const needle = query.toLowerCase();

  const branches = (await readBranches(root))
    .filter((branch) => branch.name.toLowerCase().includes(needle))
    .toSorted((a, b) => Number(b.name === current) - Number(a.name === current))
    .slice(0, MAX_BRANCHES);

  const ahead = await commitsNotInMain(
    root,
    main,
    branches.map((branch) => branch.name)
  );

  const files = await changedFiles(root);

  return {
    branches: branches.map((branch) => ({
      ...branch,
      commitsNotInMain: ahead.get(branch.name) ?? null,
      openIn: branch.openIn && shownPath(branch.openIn),
    })),
    changedFiles: files.slice(0, MAX_LISTED_FILES),
    changedFilesCount: files.length,
    current,
    main,
    running: await agent.isFolderRunning(root),
  };
}

async function assertCanMoveHead(agent: AgentService, root: string) {
  if (await agent.isFolderRunning(root)) {
    throw new NakamaApiError("Stop the running session first.", 409);
  }

  if (!(await repoHasHead(root))) {
    throw new NakamaApiError("Make a first commit in this project.", 409);
  }

  const files = lines(
    await git(root, [
      "rev-parse",
      "--path-format=absolute",
      ...UNFINISHED_GIT_WORK.flatMap((file) => ["--git-path", file]),
    ])
  );

  for (const file of files) {
    if (existsSync(file)) {
      throw new NakamaApiError(
        "Finish the merge or rebase in this folder first.",
        409
      );
    }
  }
}

async function assertNothingLost(root: string) {
  if ((await changedFiles(root)).length > 0) {
    throw new NakamaApiError("Commit your changes before you switch.", 409);
  }

  if (await currentBranch(root)) {
    return;
  }

  if ((await commitsOnNoBranch(root)) > 0) {
    throw new NakamaApiError(
      "This folder has commits on no branch. Create a branch first.",
      409
    );
  }
}

async function assertNewName(root: string, name: string) {
  const failure = "This branch name is not valid.";

  if (name.startsWith("-") || name === "HEAD") {
    throw new NakamaApiError(failure, 409);
  }

  await git(root, ["check-ref-format", `refs/heads/${name}`], false, {
    failure,
  });

  if (await branchHead(root, name)) {
    throw new NakamaApiError("This branch name is already used.", 409);
  }
}

export function registerCodeBranchRoutes(
  app: HonoApp,
  { agent }: ServerOptions
): void {
  const requireRoot = async (
    c: Parameters<typeof requireActiveOrgIdFromContext>[0],
    target: { projectPath?: string; sessionId?: string; worktree?: string }
  ) => {
    requireActiveOrgIdFromContext(c);

    if (target.sessionId) {
      return gitRoot(
        (await requireCodeSessionRoot(agent, c, target.sessionId)).root
      );
    }

    const project = await requireCodeProject(target.projectPath);

    return gitRoot(
      target.worktree
        ? await requireWorktreeFolder(project.path, target.worktree)
        : project.path
    );
  };

  const queryTarget = (
    c: Parameters<typeof requireActiveOrgIdFromContext>[0]
  ) => ({
    projectPath: c.req.query("projectPath"),
    sessionId: c.req.query("sessionId"),
    worktree: c.req.query("worktree"),
  });

  app.get("/v1/code/branches", async (c) => {
    const root = await requireRoot(c, queryTarget(c));

    return json<CodeBranchesResponse>(
      await listBranches(agent, root, c.req.query("q")?.trim() ?? "")
    );
  });

  app.get("/v1/code/branches/commits", async (c) => {
    const root = await requireRoot(c, queryTarget(c));
    const name = c.req.query("name") ?? "";
    await requireBranch(root, name);
    const main = await mainBranch(root, await currentBranch(root));

    const titles = main
      ? await git(root, [
          "log",
          "--format=%s",
          `--max-count=${MAX_COMMITS}`,
          `refs/heads/${main}..refs/heads/${name}`,
          "--",
        ])
      : "";

    return json<CodeBranchCommitsResponse>({ titles: lines(titles) });
  });

  app.post("/v1/code/branches", async (c) => {
    requireOrgAdminFromContext(c);

    const { base, name, ...target } = await readJson(
      c.req.raw,
      branchCreateSchema
    );

    const root = await requireRoot(c, target);

    await withFolderLock(root, async () => {
      await assertCanMoveHead(agent, root);
      await assertNewName(root, name);
      const from: string[] = [];

      if (base && base !== (await currentBranch(root))) {
        await requireBranch(root, base);
        await assertNothingLost(root);
        from.push(`refs/heads/${base}`);
      }

      await git(root, ["switch", "--no-track", "-c", name, ...from], false, {
        failure: "Git could not create this branch.",
        timeoutMs: SWITCH_TIMEOUT_MS,
      });
    });

    return new Response(null, { status: 204 });
  });

  app.post("/v1/code/branches/switch", async (c) => {
    requireOrgAdminFromContext(c);
    const { name, ...target } = await readJson(c.req.raw, branchChangeSchema);
    const root = await requireRoot(c, target);

    await withFolderLock(root, async () => {
      await assertCanMoveHead(agent, root);
      await requireBranch(root, name);
      await assertNothingLost(root);
      await git(root, ["switch", "--no-guess", name], false, {
        failure:
          "Git could not switch to this branch. It can be open in another folder.",
        timeoutMs: SWITCH_TIMEOUT_MS,
      });
    });

    return new Response(null, { status: 204 });
  });

  app.delete("/v1/code/branches", async (c) => {
    requireOrgAdminFromContext(c);
    const root = await requireRoot(c, queryTarget(c));
    const name = c.req.query("name") ?? "";
    const head = await requireBranch(root, name);

    if (name === (await mainBranch(root, await currentBranch(root)))) {
      throw new NakamaApiError("The main branch cannot be deleted.", 409);
    }

    const branch = (await readBranches(root)).find(
      (item) => item.name === name
    );

    if (branch?.openIn) {
      throw new NakamaApiError("This branch is open in a folder.", 409);
    }

    if (head !== c.req.query("head")) {
      throw new NakamaApiError("This branch changed. Check it again.", 409);
    }

    await git(root, ["branch", "-D", "--", name], false, {
      failure: "Git could not delete this branch.",
    });

    return new Response(null, { status: 204 });
  });
}
