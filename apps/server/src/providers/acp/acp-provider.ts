import * as acp from "@agentclientprotocol/sdk";
import type {
  AcpAgentConfig,
  ChatCompletionResult,
  GenerateChatInput,
  GenerateTextInput,
  GenerateTextResult,
  ProviderClient,
  StreamChatHandlers,
} from "@nakama/core";
import { NakamaApiError } from "@nakama/core";
import { resolveAcpAgentLaunch } from "./acp-agent-presets";
import {
  type AcpAgentProcess,
  settlesWithin,
  startAcpAgentProcess,
} from "./acp-agent-process";
import { isEditInsideFolder } from "./acp-edit-policy";
import {
  acpToolsListed,
  type CodexMcpCalls,
  isClaudeMcpToolPermission,
  isNakamaToolPermission,
  moveAcpToolAccess,
  setAcpTurn,
  trackCodexMcpCall,
} from "./acp-mcp-tools";
import {
  type AcpPlanMode,
  enterPlanMode,
  leavePlanMode,
  PLAN_READY_REPLY,
  type PlanTurn,
  planContext,
  planRequestSchema,
  savePlan,
  saveReplyPlan,
} from "./acp-plan-mode";
import { createAcpUpdateMapper } from "./acp-session-events";
import { changeOption, optionAccepts } from "./acp-session-settings";

const IDLE_TIMEOUT_MS = 10 * 60 * 1000;

export interface AcpProviderOptions {
  agent: AcpAgentConfig;
  /** Absolute path. The agent works here; Nakama never runs its own tools in it. */
  cwd: string;
  /** Extra variables for the agent process. */
  env?: Record<string, string>;
  /**
   * Claude also loads the MCP servers of the user's own Claude Code config, and
   * runs their tools. Only for a Code chat, where the agent works for the
   * person at this computer.
   */
  hostMcpServers?: boolean;
  /** Settings applied once when the agent session starts, such as the model and effort. */
  initialSettings?: Record<string, string>;
  mcpServers?: acp.McpServer[];
  plan?: AcpPlanMode;
  /** One chat session keeps one agent process, so the agent keeps its context between turns. */
  sessionKey: string;
}

export type UpdateMapper = ReturnType<typeof createAcpUpdateMapper>;

export interface LiveSession {
  agent: AcpAgentConfig;
  /** What plan mode replaced, by option ID. The next normal turn puts it back. */
  beforePlan: Map<string, string>;
  configOptions: acp.SessionConfigOption[];
  cwd: string;
  idleTimer: ReturnType<typeof setTimeout> | null;
  key: string;
  process: AcpAgentProcess;
  /** Read by the agent's callbacks, which keep working after a key move. */
  route: {
    codexCalls: CodexMcpCalls;
    commands: acp.AvailableCommand[];
    /** Settles when the agent first lists its slash commands, just after its session starts. */
    commandsListed: PromiseWithResolvers<void>;
    key: string;
    mapper: UpdateMapper | null;
    planTurn: PlanTurn | null;
  };
  sessionId: string | null;
  /** The system prompt goes out with the first turn only; the agent keeps it after that. */
  systemSent: boolean;
}

const liveSessions = new Map<string, LiveSession>();

interface StartInFlight {
  agent: AcpAgentConfig;
  cwd: string;
  started: Promise<LiveSession>;
  /** Shared by the calls that wait on each other. A stop or a start for another agent sets it. */
  token: StartToken;
}

interface StartToken {
  cancelled: boolean;
}

/** The latest start per chat key. A call for the same agent waits for it, so parallel calls share one agent. */
const startsInFlight = new Map<string, StartInFlight>();

/** An agent without slash commands never lists any, so nothing waits longer than this. */
const COMMANDS_TIMEOUT_MS = 3000;

const STOPPED_BEFORE_START = "The agent was stopped before it started.";

