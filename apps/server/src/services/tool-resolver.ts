import { randomUUID } from "node:crypto";
import { z } from "@hono/zod-openapi";
import {
  builtinTools,
  type JsonSchema,
  type ListToolsResponse,
  NakamaApiError,
  type PluginActorRole,
  type PluginExecutionActor,
  type ToolContext,
  type ToolDefinition,
} from "@nakama/core";
import {
  isEmailConfigComplete,
  loadEmailConfig,
} from "@nakama/core/email-config";
import { createCustomWebSearchTool } from "@nakama/core/tools/custom-web-search";
import { emailTool } from "@nakama/core/tools/email";
import { BROWSER_TOOL_IDS } from "@nakama/core/tools/protected";
import { loadWebSearchConfig } from "@nakama/core/web-search-config";
import type { DatabaseAdapter, StoredToolRecord } from "@nakama/db";
import { bashTool, isDesktopCodeMode } from "../tools/bash";
import { createBrowserTools } from "../tools/browser-tools";
import { isCloudBrowserRuntime } from "./agent-browser-service";
import { getCustomToolHandler } from "./custom-tool-handlers";
import type { CustomToolRecord } from "./custom-tool-shared";
import type { PluginService } from "./plugin-service";
import { actorMayInvoke, PluginHostError } from "./plugin-service";

const BROWSER_TOOLS = createBrowserTools();

export type ServerToolOverrides = {
  generateImage?: ToolDefinition | null;
  generateVideo?: ToolDefinition | null;
  saveArtifact?: ToolDefinition | null;
  session?: ToolDefinition[];
  subAgent?: ToolDefinition | null;
};

export type ResolveStoredToolsOptions = {
  actorRole?: PluginActorRole;
  pluginService?: PluginService | null;
  serverTools?: ServerToolOverrides;
  sharedContext?: ToolContext;
};

const BROWSER_TOOL_NAMES = new Set(Object.keys(BROWSER_TOOL_IDS));

export function omitUnavailableBuiltinTools(
  tools: ToolDefinition[],
  available: { cloudBrowser: boolean; email: boolean }
): ToolDefinition[] {
  return tools.filter(
    (tool) =>
      (available.email || tool.name !== emailTool.name) &&
      (available.cloudBrowser || !BROWSER_TOOL_NAMES.has(tool.name))
  );
}

/** The tool picker lists the browser tools only once Kernel is set up. */
export async function omitUnavailableToolDetails(
  response: ListToolsResponse
): Promise<ListToolsResponse> {
  if (await isCloudBrowserRuntime()) {
    return response;
  }

  return {
    ...response,
    tools: response.tools.filter((tool) => tool.handlerType !== "browser"),
  };
}

export const MAX_UPFRONT_PLUGIN_TOOLS = 50;

export async function resolveProfileStoredTools(
  records: CustomToolRecord[],
  db?: DatabaseAdapter,
  builtinOverrides: ToolDefinition[] = [],
  options: ResolveStoredToolsOptions = {}
): Promise<ToolDefinition[]> {
  // A configured search back-end replaces the provider-hosted web_search stub
  // for every caller; without one the stub stays and the provider searches.
  const customWebSearch = createCustomWebSearchTool(
    await loadWebSearchConfig()
  );

  const tools = await resolveToolsFromStorage(
    records,
    db,
    customWebSearch ? [...builtinOverrides, customWebSearch] : builtinOverrides,
    options
  );

  return omitUnavailableBuiltinTools(tools, {
    cloudBrowser: await isCloudBrowserRuntime(),
    email: isEmailConfigComplete(await loadEmailConfig()),
  });
}

export async function resolveToolsFromStorage(
  records: CustomToolRecord[],
  db?: DatabaseAdapter,
  builtinOverrides: ToolDefinition[] = [],
  options: ResolveStoredToolsOptions = {}
): Promise<ToolDefinition[]> {
  const builtinMap = new Map(
    [...builtinTools, ...builtinOverrides].map((tool) => [tool.name, tool])
  );

  const serverTools = buildServerTools(options.serverTools);

  const resolved: ToolDefinition[] = [];
  const pluginTools: ToolDefinition[] = [];

  for (const record of records) {
    const tool = await resolveStoredTool(
      record,
      builtinMap,
      serverTools,
      options.pluginService,
      options.actorRole,
      options.sharedContext
    );

    if (tool) {
      resolved.push(tool);

      if (record.handlerType === "plugin") {
        pluginTools.push(tool);
      }
    }
  }

  // Operators can load plugin tools with the first model call; a small
  // profile then needs no find_tools step. A large list stays deferred, so
  // the request stays below the provider's tool limit.
  if (
    process.env.NAKAMA_PLUGIN_TOOLS_UPFRONT === "1" &&
    pluginTools.length <= MAX_UPFRONT_PLUGIN_TOOLS
  ) {
    for (const tool of pluginTools) {
      tool.discoveryGroup = undefined;
    }
  }

  return resolved;
}

