import path from "node:path";
import { createRoute, z } from "@hono/zod-openapi";
import type {
  AcpSessionCommandsResponse,
  AcpSessionSettingsResponse,
  BackgroundJobOutput,
  BranchSessionResponse,
  CompactionResponse,
  CompactSessionRequest,
  CreateSessionRequest,
  CreateSessionResponse,
  DeleteSessionResponse,
  ListSessionsResponse,
  SendMessageResponse,
  SessionBrowserResponse,
  SessionContextUsageResponse,
  SessionJobsResponse,
  SessionMessagesResponse,
  SessionStatusResponse,
  SessionSummary,
  UpdateSessionRequest,
} from "@nakama/core";
import {
  AGENT_CHANNELS,
  CODE_PERMISSION_MODES,
  CODING_AGENT_IDS,
  fetchRemoteImage,
  MAX_PERMISSION_MESSAGE_LENGTH,
  MAX_SESSION_PLAN_LENGTH,
  MAX_SESSION_SEARCH_LENGTH,
  NakamaApiError,
} from "@nakama/core";
import { THINKING_EFFORTS } from "@nakama/core/thinking-effort";
import {
  getUserBrowser,
  stopUserBrowser,
} from "../../services/agent-browser-service";
import { resolveRequestClientOrigin } from "../../services/composio-callback-url";
import { sessionTurnRegistry } from "../../services/session-turn-registry";
import { terminalEvent } from "../../services/turn-runner";
import type { ServerOptions } from "../context";
import { errorResponses, errorSchema } from "../openapi";
import {
  requireActiveOrgIdFromContext,
  requireOrgMemberFromContext,
} from "../org-guards";
import {
  createTurnStream,
  errorResponse,
  getRequestAuth,
  json,
  parseChannel,
  readJson,
  readOptionalJson,
  streamTurnSubscribe,
} from "../shared";
import type { HonoApp } from "../types";
import { isCodeProjectSaved } from "./code-projects";
import { removeSessionWorktree } from "./code-worktrees";
import { pushTurnEnded } from "./web-push";

const MAX_SESSION_PAGE_SIZE = 100;

