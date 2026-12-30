import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { realpath } from "node:fs/promises";
import path from "node:path";
import { z } from "@hono/zod-openapi";
import {
  type CodeWorktree,
  type CodeWorktreeStatusResponse,
  type CodeWorktreesResponse,
  cleanWorktreeName,
  NakamaApiError,
  type RemoveCodeWorktreeResponse,
} from "@nakama/core";
import { stopAcpSession } from "../../providers/acp/acp-provider";
import { type AgentService, WORKTREE_GONE } from "../../services/agent-service";
import {
  assertFolderFree,
  changedFiles,
  commitsOnNoBranch,
  currentBranch,
  REMOVE_WORKTREE,
  withFolderLock,
  worktreeName,
  worktreePrefix,
} from "../../services/code-folders";
import { git, repoHasHead } from "../../services/code-git";
import type { ServerOptions } from "../context";
import {
  requireActiveOrgIdFromContext,
  requireOrgAdminFromContext,
  requireOrgMemberFromContext,
} from "../org-guards";
import { json, readJson } from "../shared";
import type { HonoApp } from "../types";
import { readStoredProjects } from "./code-projects";
import { requireCodeProject } from "./code-sessions";
import {
  createNamedWorktree,
  worktreeOwners,
  worktreesHome,
} from "./code-worktrees";

type Database = NonNullable<ServerOptions["databaseAdapter"]>;

type FolderSession = Awaited<
  ReturnType<Database["listSessionsInFolder"]>
>[number];

const MAX_WORKTREES = 50;

const MAX_LISTED_FILES = 50;

const REMOVE_TIMEOUT_MS = 10 * 60_000;

const createWorktreeSchema = z.object({
  base: z.string().min(1).max(255),
  name: z.string().min(1).max(512),
  projectPath: z.string().min(1).max(4096),
});

async function managedHome() {
  const home = worktreesHome();

  return existsSync(home) ? realpath(home) : home;
}

// The ID of a worktree that Nakama named. Those from before the owner marker
// all have one, so `app` does not take `app-web-1a2b3c4d` for its own.
const GENERATED_NAME = /^[0-9a-f]{8}$/;

async function linkedWorktrees(project: string) {
  const home = await managedHome();
  const prefix = worktreePrefix(project);
  const owners = await worktreeOwners(project);
  const list = await git(project, ["worktree", "list", "--porcelain"]);

  return list.split(/\r?\n\r?\n/).flatMap((record) => {
    const [first = "", ...fields] = record.split(/\r?\n/);
    const root = path.normalize(first.replace(/^worktree /, ""));

    if (
      path.dirname(root) !== home ||
      !path.basename(root).startsWith(prefix)
    ) {
      return [];
    }

    const owner = owners.get(root);
    const name = worktreeName(root, project);

    if (owner === undefined ? !GENERATED_NAME.test(name) : owner !== project) {
      return [];
    }

    const branch = fields.find((field) =>
      field.startsWith("branch refs/heads/")
    );

    return [
      {
        branch: branch?.slice("branch refs/heads/".length) ?? null,
        locked: fields.some((field) => /^locked( |$)/.test(field)),
        name,
        root,
      },
    ];
  });
}

/** The project's folder in its repository. Empty at the root. */
export async function projectPrefix(project: string) {
  return (await git(project, ["rev-parse", "--show-prefix"]))
    .trimEnd()
    .replace(/\/$/, "");
}

export async function requireWorktreeFolder(project: string, name: string) {
  const tree = (await linkedWorktrees(project)).find(
    (item) => item.name === name
  );

  if (!(tree && existsSync(tree.root))) {
    throw new NakamaApiError(WORKTREE_GONE, 409);
  }

  await assertFolderFree(tree.root);
  const folder = path.resolve(tree.root, await projectPrefix(project));

  if (!existsSync(folder)) {
    throw new NakamaApiError(WORKTREE_GONE, 409);
  }

  return folder;
}

function isListedChat(session: FolderSession) {
  return (
    session.channel === "code" &&
    (session.parentSessionId === null || session.branchMessageIndex !== null)
  );
}