/**
 * Chat provider backed by an ACP agent. The agent runs its own model loop and
 * tools. Nakama sends the new user message, shows the streamed updates, and
 * gets the Nakama tools through `mcpServers`.
 */
export function createAcpProvider(options: AcpProviderOptions): ProviderClient {
  const generateChat = async (
    input: GenerateChatInput,
    handlers: StreamChatHandlers
  ): Promise<ChatCompletionResult> => {
    const prompt = lastUserText(input);

    if (!prompt) {
      throw new Error("ACP agent turns need a user message.");
    }

    const live = await ensureSession(options);
    // SAFETY: ensureSession sets sessionId before it returns the live session.
    const sessionId = live.sessionId as string;

    const plan = await options.plan?.read();
    const planning = plan?.planMode ? options.plan : undefined;

    const mapper = createAcpUpdateMapper(handlers);

    const planTurn: PlanTurn | null = planning
      ? { save: planning.save, saved: false }
      : null;

    // Before plan mode is on, so no settings change can undo it.
    live.route.mapper = mapper;
    live.route.planTurn = planTurn;

    const onAbort = () => {
      void live.process.connection.notify(acp.methods.agent.session.cancel, {
        sessionId,
      });
    };

    try {
      if (planning) {
        await enterPlanMode(live, planning.settings);
      } else {
        await leavePlanMode(live);
      }

      const system = live.systemSent ? "" : input.system.trim();

      // An agent runs a slash command only at the start of a prompt, so the
      // system prompt waits for the next turn.
      const isCommand =
        Boolean(system) && (await startsWithCommand(live, prompt));

      const text = [
        isCommand ? "" : system,
        prompt,
        planContext(input, plan, planning),
      ]
        .filter(Boolean)
        .join("\n\n");

      await acpToolsListed(live.key);

      // A stop until here has no prompt to cancel.
      input.signal?.throwIfAborted();
      input.signal?.addEventListener("abort", onAbort, { once: true });
      live.systemSent ||= !isCommand;
      setAcpTurn(live.key, {
        planMode: Boolean(planning),
        signal: input.signal,
      });

      const { stopReason } = await live.process.connection
        .request(acp.methods.agent.session.prompt, {
          prompt: [{ text, type: "text" }],
          sessionId,
        })
        .catch((error) => {
          // Claude can end the turn with an error when its plan is refused.
          // The plan is saved, so the turn is complete.
          if (planTurn?.saved && error instanceof acp.RequestError) {
            return { stopReason: "cancelled" as const };
          }

          throw error;
        });

      if (planTurn && planning?.planIsReply && stopReason === "end_turn") {
        await saveReplyPlan(planTurn, mapper);
      }

      if (planTurn?.failure) {
        throw planTurn.failure;
      }
    } finally {
      input.signal?.removeEventListener("abort", onAbort);

      // A turn that timed out can end after the next one started.
      if (live.route.mapper === mapper) {
        setAcpTurn(live.key, {});
        live.route.mapper = null;
        live.route.planTurn = null;
        live.route.codexCalls.clear();
        scheduleIdleStop(live);
      }
    }

    if (planTurn?.saved && !mapper.assistantText().trim()) {
      mapper.addText(PLAN_READY_REPLY);
    }

    const content = mapper.assistantText();

    return {
      // The text after the last step is the answer. Earlier text is saved with its step.
      assistantMessage: { content: mapper.finalText(), role: "assistant" },
      completedToolCalls: mapper.completedToolCalls(),
      content,
      toolCalls: [],
    };
  };

  return {
    generateChat: (input) => generateChat(input, { onChunk: () => {} }),
    generateText: async (
      input: GenerateTextInput
    ): Promise<GenerateTextResult> => {
      throw new Error(
        `ACP agents do not generate text for ${input.format ?? "titles"} requests. Configure a text provider for this profile.`
      );
    },
    name: "acp",
    streamChat: generateChat,
  };
}