async function resolveStoredTool(
  record: CustomToolRecord,
  builtinMap: Map<string, ToolDefinition>,
  serverTools: Map<string, ToolDefinition>,
  pluginService?: PluginService | null,
  actorRole?: PluginActorRole,
  sharedContext?: ToolContext
): Promise<ToolDefinition | null> {
  if (record.handlerType === "builtin") {
    return builtinMap.get(record.name) ?? null;
  }

  if (
    record.handlerType === "bash" ||
    record.handlerType === "sub_agent" ||
    record.handlerType === "generate_image" ||
    record.handlerType === "generate_video" ||
    record.handlerType === "save_artifact" ||
    record.handlerType === "session" ||
    record.handlerType === "browser"
  ) {
    return serverTools.get(record.name) ?? null;
  }

  if (record.handlerType === "plugin") {
    return loadPluginTool(record, pluginService, actorRole);
  }

  const customHandler = getCustomToolHandler(record.handlerType);

  if (customHandler) {
    return customHandler.load(record, sharedContext);
  }

  return null;
}

function buildServerTools(
  overrides: ServerToolOverrides = {}
): Map<string, ToolDefinition> {
  const map = new Map<string, ToolDefinition>([[bashTool.name, bashTool]]);

  if (overrides.subAgent) {
    map.set(overrides.subAgent.name, overrides.subAgent);
  }

  if (overrides.generateImage) {
    map.set(overrides.generateImage.name, overrides.generateImage);
  }

  if (overrides.generateVideo) {
    map.set(overrides.generateVideo.name, overrides.generateVideo);
  }

  if (overrides.saveArtifact) {
    map.set(overrides.saveArtifact.name, overrides.saveArtifact);
  }

  // Browser tools need no services: they read the Kernel settings and the
  // caller's org and user on each call.
  for (const tool of [...(overrides.session ?? []), ...BROWSER_TOOLS]) {
    map.set(tool.name, tool);
  }

  return map;
}

const CODE_SESSION_BUILTIN_TOOLS = new Set([
  "read_file",
  "write_file",
  "edit_file",
  "delete_file",
  "search_files",
]);

// Code mode chats always get the same tools, whatever the profile holds.
// A sub-agent chat gets neither sub_agent (one level deep) nor the browser,
// whose panel belongs to the chat that started it.
export function resolveCodeSessionTools(
  options: { child?: boolean; subAgent?: ToolDefinition | null } = {}
): ToolDefinition[] {
  const subAgent = options.child ? null : options.subAgent;

  return [
    ...builtinTools.filter((tool) => CODE_SESSION_BUILTIN_TOOLS.has(tool.name)),
    ...(!options.child &&
    isDesktopCodeMode() &&
    process.connected &&
    process.env.NAKAMA_DESKTOP_PRIVATE_BROWSER === "1"
      ? [codeBrowserTool]
      : []),
    bashTool,
    ...(subAgent ? [subAgent] : []),
  ];
}

const browserCommand = z.object({
  action: z.enum(["snapshot", "click", "type"]),
  ref: z
    .string()
    .regex(/^@?e\d{1,6}$/)
    .optional(),
  text: z.string().max(1024).optional(),
  x: z.number().min(0).max(4096).optional(),
  y: z.number().min(0).max(4096).optional(),
});

const browserResponse = z.object({
  error: z.string().optional(),
  id: z.string(),
  result: z.string().optional(),
  type: z.literal("code-browser-result"),
});

