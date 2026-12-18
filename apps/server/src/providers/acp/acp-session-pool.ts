import { realpathSync } from "node:fs";
import * as acp from "@agentclientprotocol/sdk";
import {
  type AcpAgentConfig,
  type CodeAgentSelection,
  type CodingAgentId,
  NakamaApiError,
} from "@nakama/core";
import { resolveAcpAgentLaunch } from "./acp-agent-presets";
import {
  type AcpAgentProcess,
  startAcpAgentProcess,
} from "./acp-agent-process";
import { folderId, isEditInsideFolder } from "./acp-edit-policy";
import { isNakamaToolPermission, moveAcpToolAccess } from "./acp-mcp-tools";
import type { createAcpUpdateMapper } from "./acp-session-events";

const IDLE_TIMEOUT_MS = 10 * 60 * 1000;

const CODE_SESSION_START_TIMEOUT_MS = 60_000;

/**
 * Code chats keep at most this many agents running, apart from Agent Mode's:
 * two projects can work side by side, and each vendor CLI is a large process.
 */
const CODE_AGENT_LIMIT = 2;

export interface AcpProviderOptions {
  agent: AcpAgentConfig;
  checkCodeAccess?: () => Promise<void>;
  /**
   * A Code chat's model and effort. They are set by category when the agent
   * session starts and must hold: an agent that does not take them is
   * stopped, so no turn runs on the agent's own default. A Code chat's agent
   * also counts toward CODE_AGENT_LIMIT.
   */
  codeChoice?: CodeAgentSelection;
  /** Absolute path. The agent works here; Nakama never runs its own tools in it. */
  cwd: string;
  /** Settings applied once when the agent session starts, such as the model and effort. */
  initialSettings?: Record<string, string>;
  mcpServers?: acp.McpServer[];
  /** One chat session keeps one agent process, so the agent keeps its context between turns. */
  sessionKey: string;
}

type UpdateMapper = ReturnType<typeof createAcpUpdateMapper>;

export interface LiveSession {
  agent: AcpAgentConfig;
  codeChoice?: CodeAgentSelection;
  configOptions: acp.SessionConfigOption[];
  cwd: string;
  /** A Code agent's folder when it started. It works only while that folder is at `cwd`. */
  cwdId: string | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
  key: string;
  lastUsedAt: number;
  /** A stop with a reason, such as a removed project, ends the turn with it. */
  onStop?: (reason?: NakamaApiError) => void;
  process: AcpAgentProcess;
  restarted: boolean;
  /** Read by the agent's callbacks, which keep working after a key move. */
  route: { key: string; mapper: UpdateMapper | null };
  sessionId: string | null;
  /** The system prompt goes out with the first turn only; the agent keeps it after that. */
  systemSent: boolean;
}

const liveSessions = new Map<string, LiveSession>();

const stoppingCodeAgents = new Set<Promise<void>>();

const activeCodeTurns = new Set<string>();

interface StartInFlight {
  agent: AcpAgentConfig;
  codeChoice?: CodeAgentSelection;
  cwd: string;
  started: Promise<LiveSession>;
  /**
   * Shared by the calls that wait on each other. A stop or a start for
   * another agent aborts it, which also ends an agent's `initialize`.
   */
  token: AbortController;
}

/** The latest start per chat key. A call for the same agent waits for it, so parallel calls share one agent. */
const startsInFlight = new Map<string, StartInFlight>();

export const STOPPED_BEFORE_START = "The agent was stopped before it started.";

const PROJECT_GONE = "This project is gone or no longer in Code mode.";