/**
 * The agent's own settings for this chat, such as model and reasoning effort.
 * Starts the agent and its session if they are not running yet.
 */
export async function getAcpConfigOptions(
  options: AcpProviderOptions
): Promise<acp.SessionConfigOption[]> {
  const live = await ensureSession(options);

  return live.configOptions;
}

/** The agent's own slash commands, such as Claude Code's `/review`. */
export async function getAcpCommands(
  options: AcpProviderOptions
): Promise<acp.AvailableCommand[]> {
  return listedCommands(await ensureSession(options));
}

export async function listedCommands(
  live: LiveSession
): Promise<acp.AvailableCommand[]> {
  await settlesWithin(live.route.commandsListed.promise, COMMANDS_TIMEOUT_MS);

  return live.route.commands;
}

async function startsWithCommand(
  live: LiveSession,
  prompt: string
): Promise<boolean> {
  const name = /^\/(\S+)/.exec(prompt)?.[1];

  return name
    ? (await listedCommands(live)).some((command) => command.name === name)
    : false;
}

/** Changes one agent setting, such as the model, for the rest of this chat. */
export async function setAcpConfigOption(
  options: AcpProviderOptions,
  configId: string,
  value: string
): Promise<acp.SessionConfigOption[]> {
  const live = await ensureSession(options);

  if (live.beforePlan.has(configId)) {
    if (live.route.planTurn) {
      throw new NakamaApiError("Wait until the agent finishes the plan.", 409);
    }

    live.beforePlan.set(configId, value);
  }

  await changeOption(live, configId, value);

  return live.configOptions;
}

/**
 * Moves a running agent from a draft key to a chat's key, so the settings the
 * user picked before the first message stay on the agent that answers it.
 * Returns false when there is no draft agent or the chat already has one.
 */
export function adoptAcpDraftSession(
  draftKey: string,
  sessionKey: string
): boolean {
  const draft = liveSessions.get(draftKey);

  if (!draft || liveSessions.has(sessionKey)) {
    return false;
  }

  liveSessions.delete(draftKey);
  draft.key = sessionKey;
  draft.route.key = sessionKey;
  liveSessions.set(sessionKey, draft);
  moveAcpToolAccess(draftKey, sessionKey);

  return true;
}

/** Stops the agent for one chat session. Call when the chat is closed. */
export function stopAcpSession(sessionKey: string): void {
  // A start still in flight kills its agent when it ends, and the calls
  // waiting behind it do not start another.
  const starting = startsInFlight.get(sessionKey);

  if (starting) {
    starting.token.cancelled = true;
    startsInFlight.delete(sessionKey);
  }

  const live = liveSessions.get(sessionKey);

  if (live) {
    stopLive(live);
  }
}

function stopLive(live: LiveSession): void {
  if (live.idleTimer) {
    clearTimeout(live.idleTimer);
  }

  live.process.kill();
  liveSessions.delete(live.key);
}

/** Returns a live agent session with an ACP session id, starting either if needed. */
export function ensureSession(
  options: AcpProviderOptions
): Promise<LiveSession> {
  const key = options.sessionKey;
  const previous = startsInFlight.get(key);

  const shared =
    previous && sameAgent(previous, options) ? previous : undefined;

  // A start for another agent is not waited for: it may never answer. It is
  // cancelled, so it kills its agent when it ends and does not store it.
  if (previous && !shared) {
    previous.token.cancelled = true;
  }

  const token = shared?.token ?? { cancelled: false };
  const start = () => openSession(options, token);

  // A failed start already gave its caller the error, so this call tries again.
  const started = shared ? shared.started.then(start, start) : start();

  const entry = { agent: options.agent, cwd: options.cwd, started, token };

  startsInFlight.set(key, entry);

  const forget = () => {
    if (startsInFlight.get(key) === entry) {
      startsInFlight.delete(key);
    }
  };

  started.then(forget, forget);

  return started;
}