async function listWorktrees(
  agent: AgentService,
  database: Database,
  project: string
): Promise<CodeWorktreesResponse> {
  const home = await managedHome();
  const prefix = await projectPrefix(project);
  const trees = new Map<string, CodeWorktree & { root: string }>();

  for (const { branch, name, root } of await linkedWorktrees(project)) {
    trees.set(name, {
      absolutePath: path.resolve(root, prefix),
      branch,
      missing: !existsSync(root),
      name,
      root,
      running: false,
      sessionCount: 0,
    });
  }

  for (const session of await database.listSessionsInFolder(home)) {
    if (
      !(session.codingWorkspaceRoot && isListedChat(session)) ||
      session.codingProjectRoot !== project
    ) {
      continue;
    }

    const name = worktreeName(session.codingWorkspaceRoot, project);

    const tree = trees.get(name) ?? {
      absolutePath: session.codingWorkspaceRoot,
      branch: null,
      missing: true,
      name,
      root: path.join(home, `${worktreePrefix(project)}${name}`),
      running: false,
      sessionCount: 0,
    };

    tree.sessionCount++;
    trees.set(name, tree);
  }

  const worktrees: CodeWorktree[] = [];

  for (const { root, ...tree } of trees.values()) {
    worktrees.push({
      ...tree,
      running: !tree.missing && (await agent.isFolderRunning(root)),
    });
  }

  return {
    worktrees: worktrees.toSorted((a, b) => a.name.localeCompare(b.name)),
  };
}

async function readWorktree(
  agent: AgentService,
  database: Database,
  project: string,
  name: string
) {
  if (!name || path.basename(name) !== name) {
    throw new NakamaApiError("Invalid worktree name.", 400);
  }

  const linked = (await linkedWorktrees(project)).find(
    (item) => item.name === name
  );

  const root =
    linked?.root ??
    path.join(await managedHome(), `${worktreePrefix(project)}${name}`);

  const inFolder = await database.listSessionsInFolder(root);

  // Another project can have a chat here: two projects with the same folder
  // name share the paths of their worktrees.
  const isOwn = ({ codingProjectRoot }: FolderSession) =>
    codingProjectRoot === project || (linked && codingProjectRoot === null);

  const own = inFolder.filter(isOwn);
  const sessions = own.filter((session) => session.channel === "code");

  if (!linked && sessions.length === 0) {
    throw new NakamaApiError(WORKTREE_GONE, 404);
  }

  const missing = !(linked && existsSync(root));
  const hasHead = !missing && (await repoHasHead(root));
  const branch = hasHead ? await currentBranch(root) : null;
  const files = missing ? [] : await changedFiles(root, true);
  const loose = !hasHead || branch ? 0 : await commitsOnNoBranch(root);

  const submodules =
    !missing &&
    existsSync(
      (
        await git(root, [
          "rev-parse",
          "--path-format=absolute",
          "--git-path",
          "modules",
        ])
      ).trimEnd()
    );

  const head = hasHead ? await git(root, ["rev-parse", "HEAD"]) : "";
  const chatIds = sessions.map((session) => session.id).toSorted();

  const status: CodeWorktreeStatusResponse = {
    branch,
    changedFiles: files.slice(0, MAX_LISTED_FILES),
    changedFilesCount: files.length,
    commitsOnNoBranch: loose,
    missing,
    running: !missing && (await agent.isFolderRunning(root)),
    sessionCount: sessions.filter(isListedChat).length,
    snapshot: createHash("sha256")
      .update(
        JSON.stringify([missing, head, branch, files, submodules, chatIds])
      )
      .digest("hex"),
    submodules,
  };

  return {
    linked,
    own,
    root,
    sessions,
    shared: own.length < inFolder.length,
    status,
  };
}

