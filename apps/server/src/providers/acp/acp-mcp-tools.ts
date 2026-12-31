import { createHash, randomBytes } from "node:crypto";
import type * as acp from "@agentclientprotocol/sdk";
import { executeToolCall } from "@nakama/agent";
import {
  type JsonSchema,
  readRuntimeServerUrl,
  type ToolContext,
  type ToolDefinition,
} from "@nakama/core";
import { DEFAULT_SERVER_PORT } from "@nakama/core/runtime";
import { z } from "zod";
import { readRecord } from "../shared";
import { settlesWithin } from "./acp-agent-process";
import {
  ACP_MCP_BRIDGE_SOURCE,
  ACP_TOOLS_CHANGE_METHOD,
} from "./acp-mcp-bridge";

/**
 * Nakama tools reach an ACP agent over MCP. The agent starts a small stdio
 * bridge (acp-mcp-bridge.ts), and the bridge posts each JSON-RPC message to
 * POST /v1/acp-mcp/:token. The token is a secret that identifies one chat, so
 * the route can only run that chat's tools.
 */

const MCP_PROTOCOL_VERSION = "2025-06-18";

interface ToolAccess {
  context: ToolContext;
  tools: ToolDefinition[];
}

const accessByToken = new Map<string, ToolAccess>();

/** What the agent behind a token knows of its tool list. */
interface ToolListing {
  /** The list the agent last read, as its bridge reports it. */
  listed?: string;
  /** A list the agent did not read in time. No later turn waits for it. */
  skipped?: string;
  /** Each ends one open wait of a bridge. */
  waits: Set<() => void>;
  /** Ends a turn's wait for the agent to read the list again. */
  whenListed?: PromiseWithResolvers<void>;
}

const listingByToken = new Map<string, ToolListing>();

function listingFor(token: string): ToolListing {
  const listing = listingByToken.get(token) ?? { waits: new Set() };
  listingByToken.set(token, listing);

  return listing;
}

/** The bridge asks again after this, so a dead bridge leaves no wait behind. */
const TOOLS_CHANGE_WAIT_MS = 2 * 60_000;

/** An agent that ignores the change must not hold the turn for longer. */
const TOOLS_RELIST_TIMEOUT_MS = 3000;

const tokenBySessionKey = new Map<string, string>();

function tokenFor(sessionKey: string): string {
  const existing = tokenBySessionKey.get(sessionKey);

  if (existing) {
    return existing;
  }

  const token = randomBytes(32).toString("hex");
  tokenBySessionKey.set(sessionKey, token);

  return token;
}

const NAKAMA_MCP_SERVER = "nakama";

/** The MCP server entry a new ACP session is created with. */
export function acpMcpServerFor(sessionKey: string): acp.McpServerStdio {
  const baseUrl =
    readRuntimeServerUrl() ?? `http://127.0.0.1:${DEFAULT_SERVER_PORT}`;

  return {
    args: ["-e", ACP_MCP_BRIDGE_SOURCE],
    command: process.execPath,
    env: [
      {
        name: "NAKAMA_ACP_MCP_URL",
        value: `${baseUrl}/v1/acp-mcp/${tokenFor(sessionKey)}`,
      },
    ],
    name: NAKAMA_MCP_SERVER,
  };
}

const opencodeConfigSchema = z.looseObject({
  mcp: z
    .looseObject({ servers: z.record(z.string(), z.unknown()).optional() })
    .optional(),
});

/**
 * The same server for OpenCode, as config in its environment. OpenCode 2 runs
 * the tools of an ACP server from code in its `execute` tool, and a permission
 * request for `execute` does not say which tool the code calls. Only its config
 * can turn that off (`codemode`), so its requests name the tool.
 */
export function opencodeMcpEnv(sessionKey: string) {
  const server = acpMcpServerFor(sessionKey);
  const inherited = process.env.OPENCODE_CONFIG_CONTENT;

  const config = opencodeConfigSchema.parse(
    inherited ? Bun.JSONC.parse(inherited) : {}
  );

  const entry = {
    [NAKAMA_MCP_SERVER]: {
      codemode: false,
      command: [server.command, ...server.args],
      environment: Object.fromEntries(
        server.env.map(({ name, value }) => [name, value])
      ),
      type: "local",
    },
  };

  // OpenCode 2 also reads the older form, without `servers`.
  const mcp = config.mcp?.servers
    ? { ...config.mcp, servers: { ...config.mcp.servers, ...entry } }
    : { ...config.mcp, ...entry };

  return { OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...config, mcp }) };
}

// Claude names the tool in the permission request's `_meta`, for example
// `mcp__nakama__search_files`.
const claudePermissionSchema = z.object({
  _meta: z.object({ claudeCode: z.object({ toolName: z.string() }) }),
});