async function openSession(
  options: AcpProviderOptions,
  token: StartToken
): Promise<LiveSession> {
  if (token.cancelled) {
    throw new Error(STOPPED_BEFORE_START);
  }

  const live = await getOrStartProcess(options, token);

  try {
    if (live.sessionId === null) {
      const created = await live.process.connection.request(
        acp.methods.agent.session.new,
        {
          // Claude's agent also loads every MCP server of the host's own Claude
          // Code config (user settings, plugins, claude.ai connectors), so a
          // profile could reach tools it never attached. Strict keeps it to the
          // servers below. Other agents ignore this `_meta`.
          _meta: {
            claudeCode: {
              options: { strictMcpConfig: !options.hostMcpServers },
            },
          },
          cwd: options.cwd,
          mcpServers: options.mcpServers ?? [],
        }
      );

      live.sessionId = created.sessionId;
      live.configOptions = created.configOptions ?? [];
      await applyInitialSettings(live, options.initialSettings ?? {});
    }
  } finally {
    // A settings read starts an agent too, and may never be followed by a
    // prompt. Arm the idle stop here so that agent does not run forever.
    scheduleIdleStop(live);
  }

  return live;
}

/**
 * Applies the profile's saved choices to a new agent session. A value the agent
 * no longer offers is skipped, so an old choice never fails a new chat.
 */
async function applyInitialSettings(
  live: LiveSession,
  settings: Record<string, string>
): Promise<void> {
  for (const [key, value] of Object.entries(settings)) {
    // A Code chat saves its choice by category: each agent names its own ids.
    const option =
      live.configOptions.find((item) => item.id === key) ??
      live.configOptions.find((item) => item.category === key);

    if (
      option?.type !== "select" ||
      !option.options.some(optionAccepts(value))
    ) {
      continue;
    }

    await changeOption(live, option.id, value);
  }
}

async function getOrStartProcess(
  options: AcpProviderOptions,
  token: StartToken
): Promise<LiveSession> {
  const existing = liveSessions.get(options.sessionKey);

  if (existing && sameAgent(existing, options)) {
    return existing;
  }

  if (existing) {
    // Not stopAcpSession: that would cancel this start too.
    stopLive(existing);
  }

  const route: LiveSession["route"] = {
    codexCalls: new Map(),
    commands: [],
    commandsListed: Promise.withResolvers(),
    key: options.sessionKey,
    mapper: null,
    planTurn: null,
  };

  const launch = resolveAcpAgentLaunch(options.agent);

  const process = await startAcpAgentProcess(
    {
      ...launch,
      cwd: options.cwd,
      env: { ...launch.env, ...options.env },
      urlElicitation: options.hostMcpServers && canOpenOnDesktop(),
    },
    acp
      .client()
      .onRequest(
        acp.methods.client.session.requestPermission,
        async ({ params }) => {
          const plan = planRequestSchema.safeParse(params.toolCall);

          // Refused below, which ends the turn. The user approves the saved plan
          // in Nakama, and the agent builds it in a new turn.
          if (plan.success && route.planTurn && route.mapper) {
            await savePlan(
              route.planTurn,
              route.mapper,
              params.toolCall.toolCallId,
              plan.data.rawInput.plan
            );
          }

          // Approved: the chat's own Nakama tools, and edits to files inside the
          // profile folder. Commands and edits outside the folder are denied.
          // A Code chat also runs the tools of the user's own MCP servers.
          // A plan turn approves nothing.
          const approve =
            !route.planTurn &&
            (isNakamaToolPermission(route.key, params, route.codexCalls) ||
              (options.hostMcpServers && isClaudeMcpToolPermission(params)) ||
              isEditInsideFolder(options.cwd, params.toolCall));

          const choice = params.options.find((option) =>
            approve
              ? option.kind === "allow_once"
              : option.kind === "reject_once" || option.kind === "reject_always"
          );

          return choice
            ? { outcome: { optionId: choice.optionId, outcome: "selected" } }
            : { outcome: { outcome: "cancelled" } };
        }
      )
      .onRequest(acp.methods.client.elicitation.create, ({ params }) => ({
        action:
          options.hostMcpServers && openMcpSignIn(params)
            ? ("accept" as const)
            : ("decline" as const),
      }))
      .onNotification(acp.methods.client.session.update, ({ params }) => {
        if (params.update.sessionUpdate === "available_commands_update") {
          route.commands = params.update.availableCommands;
          route.commandsListed.resolve();

          return;
        }

        trackCodexMcpCall(route.codexCalls, params.update);
        route.mapper?.handle(params);
      })
  );

  // Stopped, or another agent started for this chat, while this one started.
  if (token.cancelled) {
    process.kill();
    throw new Error(STOPPED_BEFORE_START);
  }

  const session: LiveSession = {
    agent: options.agent,
    beforePlan: new Map(),
    configOptions: [],
    cwd: options.cwd,
    idleTimer: null,
    key: options.sessionKey,
    process,
    route,
    sessionId: null,
    systemSent: false,
  };

  liveSessions.set(options.sessionKey, session);
  void process.exited.then(() => {
    if (liveSessions.get(session.key) === session) {
      liveSessions.delete(session.key);
    }
  });

  return session;
}

