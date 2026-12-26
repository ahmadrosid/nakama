import { randomUUID } from "node:crypto";
import * as acp from "@agentclientprotocol/sdk";
import { type AcpAgentConfig, defaultCodingAgentModelIds } from "@nakama/core";
import { z } from "zod";
import { resolveCodingAgentCli } from "./acp-agent-presets";
import { askAgentCli, settlesWithin } from "./acp-agent-process";
import {
  type AcpProviderOptions,
  ensureSession,
  type LiveSession,
  listedCommands,
  setAcpConfigOption,
  stopAcpSession,
} from "./acp-provider";
import { toAcpSessionSettings } from "./acp-session-settings";

const MODEL_READ_TIMEOUT_MS = 60_000;

const COMMANDS_START_TIMEOUT_MS = 30_000;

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
  },
  /**
   * Gets all models once the efforts of the ones that start on are known.
   * Claude Code gets here in under a second, but takes many more to switch
   * through its older models. Those have no efforts in this list, and one that
   * the agent then refuses is in this list only.
   */
  onListed?: (list: AcpAgentModelList) => void
): Promise<AcpAgentModelList> {
  return withOneShotAgent(agent, cwd, (options, start) =>
    listModelsWithEfforts(options, start, deadlines, onListed)
  );
}

const codexModelsSchema = z.object({
  result: z.object({
    data: z.array(
      z.object({
        displayName: z.string(),
        id: z.string(),
        supportedReasoningEfforts: z.array(
          z.object({ reasoningEffort: z.string() })
        ),
      })
    ),
  }),
});

const capitalize = (word: string) =>
  `${word.charAt(0).toUpperCase()}${word.slice(1)}`;

/**
 * Asks Codex itself for its models, with the ids and names its ACP adapter
 * gives. The adapter first refreshes the login over the network, which takes
 * over a second. So this list does not show that the login works.
 */
export async function readCodexModels(
  agent: AcpAgentConfig
): Promise<AcpAgentModelList> {
  const cli = resolveCodingAgentCli(agent);

  if (!cli) {
    throw new Error("Codex is not installed.");
  }

  const answers = await askAgentCli(
    { ...cli, args: ["app-server"] },
    [
      {
        id: 0,
        method: "initialize",
        params: {
          capabilities: null,
          clientInfo: { name: "nakama", title: "Nakama", version: "1" },
        },
      },
      { method: "initialized" },
      { id: 1, method: "model/list", params: {} },
    ],
    z.object({ id: z.number() }).transform(({ id }) => id.toString()),
    ["1"]
  );

  const { data } = codexModelsSchema.parse(answers.get("1")).result;

  return {
    currentModelId: null,
    models: data.map(({ displayName, id, supportedReasoningEfforts }) => ({
      efforts: supportedReasoningEfforts.map(({ reasoningEffort }) => ({
        id: reasoningEffort,
        name: capitalize(reasoningEffort),
      })),
      id,
      name: /^gpt-/i.test(displayName)
        ? displayName
            .slice("gpt-".length)
            .split(/[-/]+/)
            .filter(Boolean)
            .map(capitalize)
            .join(" ")
        : displayName,
    })),
  };
}

/** Starts the agent once to read its slash commands for a folder, then stops it. */
export async function readAcpAgentCommands(
  agent: AcpAgentConfig,
  cwd: string
): Promise<acp.AvailableCommand[]> {
  return withOneShotAgent(agent, cwd, async (options, start) =>
    listedCommands(
      await withStepDeadline(
        start,
        COMMANDS_START_TIMEOUT_MS,
        `The agent did not start in ${COMMANDS_START_TIMEOUT_MS / 1000} seconds.`,
        options.sessionKey
      )
    )
  );
}

async function withOneShotAgent<T>(
  agent: AcpAgentConfig,
  cwd: string,
  read: (options: AcpProviderOptions, start: Promise<LiveSession>) => Promise<T>
): Promise<T> {
  const options = { agent, cwd, sessionKey: `read:${randomUUID()}` };
  const start = ensureSession(options);

  try {
    return await read(options, start);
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
  deadlines: { startMs: number; switchMs: number },
  onListed?: (list: AcpAgentModelList) => void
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

  const currentModelId = model?.currentValue ?? null;

  const listed = (model?.options ?? []).map(
    ({ name, value }): AcpAgentModel => ({ efforts: [], id: value, name })
  );

  const read = new Map<string, AcpAgentModel>();
  const refused = new Set<string>();

  const readEfforts = async (option: AcpAgentModel) => {
    let current = configOptions;

    if (model && option.id !== model.currentValue) {
      try {
        current = await withStepDeadline(
          setAcpConfigOption(options, model.id, option.id),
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
          refused.add(option.id);

          return;
        }

        throw error;
      }
    }

    const effort = toAcpSessionSettings(current).find(
      (setting) => setting.category === "thought_level"
    );

    read.set(option.id, {
      ...option,
      efforts:
        effort?.options.map((entry) => ({
          id: entry.value,
          name: entry.name,
        })) ?? [],
    });
  };

  const nextDefaults = () => {
    const usable = listed.filter(({ id }) => !refused.has(id));

    const defaults = new Set(
      defaultCodingAgentModelIds(usable, currentModelId)
    );

    return usable.filter(({ id }) => defaults.has(id) && !read.has(id));
  };

  // A refused model makes an older one a default, so ask again until all are read.
  for (let next = nextDefaults(); next.length > 0; next = nextDefaults()) {
    for (const option of next) {
      await readEfforts(option);
    }
  }

  onListed?.({
    currentModelId,
    models: listed.flatMap((option) =>
      refused.has(option.id) ? [] : [read.get(option.id) ?? option]
    ),
  });

  for (const option of listed.filter(
    ({ id }) => !(read.has(id) || refused.has(id))
  )) {
    await readEfforts(option);
  }

  // In the agent's own order, not the order of the reads.
  return {
    currentModelId,
    models: listed.flatMap(({ id }) => read.get(id) ?? []),
  };
}
