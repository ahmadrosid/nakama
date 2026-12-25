import { execFile } from "node:child_process";
import { lstat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "@hono/zod-openapi";
import {
  type AcpSessionCommandsResponse,
  CODE_PERMISSION_MODES,
  CODING_AGENT_IDS,
  type CodeSessionChangedFile,
  type CodeSessionChangesResponse,
  type CodeSessionDiffResponse,
  type CodeSessionPullRequestsResponse,
  type CodeTerminal,
  type CodeTerminalsResponse,
  type CodingAgentUsageResponse,
  type CreateCodeSessionResponse,
  type ListSessionsResponse,
  MAX_SESSION_SEARCH_LENGTH,
  NakamaApiError,
  readArtifactFile,
} from "@nakama/core";
import { THINKING_EFFORTS } from "@nakama/core/thinking-effort";
import { getToolExecutionEnv } from "../../lib/ensure-process-path";
import { OrgUsageQuotaService } from "../../services/org-usage-quota-service";
import { isDesktopCodeMode } from "../../tools/bash";
import { isDesktopSimulatorAvailable } from "../../tools/code-simulator-tool";
import type { ServerOptions } from "../context";
import {
  requireActiveOrgIdFromContext,
  requireOrgAdminFromContext,
  requireOrgMemberFromContext,
} from "../org-guards";
import { errorResponse, json, readJson } from "../shared";
import type { HonoApp } from "../types";
import { findSavedCodeProject } from "./code-projects";
import { readCodingAgentPlan } from "./coding-agent-plans";
import { readPullRequestStates } from "./github-pull-request-states";

const execFileAsync = promisify(execFile);

const GIT_TIMEOUT_MS = 10_000;

const GIT_MAX_OUTPUT_BYTES = 1024 * 1024;

const CODE_SESSION_PAGE_SIZE = 50;

const createCodeSessionSchema = z
  .object({
    codingAgent: z
      .object({
        agent: z.enum(CODING_AGENT_IDS),
        /** One of the model's efforts. Omitted: the effort set in AI providers. */
        effort: z.string().trim().min(1).optional(),
        modelId: z.string().trim().min(1),
      })
      .optional(),
    model: z.string().trim().min(1).optional(),
    permissionMode: z.enum(CODE_PERMISSION_MODES).optional(),
    planMode: z.boolean().optional(),
    projectPath: z.string().min(1),
    thinkingEffort: z.enum(THINKING_EFFORTS).optional(),
  })
  .refine((body) => !(body.codingAgent && body.model), {
    message: "Pick a model or a coding agent, not both.",
  })
  // A coding agent takes its effort in `codingAgent.effort`.
  .refine((body) => !(body.codingAgent && body.thinkingEffort), {
    message: "Send a coding agent's effort in codingAgent.effort.",
  });

// The service clamps the size; out-of-range numbers are not an error.
const createCodeTerminalSchema = z.object({
  cols: z.number().int().optional(),
  /** One command to run in place of a plain shell. */
  command: z.string().trim().min(1).max(16_000).optional(),
  rows: z.number().int().optional(),
});

/** Runs git in the project. Exit code 1 is a result only when `allowExitOne`. */
async function git(
  cwd: string,
  args: string[],
  allowExitOne = false
): Promise<string> {
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["-c", "core.quotePath=false", ...args],
      {
        cwd,
        env: { ...getToolExecutionEnv(), GIT_LITERAL_PATHSPECS: "1" },
        maxBuffer: GIT_MAX_OUTPUT_BYTES,
        timeout: GIT_TIMEOUT_MS,
        windowsHide: true,
      }
    );

    return stdout;
  } catch (error) {
    // SAFETY: execFile errors carry the exit code (or errno name) and output.
    const { code, killed, stderr, stdout } = error as {
      code?: number | string;
      killed?: boolean;
      stderr?: string;
      stdout?: string;
    };

    if (allowExitOne && code === 1 && stdout !== undefined) {
      return stdout;
    }

    if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
      throw new NakamaApiError("This change is too large to show.", 413);
    }

    if (killed) {
      throw new NakamaApiError("Git took too long to answer.", 504);
    }

    if (code === "ENOENT") {
      throw new NakamaApiError("Git is not installed on this computer.", 409);
    }

    // Raw git text can hold host paths: log it, answer with fixed copy.
    console.error("[code-sessions] git failed", { args, code, stderr });

    throw new NakamaApiError(
      /not a git repository/i.test(stderr ?? "")
        ? "This project is not a Git repository."
        : /dubious ownership/i.test(stderr ?? "")
          ? "Git does not trust this folder's owner."
          : "Git could not read this project.",
      409
    );
  }
}