export function reserveCodeTurn(key: string) {
  if (activeCodeTurns.has(key)) {
    throw new NakamaApiError("This coding agent is already working.", 409);
  }

  activeCodeTurns.add(key);

  return () => activeCodeTurns.delete(key);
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

export function acpContextWasReset(sessionKey: string): boolean {
  const live = liveSessions.get(sessionKey);

  return live ? live.restarted : !startsInFlight.has(sessionKey);
}

/** Revoke only Code sessions. Agent Mode profiles have independent settings. */
export function stopDisabledCodeAgents(
  agent: CodingAgentId,
  enabled: string[]
): void {
  for (const [key, { codeChoice }] of [...startsInFlight, ...liveSessions]) {
    if (codeChoice?.agent === agent && !enabled.includes(codeChoice.modelId)) {
      stopAcpSession(
        key,
        new NakamaApiError(
          "The agent or model for this chat is no longer enabled.",
          409
        )
      );
    }
  }
}

/** Stops the Code agents that work in a folder, and those still starting there. */
export function stopCodeAgentsIn(folder: string): void {
  const gone = new NakamaApiError(PROJECT_GONE, 409);

  for (const [key, { codeChoice, cwd }] of [
    ...startsInFlight,
    ...liveSessions,
  ]) {
    if (codeChoice && cwd === folder) {
      stopAcpSession(key, gone);
    }
  }
}

/**
 * Start cleanup synchronously for process exit. Normal shutdown also waits for
 * agents that need the forced stop after SIGTERM, including pending starts.
 */
export async function stopAllAcpSessions(): Promise<void> {
  const pending = [
    ...stoppingCodeAgents,
    ...Array.from(startsInFlight.values(), ({ started }) => started),
    ...Array.from(liveSessions.values(), ({ process }) => process.exited),
  ];

  for (const key of new Set([
    ...liveSessions.keys(),
    ...startsInFlight.keys(),
  ])) {
    stopAcpSession(key);
  }

  if (pending.length) {
    let timer: ReturnType<typeof setTimeout> | undefined;

    try {
      await Promise.race([
        Promise.allSettled(pending),
        new Promise((resolve) => {
          timer = setTimeout(resolve, 4000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Stops the agent for one chat session. Call when the chat is closed. */
export function stopAcpSession(
  sessionKey: string,
  reason?: NakamaApiError
): void {
  // A start still in flight kills its agent when it ends, and the calls
  // waiting behind it do not start another.
  const starting = startsInFlight.get(sessionKey);

  const live = liveSessions.get(sessionKey);

  if (starting) {
    starting.token.abort(reason);

    // During initialize there is no LiveSession to count or await at shutdown.
    // Keep its slot until the start finishes terminating the child.
    if (!starting.codeChoice || live) {
      startsInFlight.delete(sessionKey);
    }
  }

  if (live) {
    stopLive(live, reason);
  }
}

export function stopLive(
  live: LiveSession,
  reason?: NakamaApiError
): Promise<boolean> {
  if (live.idleTimer) {
    clearTimeout(live.idleTimer);
  }

  live.onStop?.(reason);

  if (liveSessions.get(live.key) === live) {
    liveSessions.delete(live.key);

    if (live.codeChoice) {
      const { exited } = live.process;
      stoppingCodeAgents.add(exited);
      void exited.then(() => stoppingCodeAgents.delete(exited));
    }
  }

  return live.process.kill();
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
    previous.token.abort();
  }

  const token = shared?.token ?? new AbortController();

  // A stop with a reason, such as a removed project, ends the start with it.
  const start = async () => {
    try {
      return await openSession(options, token);
    } catch (error) {
      throw token.signal.reason instanceof NakamaApiError
        ? token.signal.reason
        : error;
    }
  };

  // A failed start already gave its caller the error, so this call tries again.
  const started = shared ? shared.started.then(start, start) : start();

  const entry = {
    agent: options.agent,
    codeChoice: options.codeChoice,
    cwd: options.cwd,
    started,
    token,
  };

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
  token: AbortController
): Promise<LiveSession> {
  if (token.signal.aborted) {
    throw new Error(STOPPED_BEFORE_START);
  }

  // The project or model can be removed while the chat loads its history.
  // Recheck on every attempt, with the start registered for cancellation.
  if (options.checkCodeAccess) {
    await options.checkCodeAccess();
    token.signal.throwIfAborted();
  }

  const live = await getOrStartProcess(options, token);
  let deadline: ReturnType<typeof setTimeout> | undefined;

  if (options.codeChoice) {
    deadline = setTimeout(() => stopLive(live), CODE_SESSION_START_TIMEOUT_MS);
  }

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

      if (!options.codeChoice) {
        await applyInitialSettings(live, options.initialSettings ?? {});
      }
    }

    if (options.codeChoice) {
      await applyCodeChoice(live, live.sessionId, options.codeChoice);
    }
  } catch (error) {
    if (options.codeChoice) {
      stopLive(live);
    }

    throw error;
  } finally {
    clearTimeout(deadline);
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
  for (const [configId, value] of Object.entries(settings)) {
    const option = live.configOptions.find((item) => item.id === configId);

    if (
      option?.type !== "select" ||
      !option.options.some(optionAccepts(value))
    ) {
      continue;
    }

    const response = await live.process.connection.request(
      acp.methods.agent.session.setConfigOption,
      {
        configId,
        // SAFETY: ensureSession sets sessionId before this runs.
        sessionId: live.sessionId as string,
        value,
      }
    );

    live.configOptions = response.configOptions;
  }
}

/**
 * Sets a Code chat's model, then its effort, by the category the agent gives
 * each setting: a config id such as `model` is the agent's own name. Both
 * must then read back as set.
 */
async function applyCodeChoice(
  live: LiveSession,
  sessionId: string,
  choice: CodeAgentSelection
): Promise<void> {
  const wanted = [
    ["model", choice.modelId],
    ...(choice.effort === undefined
      ? []
      : [["thought_level", choice.effort] as const]),
  ] as const;

  for (const [category, value] of wanted) {
    const option = selectByCategory(live, category);

    if (!option?.options.some(optionAccepts(value))) {
      throw new NakamaApiError(
        category === "model"
          ? "The coding agent no longer offers this chat's model. Start a new chat and pick a model again."
          : "The coding agent no longer offers this chat's effort. Start a new chat and pick a model again.",
        409
      );
    }

    if (option.currentValue !== value) {
      const response = await live.process.connection.request(
        acp.methods.agent.session.setConfigOption,
        { configId: option.id, sessionId, value }
      );

      live.configOptions = response.configOptions;
    }
  }

  for (const [category, value] of wanted) {
    if (selectByCategory(live, category)?.currentValue !== value) {
      throw new NakamaApiError(
        "The coding agent did not switch to this chat's model. Start a new chat and pick a model again.",
        409
      );
    }
  }
}

function selectByCategory(
  live: LiveSession,
  category: "model" | "thought_level"
) {
  const option = live.configOptions.find(
    (entry) => entry.type === "select" && entry.category === category
  );

  return option?.type === "select" ? option : undefined;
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
  token: AbortController
): Promise<LiveSession> {
  const existing = liveSessions.get(options.sessionKey);

  if (existing && sameAgent(existing, options)) {
    if (existing.cwdId === null || existing.cwdId === folderId(options.cwd)) {
      return existing;
    }

    // Another folder took the project's path: the agent works in the old one.
    stopLive(existing);
    throw new NakamaApiError(PROJECT_GONE, 409);
  }

  if (existing) {
    // Not stopAcpSession: that would cancel this start too.
    stopLive(existing);
  }

  if (options.codeChoice) {
    await makeRoomForCodeAgent(options.sessionKey);
    token.signal.throwIfAborted();
  }

  const editRoot = options.codeChoice ? options.cwd : realpathSync(options.cwd);
  const cwdId = options.codeChoice ? folderId(options.cwd) : null;

  if (options.codeChoice && !cwdId) {
    throw new NakamaApiError(PROJECT_GONE, 409);
  }

  const route: LiveSession["route"] = { key: options.sessionKey, mapper: null };

  const process = await startAcpAgentProcess(
    {
      ...resolveAcpAgentLaunch(options.agent),
      cwd: options.cwd,
    },
    acp
      .client()
      .onRequest(acp.methods.client.session.requestPermission, ({ params }) => {
        // Approved: the chat's own Nakama tools, and edits to files inside the
        // profile folder. Commands and edits outside the folder are denied,
        // and so are a Code agent's edits once another folder takes its path.
        const approve =
          (!options.codeChoice &&
            isNakamaToolPermission(route.key, params.toolCall)) ||
          (isEditInsideFolder(editRoot, params.toolCall) &&
            (!options.codeChoice || folderId(editRoot) === cwdId));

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
        const live = liveSessions.get(route.key);

        if (
          live?.route === route &&
          live.sessionId === params.sessionId &&
          params.update.sessionUpdate === "config_option_update"
        ) {
          live.configOptions = params.update.configOptions;
        }

        route.mapper?.handle(params);
      }),
    token.signal
  );

  // Stopped, or another agent started for this chat, while this one started.
  if (token.signal.aborted) {
    await process.kill();
    throw new Error(STOPPED_BEFORE_START);
  }

  const session: LiveSession = {
    agent: options.agent,
    codeChoice: options.codeChoice,
    configOptions: [],
    cwd: options.cwd,
    cwdId,
    idleTimer: null,
    key: options.sessionKey,
    lastUsedAt: Date.now(),
    process,
    route,
    sessionId: null,
    systemSent: false,
    restarted: false,
  };

  liveSessions.set(options.sessionKey, session);
  void process.exited.then(() => {
    session.onStop?.();

    if (session.idleTimer) {
      clearTimeout(session.idleTimer);
    }

    if (liveSessions.get(session.key) === session) {
      liveSessions.delete(session.key);
    }
  });

  return session;
}

async function makeRoomForCodeAgent(sessionKey: string): Promise<void> {
  const running = [...liveSessions.values()].filter(
    (live) => live.codeChoice && live.key !== sessionKey
  );

  const starting = [...startsInFlight.entries()].filter(
    ([key, start]) =>
      start.codeChoice && key !== sessionKey && !liveSessions.has(key)
  );

  if (
    running.length + starting.length + stoppingCodeAgents.size <
    CODE_AGENT_LIMIT
  ) {
    return;
  }

  const idle = running
    .filter(
      (live) => !(activeCodeTurns.has(live.key) || startsInFlight.has(live.key))
    )
    .sort((a, b) => a.lastUsedAt - b.lastUsedAt)[0];

  if (!(idle && (await stopLive(idle)))) {
    throw new NakamaApiError(
      `${CODE_AGENT_LIMIT} coding agents are already working. Wait for one to finish, or stop it.`,
      429
    );
  }
}

export function scheduleIdleStop(live: LiveSession): void {
  if (live.idleTimer) {
    clearTimeout(live.idleTimer);
  }

  if (liveSessions.get(live.key) !== live) {
    return;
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
  live: Pick<LiveSession, "agent" | "cwd" | "codeChoice">,
  options: AcpProviderOptions
): boolean {
  return (
    live.codeChoice?.agent === options.codeChoice?.agent &&
    live.codeChoice?.modelId === options.codeChoice?.modelId &&
    live.codeChoice?.effort === options.codeChoice?.effort &&
    live.cwd === options.cwd &&
    live.agent.command === options.agent.command &&
    live.agent.args.join("\u0000") === options.agent.args.join("\u0000")
  );
}