function canOpenOnDesktop(): boolean {
  return Boolean(process.send && process.connected);
}

/**
 * Opens an MCP server's sign-in page in the user's browser. The agent keeps
 * the callback listener on this computer, and connects the server after it.
 */
function openMcpSignIn(request: acp.CreateElicitationRequest): boolean {
  // An MCP server can also ask to open a page of its own. Only the sign-in
  // that claude-agent-acp starts after `/mcp reconnect` is accepted.
  if (
    !(
      acp.CreateElicitationRequest.isUrl(request) &&
      request.elicitationId.startsWith("mcp-oauth-") &&
      /^https?:\/\//i.test(request.url) &&
      canOpenOnDesktop()
    )
  ) {
    return false;
  }

  process.send?.({ type: "nakama:open-url", url: request.url });

  return true;
}

function scheduleIdleStop(live: LiveSession): void {
  if (live.idleTimer) {
    clearTimeout(live.idleTimer);
  }

  live.idleTimer = setTimeout(() => {
    // A mapper means a turn is running. Its end arms the timer again.
    if (liveSessions.get(live.key) === live && !live.route.mapper) {
      stopLive(live);
    }
  }, IDLE_TIMEOUT_MS);
  live.idleTimer.unref?.();
}

function sameAgent(
  live: Pick<LiveSession, "agent" | "cwd">,
  options: AcpProviderOptions
): boolean {
  return (
    live.cwd === options.cwd &&
    live.agent.command === options.agent.command &&
    live.agent.args.join("\u0000") === options.agent.args.join("\u0000")
  );
}

function lastUserText(input: GenerateChatInput): string {
  for (let index = input.messages.length - 1; index >= 0; index -= 1) {
    const message = input.messages[index];

    if (message?.role !== "user") {
      continue;
    }

    const content = message.content;

    if (!Array.isArray(content)) {
      return content;
    }

    return content
      .map((part) => {
        if (part.type === "text") {
          return part.text;
        }

        // The agent gets text only, so a text file goes in with its name and
        // every other file is named, never dropped without a word.
        if (part.type === "document") {
          return part.mediaType.startsWith("text/")
            ? `[File: ${part.filename}]\n${Buffer.from(part.data, "base64").toString("utf8")}`
            : `[File: ${part.filename} (${part.mediaType}) is attached, but its contents cannot be sent to this agent.]`;
        }

        if (part.type === "image") {
          return part.description
            ? `[Image: ${part.description}]`
            : "[An image is attached, but it cannot be sent to this agent.]";
        }

        return "";
      })
      .filter(Boolean)
      .join("\n");
  }

  return "";
}