export function registerSessionRoutes(
  app: HonoApp,
  options: ServerOptions
): void {
  const { agent } = options;

  // createSession refuses Super Nakama to non-admins. Every route that names an
  // existing session repeats the check, or holding the ID would be enough.
  const requireSessionAccess = async (
    c: Parameters<typeof requireActiveOrgIdFromContext>[0],
    {
      runsTools = false,
      usesCodeProject = false,
    }: { runsTools?: boolean; usesCodeProject?: boolean } = {}
  ) => {
    const auth = getRequestAuth(c);
    const orgId = requireActiveOrgIdFromContext(c);
    const sessionId = decodeURIComponent(c.req.param("sessionId") ?? "");
    const access: Parameters<typeof agent.assertSessionProfileAccess>[3] = {};

    if (runsTools) {
      access.localClient = auth.mode === "local-token";
    }

    // A code chat works only in a project that is still saved and on disk.
    if (usesCodeProject) {
      access.codeProjectSaved = isCodeProjectSaved;
    }

    await agent.assertSessionProfileAccess(sessionId, orgId, auth, access);

    return { orgId, sessionId };
  };

  const agentChannelSchema = z.enum(AGENT_CHANNELS).openapi("AgentChannel");
  const thinkingEffortSchema = z.enum(THINKING_EFFORTS);

  const createSessionRequestSchema = z
    .object({
      channel: agentChannelSchema,
      codingWorkspaceAllowed: z.literal(true).optional(),
      cognito: z.boolean().optional(),
      codingWorkspaceRoot: z.string().optional(),
      model: z.string().trim().min(1).optional(),
      profileId: z.string().optional(),
      thinkingEffort: thinkingEffortSchema.optional(),
    })
    .openapi("CreateSessionRequest");

  const createSessionResponseSchema = z
    .object({ sessionId: z.string() })
    .openapi("CreateSessionResponse");

  const sessionSummarySchema = z
    .object({
      active: z.boolean().optional(),
      channel: agentChannelSchema,
      codingAgent: z.enum(CODING_AGENT_IDS).nullable().optional(),
      createdAt: z.string().optional(),
      pullRequestUrl: z.string().nullable().optional(),
      id: z.string(),
      messageCount: z.number().optional(),
      pinned: z.boolean().optional(),
      parentSessionId: z.string().nullable().optional(),
      branchMessageIndex: z.number().int().nullable().optional(),
      sortPosition: z.number().int().nullable().optional(),
      preview: z.string().nullable().optional(),
      profileId: z.string(),
      provider: z
        .object({ label: z.string(), type: z.string() })
        .nullable()
        .optional(),
      title: z.string().nullable().optional(),
      updatedAt: z.string().optional(),
    })
    .passthrough()
    .openapi("SessionSummary");

  const listSessionsResponseSchema = z
    .object({
      nextCursor: z.string().nullable().optional(),
      sessions: z.array(sessionSummarySchema),
      stale: z.boolean().optional(),
    })
    .openapi("ListSessionsResponse");

  const compactSessionRequestSchema = z
    .object({ force: z.boolean().optional() })
    .openapi("CompactSessionRequest");

  const compactionResponseSchema = z
    .object({
      action: z.enum(["none", "pruned", "summarized"]),
      messagesAfter: z.number(),
      messagesBefore: z.number(),
      prunedTokens: z.number().optional(),
    })
    .openapi("CompactionResponse");

  const sessionMessageMetaSchema = z
    .object({
      createdAt: z.string(),
      id: z.string(),
      seq: z.number(),
    })
    .openapi("SessionMessageMeta");

  const agentTodoSchema = z
    .object({
      content: z.string(),
      id: z.string(),
      status: z.string(),
    })
    .openapi("AgentTodo");

  const agentQuestionChoiceSchema = z
    .object({
      id: z.string(),
      label: z.string(),
      recommended: z.boolean().optional(),
    })
    .openapi("AgentQuestionChoice");

  const agentQuestionItemSchema = z
    .object({
      allowCustomAnswer: z.boolean(),
      blocking: z.boolean().optional(),
      choices: z.array(agentQuestionChoiceSchema),
      id: z.string(),
      placeholder: z.string().optional(),
      prompt: z.string(),
    })
    .openapi("AgentQuestionItem");

  const agentQuestionnaireSchema = z
    .object({
      id: z.string(),
      questions: z.array(agentQuestionItemSchema),
      title: z.string(),
    })
    .openapi("AgentQuestionnaire");

  const sessionMessagesResponseSchema = z
    .object({
      channel: agentChannelSchema,
      codingAgent: z.enum(CODING_AGENT_IDS).nullable().optional(),
      messageMeta: z.array(sessionMessageMetaSchema),
      messages: z.array(z.object({}).passthrough()),
      model: z.string().nullable(),
      permissionMode: z.enum(CODE_PERMISSION_MODES).optional(),
      plan: z.string().nullable().optional(),
      questionnaire: agentQuestionnaireSchema.nullable(),
      thinkingEffort: thinkingEffortSchema.nullable(),
      todos: z.array(agentTodoSchema),
    })
    .openapi("SessionMessagesResponse");

  const updateSessionPlanRequestSchema = z
    .object({
      plan: z.string().trim().min(1).max(MAX_SESSION_PLAN_LENGTH),
      revision: z.number().int().nonnegative().optional(),
    })
    .openapi("UpdateSessionPlanRequest");

  const answerPermissionRequestSchema = z.object({
    decision: z.enum(["allow", "always", "deny"]),
    message: z.string().max(MAX_PERMISSION_MESSAGE_LENGTH).optional(),
    requestId: z.string().min(1).max(64),
  });

  const branchSessionRequestSchema = z
    .object({ messageIndex: z.number() })
    .openapi("BranchSessionRequest");

  const acpSettingRequestSchema = z
    .object({ value: z.string().min(1).max(256) })
    .openapi("AcpSessionSettingRequest");

  const branchSessionResponseSchema = z
    .object({ channel: agentChannelSchema, sessionId: z.string() })
    .openapi("BranchSessionResponse");

  const updateSessionRequestSchema = z
    .object({
      model: z.string().trim().min(1).nullable().optional(),
      permissionMode: z.enum(CODE_PERMISSION_MODES).optional(),
      pinned: z.boolean().optional(),
      parentSessionId: z.null().optional(),
      thinkingEffort: thinkingEffortSchema.nullable().optional(),
      title: z.string().trim().min(1).max(200).optional(),
    })
    .refine(
      (body) =>
        body.model !== undefined ||
        body.permissionMode !== undefined ||
        body.pinned !== undefined ||
        body.parentSessionId !== undefined ||
        body.thinkingEffort !== undefined ||
        body.title !== undefined,
      "At least one session field is required."
    )
    .openapi("UpdateSessionRequest");

  const sendMessageRequestSchema = z
    .object({
      approvePlanRevision: z.number().int().nonnegative().optional(),
      clientOrigin: z.string().optional(),
      documents: z
        .array(
          z
            .object({
              data: z.string(),
              filename: z.string(),
              mediaType: z.string(),
            })
            .passthrough()
        )
        .optional(),
      images: z
        .array(
          z.object({ data: z.string(), mediaType: z.string() }).passthrough()
        )
        .optional(),
      message: z.string(),
      planMode: z.boolean().optional(),
      planQuestionnaireReply: z
        .object({
          id: z.string().min(1).max(128),
          answers: z
            .array(
              z.object({
                questionId: z.string().min(1).max(128),
                answer: z.string().trim().max(2000),
                choiceId: z.string().min(1).max(128).optional(),
              })
            )
            .max(5)
            .optional(),
        })
        .optional(),
      promptId: z.string().min(1).max(128).optional(),
      retryPromptId: z.string().min(1).max(128).optional(),
      stream: z.boolean().optional(),
      whatsappMessage: z
        .object({
          chatJid: z.string(),
          fromMe: z.boolean(),
          isGroup: z.boolean(),
          senderJid: z.string(),
          senderJids: z.array(z.string()),
        })
        .optional(),
    })
    .openapi("SendMessageRequest");

  const contextUsageSchema = z
    .object({
      breakdown: z
        .object({
          conversation: z.number(),
          systemPrompt: z.number(),
          toolDefinitions: z.number(),
        })
        .optional(),
      contextWindow: z.number(),
      source: z.enum(["provider", "estimate"]),
      usableContextTokens: z.number(),
      usedTokens: z.number(),
    })
    .openapi("ChatContextUsage");

  const chatUsageSchema = z
    .object({
      cachedInputTokens: z.number().optional(),
      costUsd: z.number().optional(),
      estimated: z.boolean().optional(),
      inputTokens: z.number(),
      modelId: z.string().optional(),
      outputTokens: z.number(),
      totalTokens: z.number(),
    })
    .openapi("ChatUsage");

  const turnUsageSchema = z
    .object({
      cachedInputTokens: z.number(),
      calls: z.array(chatUsageSchema),
      costUsd: z.number().optional(),
      estimated: z.boolean(),
      inputTokens: z.number(),
      outputTokens: z.number(),
      totalTokens: z.number(),
    })
    .openapi("ChatTurnUsage");

  const sendMessageResponseSchema = z
    .object({
      contextUsage: contextUsageSchema.optional(),
      reply: z.string(),
      usage: turnUsageSchema.optional(),
    })
    .openapi("SendMessageResponse", {
      example: {
        contextUsage: {
          breakdown: {
            conversation: 420,
            systemPrompt: 980,
            toolDefinitions: 310,
          },
          contextWindow: 128_000,
          source: "estimate",
          usableContextTokens: 120_000,
          usedTokens: 1710,
        },
        reply: "Hello! How can I help?",
        usage: {
          cachedInputTokens: 0,
          calls: [
            {
              inputTokens: 1290,
              modelId: "gemini-2.5-flash",
              outputTokens: 64,
              totalTokens: 1354,
            },
          ],
          estimated: false,
          inputTokens: 1290,
          outputTokens: 64,
          totalTokens: 1354,
        },
      },
    });

  const sessionIdParamSchema = z.object({
    sessionId: z.string().openapi({ param: { in: "path", name: "sessionId" } }),
  });

  const sessionListQuerySchema = z.object({
    channel: agentChannelSchema.optional().openapi({
      description:
        "Single-channel filter. One of `channel` or `channels` is required.",
    }),
    channels: z.string().optional().openapi({
      description:
        "Comma-separated channels, listed as one merged list. One of `channel` or `channels` is required.",
    }),
    cursor: z.string().optional().openapi({
      description: "`nextCursor` from the previous page.",
    }),
    limit: z
      .string()
      .optional()
      .openapi({
        description: `Page size, 1 to ${MAX_SESSION_PAGE_SIZE}. Without it every session is returned.`,
      }),
    profileId: z.string().optional(),
    q: z
      .string()
      .optional()
      .openapi({
        description: `Keeps the sessions whose title or message text contains it, up to ${MAX_SESSION_SEARCH_LENGTH} characters.`,
      }),
  });

  const streamQuerySchema = z.object({
    stream: z.enum(["true", "false"]).optional(),
  });

  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      operationId: "getRemoteChatImage",
      path: "/v1/chat/images/proxy",
      request: { query: z.object({ url: z.string().url().max(8192) }) },
      responses: {
        200: {
          description: "Public raster image bytes (maximum 5 MiB)",
          content: {
            "image/*": { schema: z.string().openapi({ format: "binary" }) },
          },
        },
        400: { description: "Missing organization context or invalid URL" },
        401: { description: "Authentication required" },
        404: { description: "Organization not found or inaccessible" },
        502: { description: "Image unavailable or blocked" },
      },
      summary: "Proxy a public HTTPS image for chat",
      tags: ["Chat"],
    })
  );

  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      operationId: "getChatImageAttachment",
      path: "/v1/attachments/{attachmentId}/content",
      request: {
        params: z.object({ attachmentId: z.string() }),
        query: z.object({
          preview: z.enum(["1"]).optional(),
          render: z.enum(["markdown"]).optional(),
        }),
      },
      responses: {
        200: {
          description: "Attachment bytes",
          content: {
            "*/*": { schema: z.string().openapi({ format: "binary" }) },
          },
        },
        401: { description: "Authentication required" },
        403: { description: "Profile access denied" },
        404: { description: "Attachment not found" },
        413: { description: "File exceeds the preview byte limit" },
      },
      summary: "Read a file attached to chat",
      tags: ["Chat"],
    })
  );

  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      operationId: "createSession",
      path: "/v1/sessions",
      request: {
        body: {
          content: {
            "application/json": { schema: createSessionRequestSchema },
          },
          required: true,
        },
      },
      responses: {
        201: {
          content: {
            "application/json": { schema: createSessionResponseSchema },
          },
          description: "Session created",
        },
      },
      summary: "Create a chat session",
      tags: ["Chat"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      operationId: "listSessions",
      path: "/v1/sessions",
      request: { query: sessionListQuerySchema },
      responses: {
        200: {
          content: {
            "application/json": { schema: listSessionsResponseSchema },
          },
          description: "Sessions",
        },
        ...errorResponses(400),
      },
      summary: "List chat sessions",
      tags: ["Chat"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      operationId: "getSession",
      path: "/v1/sessions/{sessionId}",
      request: { params: sessionIdParamSchema },
      responses: {
        200: {
          content: { "application/json": { schema: sessionSummarySchema } },
          description: "Session",
        },
        ...errorResponses(404),
      },
      summary: "Get one chat session",
      tags: ["Chat"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "patch",
      operationId: "updateSession",
      path: "/v1/sessions/{sessionId}",
      request: {
        body: {
          content: {
            "application/json": { schema: updateSessionRequestSchema },
          },
          required: true,
        },
        params: sessionIdParamSchema,
      },
      responses: {
        204: { description: "Session updated" },
        400: {
          content: { "application/json": { schema: errorSchema } },
          description: "Invalid model",
        },
        ...errorResponses(404),
        409: {
          content: { "application/json": { schema: errorSchema } },
          description: "Response in progress",
        },
      },
      summary: "Update a chat session",
      tags: ["Chat"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "delete",
      operationId: "deleteSession",
      path: "/v1/sessions/{sessionId}",
      request: { params: sessionIdParamSchema },
      responses: {
        200: {
          content: {
            "application/json": {
              schema: z.object({ keptWorktree: z.string() }),
            },
          },
          description: "Deleted, but its Git worktree holds unsaved work",
        },
        204: { description: "Deleted" },
        ...errorResponses(404),
      },
      summary: "Delete or purge a session",
      tags: ["Chat"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      operationId: "compactSession",
      path: "/v1/sessions/{sessionId}/compact",
      request: {
        body: {
          content: {
            "application/json": { schema: compactSessionRequestSchema },
          },
          required: false,
        },
        params: sessionIdParamSchema,
      },
      responses: {
        200: {
          content: { "application/json": { schema: compactionResponseSchema } },
          description: "Compaction result",
        },
        ...errorResponses(404),
      },
      summary: "Compact a session",
      tags: ["Chat"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      operationId: "getSessionMessages",
      path: "/v1/sessions/{sessionId}/messages",
      request: { params: sessionIdParamSchema },
      responses: {
        200: {
          content: {
            "application/json": { schema: sessionMessagesResponseSchema },
          },
          description: "Messages",
        },
        ...errorResponses(404),
      },
      summary: "Get session messages",
      tags: ["Chat"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "put",
      operationId: "updateSessionPlan",
      path: "/v1/sessions/{sessionId}/plan",
      request: {
        body: {
          content: {
            "application/json": { schema: updateSessionPlanRequestSchema },
          },
          required: true,
        },
        params: sessionIdParamSchema,
      },
      responses: {
        204: { description: "Plan saved" },
        ...errorResponses(404),
      },
      summary: "Save a Code chat's plan",
      tags: ["Chat"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      operationId: "branchSession",
      path: "/v1/sessions/{sessionId}/branch",
      request: {
        body: {
          content: {
            "application/json": { schema: branchSessionRequestSchema },
          },
          required: true,
        },
        params: sessionIdParamSchema,
      },
      responses: {
        201: {
          content: {
            "application/json": { schema: branchSessionResponseSchema },
          },
          description: "Branched session",
        },
        ...errorResponses(400, 404),
      },
      summary: "Branch a session from a message index",
      tags: ["Chat"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      operationId: "sendMessage",
      path: "/v1/sessions/{sessionId}/messages",
      request: {
        body: {
          content: { "application/json": { schema: sendMessageRequestSchema } },
          required: true,
        },
        params: sessionIdParamSchema,
        query: streamQuerySchema,
      },
      responses: {
        200: {
          content: {
            "application/json": { schema: sendMessageResponseSchema },
            "text/event-stream": {
              example:
                'data: {"type":"tool_start","toolCallId":"call_1","tool":"search_files","input":{"query":"pricing"}}\\n\\ndata: {"type":"tool_end","toolCallId":"call_1","tool":"search_files","result":{"matches":[]}}\\n\\ndata: {"type":"chunk","delta":"I could not find any pricing files."}\\n\\ndata: {"type":"done","reply":"I could not find any pricing files."}\\n\\n',
              schema: z.string(),
            },
          },
          description: "Assistant reply",
        },
        ...errorResponses(404),
      },
      summary: "Send a message to a session",
      tags: ["Chat"],
    })
  );

  app.get("/v1/chat/images/proxy", async (c) => {
    requireActiveOrgIdFromContext(c);
    const url = c.req.query("url");
    c.header("Cache-Control", "private, no-store");

    if (!url || url.length > 8192) {
      return c.json({ error: "Invalid image URL." }, 400);
    }

    try {
      const image = await fetchRemoteImage(
        url,
        AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(10_000)])
      );

      return c.body(image.bytes, 200, {
        "Content-Disposition": "attachment",
        "Content-Type": image.contentType,
        "X-Content-Type-Options": "nosniff",
      });
    } catch {
      return c.json({ error: "Image unavailable." }, 502);
    }
  });

  app.get("/v1/attachments/:attachmentId/content", async (c) => {
    const attachment = await agent.readChatAttachment(
      requireActiveOrgIdFromContext(c),
      c.req.param("attachmentId"),
      getRequestAuth(c),
      {
        preview: c.req.query("preview") === "1",
        render: c.req.query("render") === "markdown" ? "markdown" : undefined,
      }
    );

    if (!attachment) {
      return errorResponse("Attachment not found", 404);
    }

    return new Response(new Uint8Array(attachment.bytes), {
      headers: {
        "Cache-Control": "private, no-store",
        "Content-Disposition": "attachment",
        "Content-Type": attachment.mediaType,
        "X-Content-Type-Options": "nosniff",
      },
    });
  });

  app.post("/v1/sessions", async (c) => {
    const auth = requireOrgMemberFromContext(c);
    const orgId = requireActiveOrgIdFromContext(c);

    const rawBody = await readJson(
      c.req.raw,
      z.record(z.string(), z.unknown())
    );

    if (Object.hasOwn(rawBody, "appUserId")) {
      return errorResponse("App-user sessions are no longer supported.", 400);
    }

    const parsedBody = createSessionRequestSchema.safeParse(rawBody);

    if (!parsedBody.success) {
      return errorResponse("Invalid session request.", 400);
    }

    const body: CreateSessionRequest = parsedBody.data;
    const channel = parseChannel(body.channel);

    if (channel === "code") {
      return errorResponse("Start Code mode chats from Code mode.", 400);
    }

    if (
      body.codingWorkspaceRoot !== undefined &&
      (channel !== "cli" || auth.mode !== "local-token")
    ) {
      return errorResponse(
        "Coding workspace is only available to the local CLI.",
        400
      );
    }

    if (
      body.codingWorkspaceRoot !== undefined &&
      !path.isAbsolute(body.codingWorkspaceRoot)
    ) {
      return errorResponse("Coding workspace must be an absolute path.", 400);
    }

    const sessionId = await agent.createSession(
      orgId,
      channel,
      body.profileId,
      auth.user.id,
      {
        cognito: body.cognito,
        // A CLI that did not ask the user sends no consent: its chat stays in
        // the profile workspace.
        codingWorkspaceRoot: body.codingWorkspaceAllowed
          ? body.codingWorkspaceRoot
          : undefined,
        excludeSuperNakama: auth.mode === "local-token" && channel !== "cli",
        isPlatformAdmin: auth.isPlatformAdmin,
        model: body.model,
        orgRole: auth.orgRole,
        thinkingEffort: body.thinkingEffort,
      }
    );

    return json<CreateSessionResponse>({ sessionId }, 201);
  });

  app.get("/v1/sessions", async (c) => {
    const orgId = requireActiveOrgIdFromContext(c);
    const auth = getRequestAuth(c);
    const profileId = c.req.query("profileId")?.trim();
    const channelsParam = c.req.query("channels");

    const channels =
      channelsParam === undefined
        ? parseChannel(c.req.query("channel"))
        : channelsParam.split(",").map((channel) => parseChannel(channel));

    const limitParam = c.req.query("limit");
    const limit = limitParam === undefined ? undefined : Number(limitParam);
    const query = c.req.query("q")?.trim() || undefined;

    if (!profileId) {
      return errorResponse("profileId is required.", 400);
    }

    if (
      limit !== undefined &&
      !(Number.isInteger(limit) && limit >= 1 && limit <= MAX_SESSION_PAGE_SIZE)
    ) {
      return errorResponse(
        `limit must be an integer from 1 to ${MAX_SESSION_PAGE_SIZE}.`,
        400
      );
    }

    if (query && query.length > MAX_SESSION_SEARCH_LENGTH) {
      return errorResponse(
        `q must be at most ${MAX_SESSION_SEARCH_LENGTH} characters.`,
        400
      );
    }

    return json<ListSessionsResponse>(
      await agent.listSessions(
        orgId,
        profileId,
        channels,
        auth,
        limit === undefined
          ? undefined
          : { cursor: c.req.query("cursor"), limit },
        query
      )
    );
  });

  app.get("/v1/sessions/:sessionId", async (c) => {
    const { orgId, sessionId } = await requireSessionAccess(c);
    const session = await agent.getSessionSummary(sessionId, orgId);

    if (!session) {
      return errorResponse("Session not found", 404);
    }

    return json<SessionSummary>(session);
  });

  app.delete("/v1/sessions/:sessionId", async (c) => {
    requireOrgMemberFromContext(c);
    const { orgId, sessionId } = await requireSessionAccess(c);
    const purge = c.req.query("purge") === "true";

    // Read before the purge takes the record away.
    const code = purge
      ? await agent.getCodeSession(sessionId, orgId, getRequestAuth(c))
      : null;

    const cleared = purge
      ? await agent.purgeSession(sessionId, orgId)
      : await agent.clearSession(sessionId, orgId);

    if (!cleared) {
      return errorResponse("Session not found", 404);
    }

    options.codeTerminals?.closeSession(sessionId);
    agent.backgroundJobs?.closeSession(sessionId);

    // A branch of the chat can still work in the same worktree.
    const keptWorktree =
      code &&
      code.root !== code.project &&
      !(await agent.isCodingWorkspaceInUse(code.root))
        ? await removeSessionWorktree(code)
        : null;

    return keptWorktree
      ? json<DeleteSessionResponse>({ keptWorktree })
      : new Response(null, { status: 204 });
  });

  app.patch("/v1/sessions/:sessionId", async (c) => {
    requireOrgMemberFromContext(c);
    const { orgId, sessionId } = await requireSessionAccess(c);

    const parsedBody = updateSessionRequestSchema.safeParse(
      await readJson(c.req.raw, z.unknown())
    );

    if (!parsedBody.success) {
      return errorResponse("Invalid session update.", 400);
    }

    const body: UpdateSessionRequest = parsedBody.data;

    if (body.model !== undefined || body.thinkingEffort !== undefined) {
      const updated = await agent.updateSessionRunSettings(sessionId, orgId, {
        model: body.model,
        thinkingEffort: body.thinkingEffort,
      });

      if (!updated) {
        return errorResponse("Session not found", 404);
      }
    }

    if (body.permissionMode !== undefined) {
      // The setting decides which tools run, so it needs what a message needs.
      await requireSessionAccess(c, { runsTools: true, usesCodeProject: true });
      await agent.updateCodePermissionMode(
        sessionId,
        orgId,
        body.permissionMode
      );
    }

    if (body.title !== undefined) {
      const updated = await agent.renameSession(sessionId, orgId, body.title);

      if (!updated) {
        return errorResponse("Session not found", 404);
      }
    }

    if (body.pinned !== undefined) {
      const updated = await agent.updateSessionPinned(
        sessionId,
        orgId,
        body.pinned
      );

      if (!updated) {
        return errorResponse("Session not found", 404);
      }
    }

    if (
      body.parentSessionId === null &&
      !(await agent.detachSession(sessionId, orgId))
    ) {
      return errorResponse("Session not found", 404);
    }

    return new Response(null, { status: 204 });
  });

  app.put("/v1/sessions/order", async (c) => {
    requireOrgMemberFromContext(c);

    const body = await readJson(
      c.req.raw,
      z.object({
        profileId: z.string().min(1),
        sessionIds: z.array(z.string().min(1)).max(5000),
      })
    );

    await agent.setSessionOrder(
      requireActiveOrgIdFromContext(c),
      body.profileId,
      getRequestAuth(c),
      body.sessionIds
    );

    return new Response(null, { status: 204 });
  });

  app.get("/v1/sessions/:sessionId/acp-commands", async (c) => {
    const { orgId, sessionId } = await requireSessionAccess(c, {
      runsTools: true,
      usesCodeProject: true,
    });

    const response = await agent.getAcpSessionCommands(sessionId, orgId);

    if (!response) {
      return errorResponse("Session not found", 404);
    }

    return json<AcpSessionCommandsResponse>(response);
  });

  app.get("/v1/sessions/:sessionId/acp-settings", async (c) => {
    const { orgId, sessionId } = await requireSessionAccess(c, {
      runsTools: true,
      usesCodeProject: true,
    });

    const response = await agent.getAcpSessionSettings(sessionId, orgId);

    if (!response) {
      return errorResponse("Session not found", 404);
    }

    return json<AcpSessionSettingsResponse>(response);
  });

  app.put("/v1/sessions/:sessionId/acp-settings/:configId", async (c) => {
    requireOrgMemberFromContext(c);

    const { orgId, sessionId } = await requireSessionAccess(c, {
      runsTools: true,
      usesCodeProject: true,
    });

    const configId = decodeURIComponent(c.req.param("configId"));
    const body = await readJson(c.req.raw, acpSettingRequestSchema);

    const response = await agent.setAcpSessionSetting(
      sessionId,
      orgId,
      configId,
      body.value
    );

    if (!response) {
      return errorResponse("Session not found", 404);
    }

    return json<AcpSessionSettingsResponse>(response);
  });

  // The live view controls the browser, so viewers get none of these, and
  // each caller only ever gets their own browser, even in someone else's chat.
  app.get("/v1/sessions/:sessionId/browser", async (c) => {
    const auth = requireOrgMemberFromContext(c);
    const { orgId, sessionId } = await requireSessionAccess(c);

    if (!(await agent.getSessionSummary(sessionId, orgId))) {
      return errorResponse("Session not found", 404);
    }

    return json<SessionBrowserResponse>(
      await getUserBrowser(orgId, auth.user.id)
    );
  });

  app.delete("/v1/sessions/:sessionId/browser", async (c) => {
    const auth = requireOrgMemberFromContext(c);
    const { orgId, sessionId } = await requireSessionAccess(c);

    if (!(await agent.getSessionSummary(sessionId, orgId))) {
      return errorResponse("Session not found", 404);
    }

    try {
      await stopUserBrowser(orgId, auth.user.id);
    } catch (error) {
      if (error instanceof NakamaApiError) {
        return errorResponse(error.message, error.status);
      }

      throw error;
    }

    return new Response(null, { status: 204 });
  });

  // Only records who holds the browser; the audit middleware writes the event.
  app.post(
    "/v1/sessions/:sessionId/browser/:control{takeover|handoff|login}",
    async (c) => {
      const auth = requireOrgMemberFromContext(c);
      const { orgId, sessionId } = await requireSessionAccess(c);

      if (!(await agent.getSessionSummary(sessionId, orgId))) {
        return errorResponse("Session not found", 404);
      }

      // No running browser means there is nothing to hold, so the claim is
      // refused and the audit event records a failure.
      if (!(await getUserBrowser(orgId, auth.user.id)).liveViewUrl) {
        return errorResponse("Browser is not running", 409);
      }

      return new Response(null, { status: 204 });
    }
  );

  app.post("/v1/sessions/:sessionId/compact", async (c) => {
    requireOrgMemberFromContext(c);
    const { orgId, sessionId } = await requireSessionAccess(c);
    const body = await readOptionalJson<CompactSessionRequest>(c.req.raw, {});

    const result = await agent.compactSession(
      sessionId,
      {
        force: body.force ?? false,
      },
      orgId
    );

    if (!result) {
      return errorResponse("Session not found", 404);
    }

    return json<CompactionResponse>(result);
  });

  app.get("/v1/sessions/:sessionId/messages", async (c) => {
    const { orgId, sessionId } = await requireSessionAccess(c);
    const result = await agent.getSessionMessages(sessionId, orgId);

    if (!result) {
      return errorResponse("Session not found", 404);
    }

    const todos = (await agent.getSessionTodos(sessionId, orgId)) ?? [];

    const questionnaire =
      (await agent.getSessionQuestionnaire(sessionId, orgId)) ?? null;

    const plan = await agent.getSessionPlan(sessionId, orgId);

    const planReview =
      plan === null && result.channel !== "code"
        ? undefined
        : await agent.getSessionPlanReview(sessionId, orgId);

    return json<SessionMessagesResponse>({
      channel: result.channel,
      codingAgent: result.codingAgent,
      contextUsage: result.contextUsage,
      messageMeta: result.messageMeta,
      messages: result.messages,
      model: result.model,
      permissionMode:
        result.channel === "code"
          ? await agent.getCodePermissionMode(sessionId, orgId)
          : undefined,
      plan,
      planReview,
      questionnaire,
      thinkingEffort: result.thinkingEffort,
      todos,
    });
  });

  app.post("/v1/sessions/:sessionId/plan", async (c) => {
    requireOrgMemberFromContext(c);

    const { orgId, sessionId } = await requireSessionAccess(c, {
      runsTools: true,
      usesCodeProject: true,
    });

    const action = await readOptionalJson(c.req.raw, {
      action: "enter",
    } as const);

    const parsed = z
      .discriminatedUnion("action", [
        z.object({ action: z.literal("enter") }),
        z.object({
          action: z.literal("cancel"),
          revision: z.number().int().nonnegative(),
        }),
        z.object({
          action: z.literal("review"),
          revision: z.number().int().nonnegative(),
        }),
      ])
      .safeParse(action);

    if (!parsed.success) {
      return errorResponse("Invalid plan action.", 400);
    }

    return json(
      await agent.enterSessionPlanMode(sessionId, orgId, parsed.data)
    );
  });

  app.put("/v1/sessions/:sessionId/plan", async (c) => {
    requireOrgMemberFromContext(c);

    const { orgId, sessionId } = await requireSessionAccess(c, {
      runsTools: true,
      usesCodeProject: true,
    });

    const body = await readJson(c.req.raw, updateSessionPlanRequestSchema);

    if (
      !(await agent.saveSessionPlan(sessionId, orgId, body.plan, body.revision))
    ) {
      return errorResponse("Session not found", 404);
    }

    return new Response(null, { status: 204 });
  });

  app.get("/v1/sessions/:sessionId/context-usage", async (c) => {
    const { orgId, sessionId } = await requireSessionAccess(c);
    const result = await agent.getSessionContextUsage(sessionId, orgId);

    if (!result) {
      return errorResponse("Session not found", 404);
    }

    return json<SessionContextUsageResponse>(result);
  });

  app.get("/v1/sessions/:sessionId/status", async (c) => {
    const { orgId, sessionId } = await requireSessionAccess(c);
    const result = await agent.getSessionMessages(sessionId, orgId);

    if (!result) {
      return errorResponse("Session not found", 404);
    }

    const status = sessionTurnRegistry.getStatus(sessionId);

    return json<SessionStatusResponse>({
      active: status.active,
      startedAt: status.startedAt ?? undefined,
    });
  });

  app.get("/v1/sessions/:sessionId/jobs", async (c) => {
    const { orgId, sessionId } = await requireSessionAccess(c, {
      runsTools: true,
    });

    if (!(await agent.getSessionSummary(sessionId, orgId))) {
      return errorResponse("Session not found", 404);
    }

    return json<SessionJobsResponse>(
      agent.backgroundJobs?.status(sessionId) ?? {
        jobs: [],
        pending: false,
        wakeups: 0,
      }
    );
  });

  app.delete("/v1/sessions/:sessionId/jobs", async (c) => {
    requireOrgMemberFromContext(c);

    const { orgId, sessionId } = await requireSessionAccess(c, {
      runsTools: true,
    });

    if (!(await agent.getSessionSummary(sessionId, orgId))) {
      return errorResponse("Session not found", 404);
    }

    agent.backgroundJobs?.closeSession(sessionId);

    return new Response(null, { status: 204 });
  });

  app.get("/v1/sessions/:sessionId/jobs/:jobId", async (c) => {
    const { orgId, sessionId } = await requireSessionAccess(c, {
      runsTools: true,
    });

    const job =
      (await agent.getSessionSummary(sessionId, orgId)) &&
      agent.backgroundJobs?.peek(sessionId, c.req.param("jobId"));

    return job
      ? json<BackgroundJobOutput>(job)
      : errorResponse("Background job not found", 404);
  });

  app.delete("/v1/sessions/:sessionId/jobs/:jobId", async (c) => {
    requireOrgMemberFromContext(c);

    const { orgId, sessionId } = await requireSessionAccess(c, {
      runsTools: true,
    });

    const stopped =
      (await agent.getSessionSummary(sessionId, orgId)) &&
      (await agent.backgroundJobs?.stopByUser(sessionId, c.req.param("jobId")));

    return stopped
      ? new Response(null, { status: 204 })
      : errorResponse("Background job not found", 404);
  });

  app.post("/v1/sessions/:sessionId/stop", async (c) => {
    requireOrgMemberFromContext(c);

    const { orgId, sessionId } = await requireSessionAccess(c, {
      runsTools: true,
    });

    // The org check lives in the lookup, as on /status; cognito chats too.
    if (!(await agent.getSessionMessages(sessionId, orgId))) {
      return errorResponse("Session not found", 404);
    }

    // The turn still ends through its own stream, which reports the cancel.
    sessionTurnRegistry.stopTurn(sessionId);

    return new Response(null, { status: 204 });
  });

  app.post("/v1/sessions/:sessionId/permission", async (c) => {
    requireOrgMemberFromContext(c);

    const { orgId, sessionId } = await requireSessionAccess(c, {
      runsTools: true,
      usesCodeProject: true,
    });

    const answer = await readJson(c.req.raw, answerPermissionRequestSchema);

    if (!(await agent.getCodePermissionMode(sessionId, orgId))) {
      return errorResponse("Session not found", 404);
    }

    if (!agent.codePermissions.answer(sessionId, answer)) {
      return errorResponse("This request no longer waits for an answer.", 409);
    }

    return new Response(null, { status: 204 });
  });

  app.get("/v1/sessions/:sessionId/stream", async (c) => {
    const { orgId, sessionId } = await requireSessionAccess(c);
    const result = await agent.getSessionMessages(sessionId, orgId);

    if (!result) {
      return errorResponse("Session not found", 404);
    }

    const response = streamTurnSubscribe(sessionId);

    if (!response) {
      return new Response(null, { status: 204 });
    }

    return response;
  });

  app.post("/v1/sessions/:sessionId/branch", async (c) => {
    const auth = requireOrgMemberFromContext(c);

    const { orgId, sessionId } = await requireSessionAccess(c, {
      runsTools: true,
      usesCodeProject: true,
    });

    const body = await readJson(c.req.raw, branchSessionRequestSchema);

    const result = await agent.branchSession(
      sessionId,
      body.messageIndex,
      orgId,
      auth.user?.id
    );

    if (!result) {
      return errorResponse("Session not found", 404);
    }

    return json<BranchSessionResponse>(result, 201);
  });

  app.post("/v1/sessions/:sessionId/messages", async (c) => {
    requireOrgMemberFromContext(c);

    const { orgId, sessionId } = await requireSessionAccess(c, {
      runsTools: true,
      usesCodeProject: true,
    });

    const body = await readJson(c.req.raw, sendMessageRequestSchema);

    if (
      body.whatsappMessage &&
      !(await options.workerManager.verifyWhatsAppContextToken(
        c.req.header("X-Nakama-WhatsApp-Context-Token") ?? null
      ))
    ) {
      return errorResponse(
        "WhatsApp context requires worker authentication.",
        403
      );
    }

    // The origin only builds OAuth and share links inside the turn, so an old
    // domain must not stop the message: those links use the configured base.
    const clientOrigin = resolveRequestClientOrigin(
      c.req.raw,
      body.clientOrigin,
      { dropUnvouched: true }
    );

    const input = {
      clientOrigin,
      documents: body.documents,
      images: body.images,
      message: body.message ?? "",
      planMode: body.planMode,
      planQuestionnaireReply: body.planQuestionnaireReply,
      promptId: body.promptId,
      retryPromptId: body.retryPromptId,
    };

    const wantsStream =
      body.stream === true ||
      c.req.query("stream") === "true" ||
      c.req.header("Accept")?.includes("text/event-stream");

    const turnStream = wantsStream ? createTurnStream() : null;
    const { mode, user } = getRequestAuth(c);
    // The web app stops a turn through /stop, so its stream dropping is a
    // phone locking or a tab closing and the turn runs on. Channel workers
    // still stop by hanging up. A JSON turn always runs to the end, so a
    // client or proxy timeout does not lose a reply saved to history.
    const fromBrowser = turnStream !== null && mode === "browser-session";

    agent.backgroundJobs?.userSpoke(sessionId);

    const turn = await agent.turns.start(sessionId, orgId, input, {
      approvePlan:
        body.approvePlanRevision === undefined
          ? undefined
          : { revision: body.approvePlanRevision, userId: user.id },
      onEvent: turnStream?.onEvent,
      signal:
        turnStream && !fromBrowser
          ? AbortSignal.any([turnStream.signal, c.req.raw.signal])
          : undefined,
      whatsappMessage: body.whatsappMessage,
    });

    if (turn.status === "not_found") {
      return errorResponse("Session not found", 404);
    }

    if (turn.status === "busy") {
      return errorResponse(
        "A response is already in progress for this session.",
        409
      );
    }

    if (fromBrowser) {
      void turn.done.then((end) =>
        pushTurnEnded(
          agent,
          { orgId, sessionId, userId: user.id },
          terminalEvent(end)
        )
      );
    }

    if (turnStream) {
      return turnStream.respond(turn.done);
    }

    const end = await turn.done;

    if (end.kind === "done") {
      return json<SendMessageResponse>({
        contextUsage: end.contextUsage,
        reply: end.reply,
        usage: end.usage,
      });
    }

    return errorResponse(end.message, end.status, {
      code: end.code,
      usage: end.usage,
    });
  });
}
