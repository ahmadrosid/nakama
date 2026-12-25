import { randomUUID } from "node:crypto";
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
import { resolveAcpAgentLaunch } from "./acp-agent-presets";
import {
  type AcpAgentProcess,
  settlesWithin,
  startAcpAgentProcess,
} from "./acp-agent-process";
import { isEditInsideFolder } from "./acp-edit-policy";
import {
  type CodexMcpCalls,
  isNakamaToolPermission,
  moveAcpToolAccess,
  setAcpTurnSignal,
  trackCodexMcpCall,
} from "./acp-mcp-tools";
import { createAcpUpdateMapper } from "./acp-session-events";
import { toAcpSessionSettings } from "./acp-session-settings";

const IDLE_TIMEOUT_MS = 10 * 60 * 1000;

export interface AcpProviderOptions {
  agent: AcpAgentConfig;
  /** Absolute path. The agent works here; Nakama never runs its own tools in it. */
  cwd: string;
  /** Extra variables for the agent process. */
  env?: Record<string, string>;
  /** Settings applied once when the agent session starts, such as the model and effort. */
  initialSettings?: Record<string, string>;
  mcpServers?: acp.McpServer[];
  /** One chat session keeps one agent process, so the agent keeps its context between turns. */
  sessionKey: string;
}

type UpdateMapper = ReturnType<typeof createAcpUpdateMapper>;

