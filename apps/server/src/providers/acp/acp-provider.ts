import { randomUUID } from "node:crypto";
import * as acp from "@agentclientprotocol/sdk";
import {
  type AcpAgentConfig,
  type ChatCompletionResult,
  CODING_AGENT_LABELS,
  type GenerateChatInput,
  type GenerateTextInput,
  type GenerateTextResult,
  NakamaApiError,
  type ProviderClient,
  type StreamChatHandlers,
} from "@nakama/core";
import { settlesWithin } from "./acp-agent-process";
import { createAcpUpdateMapper } from "./acp-session-events";
import {
  type AcpProviderOptions,
  ensureSession,
  type LiveSession,
  reserveCodeTurn,
  STOPPED_BEFORE_START,
  scheduleIdleStop,
  stopAcpSession,
  stopLive,
} from "./acp-session-pool";
import { toAcpSessionSettings } from "./acp-session-settings";

export {
  type AcpProviderOptions,
  acpContextWasReset,
  adoptAcpDraftSession,
  stopAcpSession,
  stopAllAcpSessions,
  stopCodeAgentsIn,
  stopDisabledCodeAgents,
} from "./acp-session-pool";

const CANCEL_GRACE_MS = 2000;

/**
 * Chat provider backed by an ACP agent. The agent runs its own model loop and
 * tools. Nakama sends the new user message, shows the streamed updates, and
 * gets the Nakama tools through `mcpServers`.
 */
export function createAcpProvider(options: AcpProviderOptions): ProviderClient {
  const runTurn = async (
    input: GenerateChatInput,
    handlers: StreamChatHandlers
  ): Promise<ChatCompletionResult> => {
    const prompt = lastUserText(input);

    if (!prompt) {
      throw new Error("ACP agent turns need a user message.");
    }

    const live = await startForTurn(options, input.signal);
    const sessionId = live.sessionId;

    if (!sessionId) {
      throw new Error(STOPPED_BEFORE_START);
    }

    input.signal?.throwIfAborted();

    const text =
      !live.systemSent && input.system.trim()
        ? `${input.system.trim()}\n\n${prompt}`
        : prompt;

    live.restarted =
      !live.systemSent &&
      input.messages.some((message) => message.role === "assistant");
    live.systemSent = true;

    const mapper = createAcpUpdateMapper(handlers);
    live.route.mapper = mapper;
    live.lastUsedAt = Date.now();

    let cancelTimer: ReturnType<typeof setTimeout> | undefined;

    const onAbort = () => {
      void live.process.connection.notify(acp.methods.agent.session.cancel, {
        sessionId,
      });

      // An agent that ignores the cancel would hold the chat and its process.
      cancelTimer = setTimeout(() => stopLive(live), CANCEL_GRACE_MS);
      cancelTimer.unref?.();
    };

    input.signal?.addEventListener("abort", onAbort, { once: true });

    const stopped = new Promise<never>((_, reject) => {
      live.onStop = (reason) =>
        reject(
          reason ?? new Error("The coding agent stopped before it answered.")
        );
    });

    try {
      await Promise.race([
        live.process.connection.request(acp.methods.agent.session.prompt, {
          prompt: [{ text, type: "text" }],
          sessionId,
        }),
        stopped,
      ]);
    } finally {
      live.onStop = undefined;
      clearTimeout(cancelTimer);
      input.signal?.removeEventListener("abort", onAbort);
      live.route.mapper = null;
      live.lastUsedAt = Date.now();

      // OpenCode can finish a cancelled prompt on the next turn, even after
      // acknowledging session/cancel. Do not carry that work into a new turn.
      if (options.codeChoice?.agent === "opencode" && input.signal?.aborted) {
        await stopLive(live);
      } else {
        scheduleIdleStop(live);
      }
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

  const generateChat = async (
    input: GenerateChatInput,
    handlers: StreamChatHandlers
  ) => {
    const release = options.codeChoice
      ? reserveCodeTurn(options.sessionKey)
      : undefined;

    try {
      return await runTurn(input, handlers);
    } catch (error) {
      if (
        options.codeChoice &&
        error instanceof acp.RequestError &&
        error.code === acp.RequestError.authRequired().code
      ) {
        stopAcpSession(options.sessionKey);
        const label = CODING_AGENT_LABELS[options.codeChoice.agent];
        throw new NakamaApiError(
          `Sign in to ${label} on this computer, then retry.`,
          409
        );
      }

      if (options.codeChoice && !(error instanceof NakamaApiError)) {
        input.signal?.throwIfAborted();
        stopAcpSession(options.sessionKey);
        const label = CODING_AGENT_LABELS[options.codeChoice.agent];
        throw new NakamaApiError(
          `${label} could not complete the turn. Check the local CLI and its sign-in, then retry.`,
          502
        );
      }

      throw error;
    } finally {
      release?.();
    }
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

/** How long a stopped agent gets to exit. Longer than its SIGTERM grace of 2 seconds. */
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
    const current =
      model && option.value !== model.currentValue
        ? await withStepDeadline(
            setAcpConfigOption(options, model.id, option.value),
            deadlines.switchMs,
            `The agent did not switch to ${option.name} in ${deadlines.switchMs / 1000} seconds.`,
            options.sessionKey
          )
        : configOptions;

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
 * A stop while the agent starts ends the start too, so a turn the user
 * stopped never reaches the agent.
 */
async function startForTurn(
  options: AcpProviderOptions,
  signal: AbortSignal | undefined
): Promise<LiveSession> {
  signal?.throwIfAborted();

  const started = ensureSession(options);

  if (!signal) {
    return started;
  }

  const onAbort = () => stopAcpSession(options.sessionKey);

  signal.addEventListener("abort", onAbort, { once: true });

  try {
    return await started;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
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