// Codex names the tool only in the step before its request, for example
// `{ server: "nakama", tool: "search_files" }`.
const codexMcpCallSchema = z.object({
  _meta: z.object({ is_mcp_tool_call: z.literal(true) }),
  rawInput: z.object({
    server: z.literal(NAKAMA_MCP_SERVER),
    tool: z.string(),
  }),
});

// The mark is on the request, and its tool call has only the step's ID.
const codexApprovalSchema = z.object({
  _meta: z.object({ is_mcp_tool_approval: z.literal(true) }),
});

// OpenCode names the tool `nakama_<tool>` in `name`. Its title does not count:
// a shell step shows its command there.
const opencodePermissionSchema = z.object({ name: z.string() });

/** The Nakama tools of Codex's open MCP steps, by tool call ID. */
export type CodexMcpCalls = Map<string, string>;

/** Keeps the Codex steps that a permission request can point to. */
export function trackCodexMcpCall(
  calls: CodexMcpCalls,
  update: acp.SessionUpdate
): void {
  if (update.sessionUpdate === "tool_call") {
    const parsed = codexMcpCallSchema.safeParse(update);

    // The newest step owns the ID.
    calls.delete(update.toolCallId);

    if (parsed.success) {
      calls.set(update.toolCallId, parsed.data.rawInput.tool);
    }
  } else if (
    update.sessionUpdate === "tool_call_update" &&
    (update.status === "completed" || update.status === "failed")
  ) {
    calls.delete(update.toolCallId);
  }
}

/**
 * True when the agent asks to run one of this chat's Nakama tools over MCP.
 * Only those are approved; every other permission request is denied.
 */
export function isNakamaToolPermission(
  sessionKey: string,
  request: Pick<acp.RequestPermissionRequest, "_meta" | "toolCall">,
  codexCalls: CodexMcpCalls
): boolean {
  const claude = claudePermissionSchema.safeParse(request.toolCall);
  const token = tokenBySessionKey.get(sessionKey);
  const access = token ? accessByToken.get(token) : undefined;

  if (!access) {
    return false;
  }

  if (claude.success) {
    const requested = claude.data._meta.claudeCode.toolName;

    return access.tools.some(
      (tool) => requested === `mcp__${NAKAMA_MCP_SERVER}__${tool.name}`
    );
  }

  if (codexApprovalSchema.safeParse(request).success) {
    const requested = codexCalls.get(request.toolCall.toolCallId);

    return access.tools.some((tool) => requested === tool.name);
  }

  const opencode = opencodePermissionSchema.safeParse(request.toolCall);

  return access.tools.some(
    (tool) => opencode.data?.name === `${NAKAMA_MCP_SERVER}_${tool.name}`
  );
}

/** True when Claude asks to run a tool of any MCP server, Nakama's or the user's own. */
export function isClaudeMcpToolPermission(
  request: Pick<acp.RequestPermissionRequest, "toolCall">
): boolean {
  const claude = claudePermissionSchema.safeParse(request.toolCall);

  return (
    claude.success && claude.data._meta.claudeCode.toolName.startsWith("mcp__")
  );
}

// The ACP agent brings its own file, shell and search tools. Web tools stay:
// the permission handler in acp-provider.ts refuses the agent's own WebFetch
// and WebSearch, so Nakama's are the only web access the agent has.
const ACP_NATIVE_TOOL_NAMES = new Set([
  "bash",
  "delete_file",
  "edit_file",
  "read_file",
  "ripgrep",
  "search_files",
  "write_file",
]);

/** Which tools and context the agent's MCP calls run with, for one chat. */
export function setAcpToolAccess(
  sessionKey: string,
  tools: ToolDefinition[],
  context: ToolContext
): void {
  const token = tokenFor(sessionKey);

  accessByToken.set(token, {
    context,
    tools: tools.filter((tool) => !ACP_NATIVE_TOOL_NAMES.has(tool.name)),
  });

  // A running agent reads its list again only when it is told to.
  endToolsWaits(token);
}

function endToolsWaits(token: string): void {
  for (const end of listingByToken.get(token)?.waits ?? []) {
    end();
  }
}

/** A data restore waits for open requests, and a bridge's wait is one of them. */
export function endAllAcpToolsWaits(): void {
  for (const token of listingByToken.keys()) {
    endToolsWaits(token);
  }
}

// Claude Code shows only the names of MCP tools until it searches for one. With
// a simulator server of the person's own, it then never picks Nakama's.
const ALWAYS_LOADED_TOOL_NAMES = new Set(["code_simulator"]);