interface LiveSession {
  agent: AcpAgentConfig;
  configOptions: acp.SessionConfigOption[];
  cwd: string;
  idleTimer: ReturnType<typeof setTimeout> | null;
  key: string;
  process: AcpAgentProcess;
  /** Read by the agent's callbacks, which keep working after a key move. */
  route: {
    codexCalls: CodexMcpCalls;
    key: string;
    mapper: UpdateMapper | null;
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

    const text =
      !live.systemSent && input.system.trim()
        ? `${input.system.trim()}\n\n${prompt}`
        : prompt;

    live.systemSent = true;

    const mapper = createAcpUpdateMapper(handlers);
    live.route.mapper = mapper;

    const onAbort = () => {
      void live.process.connection.notify(acp.methods.agent.session.cancel, {
        sessionId,
      });
    };

    input.signal?.addEventListener("abort", onAbort, { once: true });
    setAcpTurnSignal(live.key, input.signal);

    try {
      await live.process.connection.request(acp.methods.agent.session.prompt, {
        prompt: [{ text, type: "text" }],
        sessionId,
      });
    } finally {
      input.signal?.removeEventListener("abort", onAbort);
      setAcpTurnSignal(live.key, undefined);
      live.route.mapper = null;
      live.route.codexCalls.clear();
      scheduleIdleStop(live);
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

const MODEL_READ_TIMEOUT_MS = 60_000;

const MODEL_SWITCH_TIMEOUT_MS = 20_000;

/** How long a stopped agent gets to exit. It normally takes milliseconds. */
const MODEL_STOP_TIMEOUT_MS = 3000;

/**
 * Starts the agent once to read the models it offers, then stops it. A coding
 * agent provider keeps this list, so the model picker does not start an agent.
 */
interface AcpAgentModel {
  /** The reasoning effort levels the agent offers with this model; empty when none. */
  efforts: Array<{ id: string; name: string }>;
  id: string;
  name: string;
}

export interface AcpAgentModelList {
  /** The model the agent starts on by itself, when it names one. */
  currentModelId: string | null;
  models: AcpAgentModel[];
}

export async function readAcpAgentModels(
  agent: AcpAgentConfig,
  cwd: string,
  /** Tests pass short deadlines. */
  deadlines: { startMs: number; switchMs: number } = {
    startMs: MODEL_READ_TIMEOUT_MS,
    switchMs: MODEL_SWITCH_TIMEOUT_MS,
  }
): Promise<AcpAgentModelList> {
  const options = { agent, cwd, sessionKey: `models:${randomUUID()}` };

  const start = ensureSession(options);

  try {
    return await listModelsWithEfforts(options, start, deadlines);
  } finally {
    stopAcpSession(options.sessionKey);

    // The caller removes `cwd` next, and Windows keeps a running agent's folder.
    await settlesWithin(
      start.then(
        (live) => live.process.exited,
        () => undefined
      ),
      MODEL_STOP_TIMEOUT_MS
    );
  }
}

/**
 * Each step gets its own deadline: an agent with many models takes many
 * steps. A step that ends after its deadline stops the agent it started.
 */
async function withStepDeadline<T>(
  step: Promise<T>,
  ms: number,
  message: string,
  sessionKey: string
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    return await Promise.race([
      step,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const stop = () => stopAcpSession(sessionKey);
          void step.then(stop, stop);
          reject(new Error(message));
        }, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** JSON-RPC invalid params and internal error: how an agent refuses a model. */
const REFUSED_SWITCH_CODES = new Set([-32_602, -32_603]);

/** Each model's effort levels: the agent may offer other levels per model. */
async function listModelsWithEfforts(
  options: AcpProviderOptions,
  start: Promise<LiveSession>,
  deadlines: { startMs: number; switchMs: number }
): Promise<AcpAgentModelList> {
  const { configOptions } = await withStepDeadline(
    start,
    deadlines.startMs,
    `The agent did not start in ${deadlines.startMs / 1000} seconds.`,
    options.sessionKey
  );

  const model = toAcpSessionSettings(configOptions).find(
    (setting) => setting.category === "model"
  );

  const models: AcpAgentModel[] = [];

  for (const option of model?.options ?? []) {
    let current = configOptions;

    if (model && option.value !== model.currentValue) {
      try {
        current = await withStepDeadline(
          setAcpConfigOption(options, model.id, option.value),
          deadlines.switchMs,
          `The agent did not switch to ${option.name} in ${deadlines.switchMs / 1000} seconds.`,
          options.sessionKey
        );
      } catch (error) {
        // The agent refused this model (Claude Code: a plan without it), so
        // the account cannot use it. A missed deadline, a lost session, an
        // auth error or a cancel still fails the read.
        if (
          error instanceof acp.RequestError &&
          REFUSED_SWITCH_CODES.has(error.code)
        ) {
          console.warn(`The agent refused to switch to ${option.name}:`, error);
          continue;
        }

        throw error;
      }
    }

    const effort = toAcpSessionSettings(current).find(
      (setting) => setting.category === "thought_level"
    );

    models.push({
      efforts:
        effort?.options.map((entry) => ({
          id: entry.value,
          name: entry.name,
        })) ?? [],
      id: option.value,
      name: option.name,
    });
  }

  return { currentModelId: model?.currentValue ?? null, models };
}

/** Changes one agent setting, such as the model, for the rest of this chat. */
export async function setAcpConfigOption(
  options: AcpProviderOptions,
  configId: string,
  value: string
): Promise<acp.SessionConfigOption[]> {
  const live = await ensureSession(options);
  // SAFETY: ensureSession sets sessionId before it returns the live session.
  const sessionId = live.sessionId as string;

  const response = await live.process.connection.request(
    acp.methods.agent.session.setConfigOption,
    { configId, sessionId, value }
  );

  live.configOptions = response.configOptions;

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
function ensureSession(options: AcpProviderOptions): Promise<LiveSession> {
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
          // Code config (user settings, plugins, claude.ai connectors), so the
          // profile could reach tools it never attached. Strict keeps it to the
          // servers below. Other agents ignore this `_meta`.
          _meta: { claudeCode: { options: { strictMcpConfig: true } } },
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

    const response = await live.process.connection.request(
      acp.methods.agent.session.setConfigOption,
      {
        configId: option.id,
        // SAFETY: ensureSession sets sessionId before this runs.
        sessionId: live.sessionId as string,
        value,
      }
    );

    live.configOptions = response.configOptions;
  }
}

function optionAccepts(
  value: string
): (
  entry: { value: string } | { options: Array<{ value: string }> }
) => boolean {
  return (entry) =>
    "options" in entry
      ? entry.options.some((item) => item.value === value)
      : entry.value === value;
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
    key: options.sessionKey,
    mapper: null,
  };

  const launch = resolveAcpAgentLaunch(options.agent);

  const process = await startAcpAgentProcess(
    {
      ...launch,
      cwd: options.cwd,
      env: { ...launch.env, ...options.env },
    },
    acp
      .client()
      .onRequest(acp.methods.client.session.requestPermission, ({ params }) => {
        // Approved: the chat's own Nakama tools, and edits to files inside the
        // profile folder. Commands and edits outside the folder are denied.
        const approve =
          isNakamaToolPermission(route.key, params, route.codexCalls) ||
          isEditInsideFolder(options.cwd, params.toolCall);

        const choice = params.options.find((option) =>
          approve
            ? option.kind === "allow_once"
            : option.kind === "reject_once" || option.kind === "reject_always"
        );

        return choice
          ? { outcome: { optionId: choice.optionId, outcome: "selected" } }
          : { outcome: { outcome: "cancelled" } };
      })
      .onNotification(acp.methods.client.session.update, ({ params }) => {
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