const codeBrowserTool: ToolDefinition = {
  description:
    "Use the open Desktop Browser panel for this Code session. Snapshot reads the page. Click uses a ref from the latest snapshot, such as @e3, and type enters text into the focused field. The person can take manual control at any time.",
  name: "code_browser",
  parameters: {
    type: "object",
    additionalProperties: false,
    properties: {
      action: { type: "string", enum: ["snapshot", "click", "type"] },
      ref: { type: "string" },
      text: { type: "string" },
      x: { type: "number" },
      y: { type: "number" },
    },
    required: ["action"],
  },
  run(input, context) {
    if (
      context.channel !== "code" ||
      !context.sessionId ||
      !process.send ||
      !process.connected ||
      context.signal?.aborted
    ) {
      return Promise.reject(new Error("The Desktop browser is unavailable."));
    }

    const id = randomUUID();
    const sessionId = context.sessionId;
    const fields = browserCommand.parse(input);

    return new Promise<string>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timeout);
        process.off("message", onMessage);
        process.off("disconnect", onAbort);
        context.signal?.removeEventListener("abort", onAbort);
      };

      const onAbort = () => {
        cleanup();
        reject(new Error("The browser command was cancelled."));
      };

      const onMessage = (message: z.input<typeof browserResponse>) => {
        const parsed = browserResponse.safeParse(message);

        if (!parsed.success || parsed.data.id !== id) {
          return;
        }

        cleanup();
        const { error, result } = parsed.data;

        if (result === undefined) {
          reject(new Error(error ?? "The browser command failed."));
        } else {
          resolve(result);
        }
      };

      // Longer than Electron's worst case: a frame capture, then a command.
      const timeout = setTimeout(() => {
        cleanup();
        reject(new Error("The browser did not respond in time."));
      }, 30_000);

      process.on("message", onMessage);
      process.once("disconnect", onAbort);
      context.signal?.addEventListener("abort", onAbort, { once: true });

      try {
        process.send?.(
          {
            action: fields.action,
            id,
            ref: fields.ref,
            sessionId,
            text: fields.text,
            type: "code-browser-command",
            x: fields.x,
            y: fields.y,
          },
          (error) => {
            if (error) {
              cleanup();
              reject(error);
            }
          }
        );
      } catch (error) {
        cleanup();
        reject(error);
      }
    });
  },
};

async function loadPluginTool(
  record: StoredToolRecord,
  pluginService?: PluginService | null,
  actorRole?: PluginActorRole
): Promise<ToolDefinition | null> {
  const pluginId = record.pluginId;
  const actionKey = record.pluginKey;
  const orgId = record.orgId;

  if (!(pluginService && pluginId && actionKey && orgId)) {
    return null;
  }

  const action = await pluginService.getEnabledExposedAction(
    orgId,
    pluginId,
    actionKey
  );

  if (!action) {
    return null;
  }

  if (actorRole && !actorMayInvoke(action.access, actorRole)) {
    return null;
  }

  return {
    description: record.description,
    discoveryGroup: pluginId,
    discoveryHint: action.pluginDescription,
    name: record.name,
    parameters: isJsonSchema(action.inputSchema)
      ? action.inputSchema
      : undefined,
    async run(input, context) {
      const trustedOrgId = context.orgId?.trim();
      const trustedProfileId = context.profileId?.trim();

      if (!(trustedOrgId && trustedProfileId)) {
        throw new PluginHostError("invalid_input");
      }

      const invoked = await pluginService.invokePluginAction({
        access: "tool",
        actionKey,
        actor: pluginActorFromContext(context),
        callerPluginId: context.callerPlugin?.pluginId,
        input,
        orgId: trustedOrgId,
        pluginId,
        profileId: trustedProfileId,
        sessionId: context.sessionId,
        signal: context.signal,
      });

      return invoked.result;
    },
  };
}

export function pluginActorFromContext(
  context: ToolContext
): PluginExecutionActor {
  const messagingChannel =
    context.channel === "telegram" ||
    context.channel === "whatsapp" ||
    context.channel === "discord" ||
    context.channel === "slack" ||
    context.channel === "teams";

  return {
    id: context.callerPlugin?.actorId ?? context.userId?.trim() ?? "",
    role: messagingChannel
      ? "member"
      : pluginActorRoleFromOrgRole(context.orgRole),
  };
}

function pluginActorRoleFromOrgRole(
  role: ToolContext["orgRole"]
): PluginActorRole {
  if (role === "admin" || role === "member") {
    return role;
  }

  throw new NakamaApiError("Forbidden", 403);
}

function isJsonSchema<T>(value: T): value is T & JsonSchema {
  return value instanceof Object && !Array.isArray(value);
}