function mcpToolList({ tools }: ToolAccess) {
  return tools.map((tool) => ({
    ...(ALWAYS_LOADED_TOOL_NAMES.has(tool.name) && {
      _meta: { "anthropic/alwaysLoad": true as const },
    }),
    description: tool.description,
    inputSchema: tool.parameters ?? { properties: {}, type: "object" as const },
    name: tool.name,
  }));
}

function toolListMark(access: ToolAccess): string {
  return createHash("sha256")
    .update(JSON.stringify(mcpToolList(access)))
    .digest("base64url");
}

const toolsChangeParamsSchema = z.object({
  listed: z.string(),
  told: z.string().optional(),
});

/** The mark of a list the bridge has not passed on yet, or null after a while. */
async function waitForToolsChange(
  token: string,
  { listed, told }: z.infer<typeof toolsChangeParamsSchema>,
  signal?: AbortSignal
): Promise<string | null> {
  const listing = listingFor(token);

  const currentMark = () => {
    const access = accessByToken.get(token);

    return access ? toolListMark(access) : null;
  };

  const news = () => {
    const mark = currentMark();

    return mark === listed || mark === told ? null : mark;
  };

  listing.listed = listed;

  if (listed === currentMark()) {
    listing.whenListed?.resolve();
    listing.whenListed = undefined;
  }

  if (!(news() || signal?.aborted)) {
    const { promise, resolve } = Promise.withResolvers<void>();
    const end = () => resolve();

    listing.waits.add(end);
    signal?.addEventListener("abort", end, { once: true });

    try {
      await settlesWithin(promise, TOOLS_CHANGE_WAIT_MS);
    } finally {
      listing.waits.delete(end);
      signal?.removeEventListener("abort", end);
    }
  }

  return news();
}

/**
 * Waits until a running agent has read a changed tool list, so the turn that
 * follows can use it. Returns at once when the list is the one it knows.
 */
export async function acpToolsListed(sessionKey: string): Promise<void> {
  const token = tokenBySessionKey.get(sessionKey);
  const access = token ? accessByToken.get(token) : undefined;
  const listing = token ? listingByToken.get(token) : undefined;

  if (!(access && listing?.listed)) {
    return;
  }

  const mark = toolListMark(access);

  if (mark === listing.listed || mark === listing.skipped) {
    return;
  }

  listing.whenListed ??= Promise.withResolvers();

  if (
    !(await settlesWithin(listing.whenListed.promise, TOOLS_RELIST_TIMEOUT_MS))
  ) {
    // Not every agent reads the list again. Do not hold its next turns too.
    listing.skipped = mark;
    listing.whenListed = undefined;
  }
}

/**
 * Ties the agent's MCP calls to the turn that runs, so a stop ends them and a
 * plan turn refuses them.
 */
export function setAcpTurn(
  sessionKey: string,
  turn: Pick<ToolContext, "planMode" | "signal">
): void {
  const token = tokenBySessionKey.get(sessionKey);
  const access = token ? accessByToken.get(token) : undefined;

  if (access) {
    access.context = {
      ...access.context,
      planMode: turn.planMode,
      signal: turn.signal,
    };
  }
}

/** True when the key has tools registered for the agent's MCP calls. */
export function hasAcpToolAccess(sessionKey: string): boolean {
  const token = tokenBySessionKey.get(sessionKey);

  return token !== undefined && accessByToken.has(token);
}

/** Forget a finished run's token and tools, so the endpoint stops serving them. */
export function clearAcpToolAccess(sessionKey: string): void {
  const token = tokenBySessionKey.get(sessionKey);

  if (token) {
    accessByToken.delete(token);
    tokenBySessionKey.delete(sessionKey);
    endToolsWaits(token);
    listingByToken.delete(token);
  }
}

/**
 * A draft's agent keeps the token it was created with. When the draft becomes
 * a chat, the chat takes that token, so the agent's MCP calls still resolve.
 */
export function moveAcpToolAccess(fromKey: string, toKey: string): void {
  const token = tokenBySessionKey.get(fromKey);

  if (!token || tokenBySessionKey.has(toKey)) {
    return;
  }

  tokenBySessionKey.delete(fromKey);
  tokenBySessionKey.set(toKey, token);
}

/** A JSON-RPC message from the agent's stdio bridge. Parse it at the route before use. */
export const acpMcpRequestSchema = z.object({
  id: z.union([z.string(), z.number()]).optional(),
  jsonrpc: z.literal("2.0"),
  method: z.string(),
  params: z.record(z.string(), z.json()).optional(),
});

export type AcpMcpRequest = z.infer<typeof acpMcpRequestSchema>;

