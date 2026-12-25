import { randomUUID } from "node:crypto";
import { z } from "@hono/zod-openapi";
import {
  builtinTools,
  type JsonSchema,
  type JsonValue,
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
// A sub-agent chat gets neither sub_agent (one level deep) nor the browser and
// the simulator, whose panels belong to the chat that started it.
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
    ...(!options.child && isDesktopCodeMode() && isDesktopSimulatorAvailable()
      ? [codeSimulatorTool]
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

const desktopResponse = z.object({
  error: z.string().optional(),
  id: z.string(),
  image: z.string().optional(),
  result: z.string().optional(),
  type: z.enum(["code-browser-result", "code-simulator-result"]),
});

/** Sends one command to the desktop app, and waits for its answer. */
function askDesktop(
  kind: "browser" | "simulator",
  command: Record<string, JsonValue | undefined>,
  context: ToolContext,
  timeoutMs: number
): Promise<{ image?: string; result: string }> {
  if (
    context.channel !== "code" ||
    !context.sessionId ||
    !process.send ||
    !process.connected ||
    context.signal?.aborted
  ) {
    return Promise.reject(new Error(`The Desktop ${kind} is unavailable.`));
  }

  const id = randomUUID();
  const sessionId = context.sessionId;

  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timeout);
      process.off("message", onMessage);
      process.off("disconnect", onAbort);
      context.signal?.removeEventListener("abort", onAbort);
    };

    const onAbort = () => {
      cleanup();
      reject(new Error(`The ${kind} command was cancelled.`));
    };

    const onMessage = (message: z.input<typeof desktopResponse>) => {
      const parsed = desktopResponse.safeParse(message);

      if (!parsed.success || parsed.data.id !== id) {
        return;
      }

      cleanup();
      const { error, image, result } = parsed.data;

      if (result === undefined) {
        reject(new Error(error ?? `The ${kind} command failed.`));
      } else {
        resolve({ image, result });
      }
    };

    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error(`The ${kind} did not respond in time.`));
    }, timeoutMs);

    process.on("message", onMessage);
    process.once("disconnect", onAbort);
    context.signal?.addEventListener("abort", onAbort, { once: true });

    try {
      process.send?.(
        { ...command, id, sessionId, type: `code-${kind}-command` },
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
}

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
  async run(input, context) {
    // Longer than Electron's worst case: a frame capture, then a command.
    const { result } = await askDesktop(
      "browser",
      browserCommand.parse(input),
      context,
      30_000
    );

    return result;
  },
};

/** The simulator runs in the desktop app on this Mac, which starts the server. */
export function isDesktopSimulatorAvailable(): boolean {
  return (
    process.platform === "darwin" &&
    process.env.NAKAMA_DESKTOP_SIMULATOR === "1" &&
    process.connected === true
  );
}

const SIMULATOR_ACTIONS = [
  "devices",
  "launch",
  "screenshot",
  "inspect",
  "tap",
  "swipe",
  "type",
  "key",
  "home",
  "rotate",
] as const;

const SIMULATOR_KEYS = [
  "Backspace",
  "Delete",
  "Enter",
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
] as const;

const simulatorCommand = z.object({
  action: z.enum(SIMULATOR_ACTIONS),
  app: z.string().min(1).max(4096).optional(),
  device: z.string().min(1).max(200).optional(),
  key: z.enum(SIMULATOR_KEYS).optional(),
  label: z.string().min(1).max(500).optional(),
  text: z.string().min(1).max(256).optional(),
  toX: z.number().min(0).max(4096).optional(),
  toY: z.number().min(0).max(4096).optional(),
  x: z.number().min(0).max(4096).optional(),
  y: z.number().min(0).max(4096).optional(),
});

/** Chats whose turn used the simulator, so the desktop app must let it go. */
const simulatorSessions = new Set<string>();

const codeSimulatorTool: ToolDefinition = {
  description:
    "Run and control an iOS app in the iPhone Simulator panel of this Code session. Build the app for the simulator first, for example with xcodebuild and -destination 'platform=iOS Simulator,name=<iPhone>'. launch boots the iPhone, opens the panel, installs and starts the built .app, and returns a screenshot; without app it only opens the iPhone. When a call answers running, call it again with the same input to wait. inspect lists the elements on the screen with x,y,width,height frames; screenshot shows it. tap takes a label from inspect, or x and y; swipe goes from x,y to toX,toY. Both use the pixels of the last screenshot. type enters text in the focused field. The person can take control at any time.",
  name: "code_simulator",
  parameters: {
    additionalProperties: false,
    properties: {
      action: { enum: [...SIMULATOR_ACTIONS], type: "string" },
      app: {
        description:
          "launch: path of the built .app, in this project or its Xcode DerivedData.",
        type: "string",
      },
      device: {
        description:
          "launch: iPhone name from devices. Defaults to the open one.",
        type: "string",
      },
      key: { enum: [...SIMULATOR_KEYS], type: "string" },
      label: { type: "string" },
      text: { type: "string" },
      toX: { type: "number" },
      toY: { type: "number" },
      x: { type: "number" },
      y: { type: "number" },
    },
    required: ["action"],
    type: "object",
  },
  async run(input, context) {
    const { action, ...fields } = simulatorCommand.parse(input);
    const root = context.codingWorkspaceRoot;

    if (!root) {
      throw new Error("The simulator needs a Code session with a project.");
    }

    if (context.sessionId) {
      simulatorSessions.add(context.sessionId);
    }

    // The desktop app answers a launch in 40 s, and any other action sooner.
    const { image, result } = await askDesktop(
      "simulator",
      { action, fields: { ...fields, root } },
      context,
      60_000
    );

    return image
      ? { content: result, images: [{ data: image, mediaType: "image/jpeg" }] }
      : result;
  },
};

/** Lets the simulator go when the turn that used it is over. */
export function endCodeSimulatorTurn(sessionId: string): void {
  if (simulatorSessions.delete(sessionId) && process.connected) {
    process.send?.(
      { sessionId, type: "code-simulator-turn-ended" },
      (error) => {
        if (error) {
          console.error("Cannot release the simulator", error);
        }
      }
    );
  }
}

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