async function repoHasHead(root: string): Promise<boolean> {
  return (
    (await git(root, ["rev-parse", "--verify", "-q", "HEAD"], true)).trim() !==
    ""
  );
}

export function registerCodeSessionRoutes(
  app: HonoApp,
  options: ServerOptions
): void {
  const { agent } = options;

  // The session's project, only for a code chat whose folder is still saved.
  const requireCodeSessionRoot = async (
    c: Parameters<typeof requireActiveOrgIdFromContext>[0]
  ) => {
    const auth = requireOrgMemberFromContext(c);
    const orgId = requireActiveOrgIdFromContext(c);

    if (!isDesktopCodeMode()) {
      throw new NakamaApiError("Not found", 404);
    }

    const session = await agent.getCodeSession(
      c.req.param("sessionId") ?? "",
      orgId,
      auth
    );

    if (!session) {
      throw new NakamaApiError("Session not found", 404);
    }

    if (!(await findSavedCodeProject(session.root))) {
      throw new NakamaApiError(
        "This project is gone or no longer in Code mode.",
        409
      );
    }

    return { auth, orgId, ...session };
  };

  app.post("/v1/code/sessions/:sessionId/simulator-grant", async (c) => {
    if (!isDesktopSimulatorAvailable()) {
      return errorResponse("Not found", 404);
    }

    const auth = requireOrgAdminFromContext(c);
    const orgId = requireActiveOrgIdFromContext(c);
    await requireCodeSessionRoot(c);

    const { challenge } = await readJson(
      c.req.raw,
      z.object({ challenge: z.string().uuid() })
    );

    process.send?.({
      challenge,
      orgId,
      sessionId: c.req.param("sessionId"),
      type: "nakama:simulator-grant",
      userId: auth.user.id,
    });

    return json({ ok: true });
  });

  app.post("/v1/code/sessions", async (c) => {
    const auth = requireOrgAdminFromContext(c);
    const orgId = requireActiveOrgIdFromContext(c);

    if (!isDesktopCodeMode()) {
      throw new NakamaApiError("Not found", 404);
    }

    const body = await readJson(c.req.raw, createCodeSessionSchema);

    if (body.planMode && body.codingAgent) {
      return errorResponse("Plan mode requires a native Code chat.", 400);
    }

    if (body.permissionMode && body.codingAgent) {
      return errorResponse("Permission mode requires a native Code chat.", 400);
    }

    const project = await findSavedCodeProject(body.projectPath);

    if (!project) {
      return errorResponse("Add this folder to Code mode first.", 400);
    }

    const sessionId = await agent.createSession(
      orgId,
      "code",
      undefined,
      auth.user.id,
      {
        codingAgent: body.codingAgent,
        codingWorkspaceRoot: project.path,
        isPlatformAdmin: auth.isPlatformAdmin,
        model: body.model,
        orgRole: auth.orgRole,
        permissionMode: body.permissionMode,
        thinkingEffort: body.thinkingEffort,
      }
    );

    if (body.planMode) {
      await agent.enterSessionPlanMode(sessionId, orgId);
    }

    // A new chat has no messages, so the session summary routes do not list
    // it yet: answer with the profile the chat page needs.
    const created = await agent.getCodeSession(sessionId, orgId, auth);

    if (!created) {
      throw new NakamaApiError("Session not found", 404);
    }

    return json<CreateCodeSessionResponse>(
      { profileId: created.profileId, sessionId },
      201
    );
  });

  app.get("/v1/code/agent-commands", async (c) => {
    const auth = requireOrgAdminFromContext(c);

    if (!isDesktopCodeMode()) {
      throw new NakamaApiError("Not found", 404);
    }

    if (!auth.isPlatformAdmin) {
      return errorResponse("Only a platform admin can use coding agents.", 403);
    }

    const codingAgent = z
      .enum(CODING_AGENT_IDS)
      .safeParse(c.req.query("agent"));

    if (!codingAgent.success) {
      return errorResponse("Unknown coding agent.", 400);
    }

    const projectPath = c.req.query("projectPath");

    const project = projectPath
      ? await findSavedCodeProject(projectPath)
      : null;

    if (projectPath && !project) {
      return errorResponse("Add this folder to Code mode first.", 400);
    }

    return json<AcpSessionCommandsResponse>(
      await agent.readCodingAgentCommands(
        codingAgent.data,
        project?.path ?? null
      )
    );
  });

  app.get("/v1/code/sessions", async (c) => {
    const auth = requireOrgMemberFromContext(c);
    const orgId = requireActiveOrgIdFromContext(c);

    if (!isDesktopCodeMode()) {
      throw new NakamaApiError("Not found", 404);
    }

    const project = await findSavedCodeProject(
      c.req.query("projectPath") ?? ""
    );

    if (!project) {
      return errorResponse("Add this folder to Code mode first.", 400);
    }

    const query = c.req.query("q")?.trim() || undefined;

    if (query && query.length > MAX_SESSION_SEARCH_LENGTH) {
      return errorResponse(
        `q must be at most ${MAX_SESSION_SEARCH_LENGTH} characters.`,
        400
      );
    }

    return json<ListSessionsResponse>(
      await agent.listSessions(
        orgId,
        undefined,
        "code",
        auth,
        { cursor: c.req.query("cursor"), limit: CODE_SESSION_PAGE_SIZE },
        query,
        { codingWorkspaceRoot: project.path }
      )
    );
  });

  // The state of the pull requests that the listed chats made. Only links the
  // server saved are read, never one from the request.
  app.get("/v1/code/session-pull-requests", async (c) => {
    const auth = requireOrgMemberFromContext(c);
    const orgId = requireActiveOrgIdFromContext(c);

    if (!isDesktopCodeMode()) {
      throw new NakamaApiError("Not found", 404);
    }

    const project = await findSavedCodeProject(
      c.req.query("projectPath") ?? ""
    );

    if (!project) {
      return errorResponse("Add this folder to Code mode first.", 400);
    }

    const { sessions } = await agent.listSessions(
      orgId,
      undefined,
      "code",
      auth,
      { limit: CODE_SESSION_PAGE_SIZE },
      undefined,
      { codingWorkspaceRoot: project.path }
    );

    const urls = new Set(
      sessions.flatMap(({ pullRequestUrl }) =>
        pullRequestUrl?.startsWith("https://github.com/")
          ? [pullRequestUrl]
          : []
      )
    );

    return json<CodeSessionPullRequestsResponse>({
      states: await readPullRequestStates([...urls], c.req.raw.signal),
    });
  });

  // Only the parts with a source on this server are filled; the rest stay null.
  app.get("/v1/code/usage", async (c) => {
    const auth = requireOrgAdminFromContext(c);
    const orgId = requireActiveOrgIdFromContext(c);

    if (!isDesktopCodeMode()) {
      throw new NakamaApiError("Not found", 404);
    }

    if (!options.databaseAdapter) {
      return errorResponse("Database not configured", 500);
    }

    // Coding agents run on the server's computer, so only a platform admin
    // sees them, as on GET /v1/coding-agent-providers.
    const [providers, month] = await Promise.all([
      auth.isPlatformAdmin
        ? agent.listCodingAgentProviders().then((list) => list.providers)
        : [],
      new OrgUsageQuotaService(options.databaseAdapter).getStatus(orgId),
    ]);

    // One CLI at a time: each read starts a short-lived process (Claude Code
    // peaks near 210 MB RSS, Codex near 110 MB), so the peak stays one of them.
    const accounts: CodingAgentUsageResponse["accounts"] = [];

    for (const provider of providers) {
      accounts.push({
        agent: provider.agent,
        label: provider.label,
        plan: await readCodingAgentPlan(provider.agent, provider.acpAgent),
      });
    }

    return json<CodingAgentUsageResponse>({
      accounts,
      activity: null,
      byAgent: null,
      month,
      monthSpend: null,
    });
  });

  app.get("/v1/code/sessions/:sessionId/changes", async (c) => {
    const { root } = await requireCodeSessionRoot(c);

    // A new repository has no commit yet: then every file is new.
    const hasHead = await repoHasHead(root);

    // Empty on a detached HEAD.
    const branch =
      (
        await git(root, ["symbolic-ref", "--short", "-q", "HEAD"], true)
      ).trim() || "HEAD";

    const files: CodeSessionChangedFile[] = [];

    // -z: each record is "added<TAB>removed<TAB>path<NUL>", path unquoted.
    // --relative -- .: only this folder, paths relative to it.
    // Binary files show "-".
    const numstat = hasHead
      ? await git(root, [
          "diff",
          "--numstat",
          "-z",
          "--no-renames",
          "--no-ext-diff",
          "--no-textconv",
          "--relative",
          "HEAD",
          "--",
          ".",
        ])
      : "";

    for (const record of numstat.split("\0").filter(Boolean)) {
      const [added = "-", removed = "-"] = record.split("\t", 2);

      files.push({
        added: added === "-" ? null : Number(added),
        path: record.slice(added.length + removed.length + 2),
        removed: removed === "-" ? null : Number(removed),
        untracked: false,
      });
    }

    // --directory: a new folder is one entry ("dir/"), not every file in it,
    // so a folder such as node_modules does not overflow the output cap.
    const untracked = await git(root, [
      "ls-files",
      "-z",
      ...(hasHead ? [] : ["--cached"]),
      "--others",
      "--directory",
      "--exclude-standard",
    ]);

    for (const file of untracked.split("\0").filter(Boolean)) {
      files.push({ added: null, path: file, removed: null, untracked: true });
    }

    return json<CodeSessionChangesResponse>({
      added: files.reduce((sum, file) => sum + (file.added ?? 0), 0),
      branch,
      files,
      removed: files.reduce((sum, file) => sum + (file.removed ?? 0), 0),
    });
  });

  app.get("/v1/code/sessions/:sessionId/changes/diff", async (c) => {
    const { root } = await requireCodeSessionRoot(c);
    const file = path.normalize(c.req.query("path") ?? "");

    if (
      file === "." ||
      path.isAbsolute(file) ||
      file === ".." ||
      file.startsWith(`..${path.sep}`)
    ) {
      return errorResponse("path must be a file inside the project.", 400);
    }

    const hasHead = await repoHasHead(root);

    // With no commit yet, every file git lists is new. Ignored files are
    // never listed, so they are never shown.
    const listed =
      (
        await git(root, [
          "ls-files",
          ...(hasHead ? [] : ["--cached"]),
          "--others",
          "--exclude-standard",
          "--",
          file,
        ])
      ).trim() !== "";

    if (!(hasHead || listed)) {
      return errorResponse("path must be a file inside the project.", 400);
    }

    const isUntracked = listed;

    // Missing is fine only for a tracked file, which may be deleted. A folder
    // is never a file: ls-files and git diff both match the files inside it.
    const entry = await lstat(path.join(root, file)).catch(() => null);

    if (entry ? !(entry.isFile() || entry.isSymbolicLink()) : isUntracked) {
      return errorResponse("path must be a file inside the project.", 400);
    }

    const diff = isUntracked
      ? await git(
          root,
          [
            "diff",
            "--no-index",
            "--no-ext-diff",
            "--no-textconv",
            "--",
            "/dev/null",
            file,
          ],
          true
        )
      : await git(root, [
          "diff",
          "--no-renames",
          "--no-ext-diff",
          "--no-textconv",
          "--relative",
          "HEAD",
          "--",
          file,
        ]);

    return json<CodeSessionDiffResponse>({ diff });
  });

  // A shell can do anything this computer's user can, so only admins get one.
  const requireTerminals = async (
    c: Parameters<typeof requireActiveOrgIdFromContext>[0]
  ) => {
    requireOrgAdminFromContext(c);

    const { root } = await requireCodeSessionRoot(c);

    if (!options.codeTerminals) {
      throw new NakamaApiError("Not found", 404);
    }

    return {
      root,
      sessionId: c.req.param("sessionId") ?? "",
      terminals: options.codeTerminals,
    };
  };

  // An artifact of a code chat. The agent writes artifacts/ in the project,
  // so that folder comes first; save_artifact files are in the profile's.
  app.get("/v1/code/sessions/:sessionId/artifacts/content", async (c) => {
    const { auth, orgId, profileId, root } = await requireCodeSessionRoot(c);
    const artifactPath = c.req.query("path");

    if (!artifactPath) {
      return errorResponse("path is required", 400);
    }

    const read = {
      filename: artifactPath,
      headOnly: c.req.method === "HEAD" || undefined,
      orgId,
      profileId,
      render:
        c.req.query("render") === "markdown"
          ? ("markdown" as const)
          : undefined,
    };

    let artifact: Awaited<ReturnType<typeof readArtifactFile>>;

    try {
      artifact = await readArtifactFile({
        ...read,
        artifactsDir: path.join(root, "artifacts"),
      });
    } catch (error) {
      if (!(error instanceof NakamaApiError && error.status === 404)) {
        throw error;
      }

      // A member reads only the profile artifacts they made, as on the
      // profile route.
      artifact = await agent.readProfileArtifact(
        orgId,
        profileId,
        artifactPath,
        read,
        auth.isPlatformAdmin || auth.orgRole === "admin"
          ? undefined
          : auth.user.id
      );
    }

    const downloadName = artifactPath.split("/").pop() ?? "artifact";
    const disposition = c.req.query("inline") === "1" ? "inline" : "attachment";

    return new Response(new Uint8Array(artifact.bytes), {
      headers: {
        "Content-Disposition": `${disposition}; filename*=UTF-8''${encodeURIComponent(downloadName)}`,
        "Content-Type": artifact.contentType,
      },
    });
  });

  app.get("/v1/code/sessions/:sessionId/terminals", async (c) => {
    const { sessionId, terminals } = await requireTerminals(c);

    return json<CodeTerminalsResponse>({
      terminals: terminals.list(sessionId),
    });
  });

  app.post("/v1/code/sessions/:sessionId/terminals", async (c) => {
    const { root, sessionId, terminals } = await requireTerminals(c);
    const body = await readJson(c.req.raw, createCodeTerminalSchema);

    const terminal = terminals.create(sessionId, root, {
      cols: body.cols,
      rows: body.rows,
      run: body.command,
    });

    if (!terminal) {
      return errorResponse(
        "Close a terminal first. Up to 8 can run at once.",
        429
      );
    }

    return json<CodeTerminal>(terminal, 201);
  });

  app.delete(
    "/v1/code/sessions/:sessionId/terminals/:terminalId",
    async (c) => {
      const { sessionId, terminals } = await requireTerminals(c);

      if (!terminals.close(sessionId, c.req.param("terminalId"))) {
        return errorResponse("Terminal not found", 404);
      }

      return new Response(null, { status: 204 });
    }
  );

  app.get(
    "/v1/code/sessions/:sessionId/terminals/:terminalId/connect",
    async (c) => {
      const { sessionId, terminals } = await requireTerminals(c);

      return terminals.upgrade(
        c.req.raw,
        c.env?.server,
        sessionId,
        c.req.param("terminalId")
      );
    }
  );
}