export function registerCodeWorktreeRoutes(
  app: HonoApp,
  options: ServerOptions
): void {
  const { agent, databaseAdapter } = options;

  const requireDatabase = () => {
    if (!databaseAdapter) {
      throw new NakamaApiError("Database not configured", 500);
    }

    return databaseAdapter;
  };

  app.get("/v1/code/worktrees", async (c) => {
    requireOrgMemberFromContext(c);
    requireActiveOrgIdFromContext(c);
    const project = await requireCodeProject(c.req.query("projectPath"));

    return json<CodeWorktreesResponse>(
      await listWorktrees(agent, requireDatabase(), project.path)
    );
  });

  app.get("/v1/code/worktrees/status", async (c) => {
    requireOrgMemberFromContext(c);
    requireActiveOrgIdFromContext(c);
    const project = await requireCodeProject(c.req.query("projectPath"));

    const { status } = await readWorktree(
      agent,
      requireDatabase(),
      project.path,
      c.req.query("name") ?? ""
    );

    return json<CodeWorktreeStatusResponse>(status);
  });

  app.post("/v1/code/worktrees", async (c) => {
    requireOrgAdminFromContext(c);
    const body = await readJson(c.req.raw, createWorktreeSchema);
    const project = await requireCodeProject(body.projectPath);
    const name = cleanWorktreeName(body.name);

    if (!name) {
      throw new NakamaApiError("Enter a worktree name.", 400);
    }

    if ((await linkedWorktrees(project.path)).length >= MAX_WORKTREES) {
      throw new NakamaApiError(
        `This project has ${MAX_WORKTREES} worktrees. Remove one first.`,
        409
      );
    }

    await createNamedWorktree(
      project.path,
      { base: body.base, name },
      c.req.raw.signal
    );

    return new Response(null, { status: 204 });
  });

  app.delete("/v1/code/worktrees", async (c) => {
    const auth = requireOrgAdminFromContext(c);
    const orgId = requireActiveOrgIdFromContext(c);
    const database = requireDatabase();

    const { path: project } = await requireCodeProject(
      c.req.query("projectPath")
    );

    const name = c.req.query("name") ?? "";

    const read = async () => {
      const tree = await readWorktree(agent, database, project, name);

      if (tree.status.running) {
        throw new NakamaApiError("Stop the running session first.", 409);
      }

      if (tree.status.snapshot !== c.req.query("snapshot")) {
        throw new NakamaApiError("This worktree changed. Check it again.", 409);
      }

      if (tree.linked ? tree.shared : existsSync(tree.root)) {
        throw new NakamaApiError(
          "Another project uses this worktree's folder.",
          409
        );
      }

      return tree;
    };

    const { root } = await readWorktree(agent, database, project, name);

    const sessionIds = await withFolderLock(root, async () => {
      const { linked, own, sessions } = await read();

      if (
        sessions.some(
          (session) =>
            session.orgId !== orgId || session.userId !== auth.user.id
        )
      ) {
        throw new NakamaApiError(
          "Another user has a session in this worktree.",
          409
        );
      }

      if (linked?.locked) {
        throw new NakamaApiError("This worktree is locked in Git.", 409);
      }

      for (const saved of await readStoredProjects()) {
        if (`${saved.path}${path.sep}`.startsWith(`${root}${path.sep}`)) {
          throw new NakamaApiError(
            "This worktree is a project in Code mode. Remove that project first.",
            409
          );
        }
      }

      for (const session of own) {
        options.codeTerminals?.closeSession(session.id);
        agent.backgroundJobs?.closeSession(session.id);
        stopAcpSession(`${session.orgId}:${session.id}`);
      }

      const { status } = await read();

      if (linked) {
        await git(
          project,
          [
            ...REMOVE_WORKTREE,
            ...(status.changedFilesCount > 0 || status.submodules
              ? ["--force"]
              : []),
            "--",
            root,
          ],
          false,
          {
            failure: "Git could not remove the worktree.",
            timeoutMs: REMOVE_TIMEOUT_MS,
          }
        );
      }

      for (const session of sessions) {
        await agent.purgeSession(session.id, orgId);
      }

      return sessions.map((session) => session.id);
    });

    return json<RemoveCodeWorktreeResponse>({ sessionIds });
  });
}