/** The result shapes this server returns. Each is one method's reply. */
type McpResult =
  | { changed: string | null }
  | {
      capabilities: { tools: { listChanged: true } };
      protocolVersion: string;
      serverInfo: { name: string; version: string };
    }
  | {
      /** The bridge reports this mark once the agent has the list. */
      _meta: { toolsMark: string };
      tools: Array<{
        _meta?: { "anthropic/alwaysLoad": true };
        description: string;
        inputSchema: JsonSchema;
        name: string;
      }>;
    }
  | {
      content: Array<
        | { text: string; type: "text" }
        | { data: string; mimeType: string; type: "image" }
      >;
      isError: boolean;
    };

interface JsonRpcResponse {
  error?: { code: number; message: string };
  id: string | number | null;
  jsonrpc: "2.0";
  result?: McpResult;
}

export type AcpMcpReply =
  | { kind: "unknown" }
  | { kind: "accepted" }
  | { kind: "reply"; body: JsonRpcResponse };

const toolCallParamsSchema = z.object({
  arguments: z.record(z.string(), z.json()).optional(),
  name: z.string(),
});

/** A tool result with pictures, such as a screenshot. */
const imageResultSchema = z.looseObject({
  images: z.array(z.object({ data: z.string(), mediaType: z.string() })).min(1),
});

/** Answers one MCP request from the agent for the chat that owns `token`. */
export async function handleAcpMcpRequest(
  token: string,
  request: AcpMcpRequest,
  /** Ends an open wait when the bridge goes away. */
  signal?: AbortSignal
): Promise<AcpMcpReply> {
  const access = accessByToken.get(token);

  if (!access) {
    return { kind: "unknown" };
  }

  // A message without an id is a notification, and it gets no reply.
  if (request.id === undefined) {
    return { kind: "accepted" };
  }

  switch (request.method) {
    case "initialize":
      return {
        body: rpcResult(request.id, {
          capabilities: { tools: { listChanged: true } },
          protocolVersion: MCP_PROTOCOL_VERSION,
          serverInfo: { name: "nakama", version: "1.0.0" },
        }),
        kind: "reply",
      };

    case "tools/list": {
      const toolsMark = toolListMark(access);

      // The first read is part of the agent's start. The bridge reports each
      // later one, after the agent has it.
      listingFor(token).listed ??= toolsMark;

      return {
        body: rpcResult(request.id, {
          _meta: { toolsMark },
          tools: mcpToolList(access),
        }),
        kind: "reply",
      };
    }

    // Only the bridge calls this. It turns the answer into the MCP notification.
    case ACP_TOOLS_CHANGE_METHOD: {
      const params = toolsChangeParamsSchema.safeParse(request.params);

      return {
        body: params.success
          ? rpcResult(request.id, {
              changed: await waitForToolsChange(token, params.data, signal),
            })
          : rpcError(request.id, -32_602, "The listed mark is missing."),
        kind: "reply",
      };
    }

    case "tools/call":
      return {
        body: await callTool(request.id, request.params, access),
        kind: "reply",
      };

    default:
      return {
        body: rpcError(
          request.id,
          -32_601,
          `Unknown method: ${request.method}`
        ),
        kind: "reply",
      };
  }
}

async function callTool(
  id: string | number,
  params: AcpMcpRequest["params"],
  access: ToolAccess
): Promise<JsonRpcResponse> {
  const parsed = toolCallParamsSchema.safeParse(params);

  if (!parsed.success) {
    return rpcError(id, -32_602, "tools/call needs a tool name.");
  }

  const { arguments: args = {}, name } = parsed.data;

  if (!access.tools.some((tool) => tool.name === name)) {
    return rpcError(id, -32_602, `Unknown tool: ${name}`);
  }

  const { planMode, signal } = access.context;

  if (planMode) {
    return rpcResult(id, {
      content: [
        {
          text: `Refused: plan mode is on, so ${name} does not run.`,
          type: "text",
        },
      ],
      isError: true,
    });
  }

  const result = await executeToolCall(
    access.tools,
    { arguments: args, id: String(id), name },
    access.context
  ).catch((error) => {
    // A stopped turn is no server fault. The agent still gets an answer.
    if (signal?.aborted) {
      return { error: "The turn was stopped." };
    }

    throw error;
  });

  const failed = readRecord(result).error !== undefined;
  const visual = imageResultSchema.safeParse(result);
  const { images, ...rest } = visual.success ? visual.data : { images: [] };

  return rpcResult(id, {
    content: [
      {
        text: JSON.stringify(visual.success ? rest : result),
        type: "text",
      },
      ...images.map(({ data, mediaType }) => ({
        data,
        mimeType: mediaType,
        type: "image" as const,
      })),
    ],
    isError: failed,
  });
}

function rpcResult(id: string | number, result: McpResult): JsonRpcResponse {
  return { id, jsonrpc: "2.0", result };
}

function rpcError(
  id: string | number | null,
  code: number,
  message: string
): JsonRpcResponse {
  return { error: { code, message }, id, jsonrpc: "2.0" };
}
