import type {
  AgentChannel,
  AutomationDefinition,
  AutomationDeliveryChannel,
  ChatContextUsage,
  ChatMessage,
  ChatTurnUsage,
  ChatUsage,
  CompactionResponse,
  ImageAttachment,
  MessageContentPart,
  ProviderChatOptions,
  ProviderClient,
  RehydrateMessagesOptions,
  SendMessageInput,
  ToolCall,
  ToolContext,
  ToolDefinition,
} from "@nakama/core";
import {
  CHAT_RETRY_PROMPT_UNAVAILABLE_CODE,
  createId,
  isValidTimezone,
  MODEL_CONNECTION_CLOSED_MESSAGE,
  NakamaApiError,
  ProviderStalledError,
  ProviderStreamInterruptedError,
} from "@nakama/core";
import { z } from "zod";

export interface AgentRequest {
  channel: AgentChannel;
  prompt: string;
}

export interface AgentDependencies {
  chatOptions?: ProviderChatOptions;
  provider?: ProviderClient;
  tools?: ToolDefinition[];
}

import {
  getUserMessageText,
  messageContentHasDocuments,
  messageContentHasImages,
  messagesIncludeUserDocuments,
  messagesIncludeUserImages,
  normalizeUserContent,
  partitionTools,
  toLlmToolDefinitions,
} from "@nakama/core";
import { formatCompactionResult } from "@nakama/core/channel-commands";
import {
  buildChatSystemPrompt,
  buildWebSearchUnavailableGuidance,
  UNTRUSTED_DOCUMENT_GUIDANCE,
} from "./chat-prompt";
import {
  type CompactionConfig,
  canShrinkHistory,
  compactHistory,
  estimateHistoryTokenBreakdown,
  estimateHistoryTokens,
  type HistoryTokenBreakdown,
  providerReplaysThinking,
  selectModelHistory,
  usableContextTokens,
} from "./history-compaction";
import { parseAutomationResponse } from "./parse";
import {
  buildAutomationSystemPrompt,
  buildAutomationUserPrompt,
} from "./prompt";
import {
  canRunToolCallsInParallel,
  createTurnTools,
  executeToolCall,
  type ToolResult,
} from "./tool-loop";

const ImageAttachmentSchema = z.object({
  data: z.string(),
  mediaType: z.string(),
});

const VisualToolResultSchema = z.record(z.string(), z.json());

const QuestionnaireToolResultSchema = z.object({ questionnaire: z.json() });

const MAX_TOOL_ITERATIONS = 100;

const MAX_TURN_OUTPUT_TOKENS = 200_000;

/** Wait before the one retry a turn spends on a transient provider failure. */
const PROVIDER_RETRY_DELAY_MS = 500;

/**
 * Connection failures that carry no HTTP status. Bun names them in `.code`
 * ("ConnectionRefused", "ENOTFOUND", ...), older stacks use the Node
 * spellings ("ECONNRESET", ...), and Bun's refused-host TypeError is only
 * recognized by its fixed message. The OpenAI-shaped adapters pass all of
 * these through as-is, so the retry gate has to recognize them itself.
 */
const CONNECTION_ERROR_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EAI_AGAIN",
  "ENOTFOUND",
  "ConnectionRefused",
  "ConnectionReset",
  "ConnectionClosed",
]);

function isTransientConnectionError<ErrorValue>(error: ErrorValue): boolean {
  if (!(error instanceof TypeError)) {
    return false;
  }

  // SAFETY: TypeError is the only shape this helper handles, and Bun's
  // fetch connection failures carry the socket code on it when the runtime
  // names one. The fallback covers the case where no code was attached.
  const code = (error as { code?: string }).code;

  if (code) {
    return CONNECTION_ERROR_CODES.has(code);
  }

  return (
    error.message.startsWith("Unable to connect") ||
    error.message.includes("getaddrinfo")
  );
}

const MAX_OPEN_TODO_NUDGES = 2;

const EMPTY_REPLY_NUDGE =
  "Reply to the user now with a final answer based on the work so far.";

const EMPTY_REPLY_NOTICE =
  "The model finished without writing a reply. Send another message to continue.";

const OUTPUT_LIMIT_NOTICE =
  "The model reached its output token limit before it wrote a reply. Send another message to continue.";

const STREAM_INTERRUPTED_NOTE =
  "Your previous response was cut off by a provider error. Continue from where it stopped without repeating it. Split large content into smaller tool calls.";

const TRUNCATED_TOOL_CALL_ERROR =
  "Not run: your reply reached the output token limit, so the arguments of this call were cut off. Split the work into smaller calls.";

interface StreamHandlers {
  onChunk: (delta: string) => void;
  /** The provider failed or stayed silent, and the same request runs again. */
  onProviderRetry?: () => void;
  onSubAgentActivity?: (event: {
    parentToolCallId: string;
    label: string;
    sessionId?: string;
  }) => void;
  onThinking?: (delta: string) => void;
  onToolEnd?: (event: {
    toolGroupId?: string;
    toolCallId: string;
    tool: string;
    result: unknown;
    images?: ImageAttachment[];
  }) => void;
  onToolInputDelta?: (event: {
    toolGroupId?: string;
    toolCallId: string;
    tool: string;
    delta: string;
    accumulatedArguments?: string;
  }) => void;
  onToolStart?: (event: {
    toolGroupId?: string;
    toolCallId: string;
    tool: string;
    input: ToolCall["arguments"];
  }) => void;
  /** Fired once per LLM call in the turn, after the provider reports usage. */
  onUsage?: (usage: ChatUsage) => void;
}

type SendMessageArg = string | SendMessageInput;

export interface AgentChatSession {
  clear(): void;
  compact(options?: { force?: boolean }): Promise<CompactionResponse>;
  createAutomation(prompt: string): Promise<AutomationDefinition>;
  getContextUsage(): ChatContextUsage | null;
  getHistory(): readonly ChatMessage[];
  getHistoryRevision(): number;
  /** What the last turn cost. Null before any turn has run on this session. */
  getTurnUsage(): ChatTurnUsage | null;
  send(input: SendMessageArg, options?: SendStreamOptions): Promise<string>;
  sendStream(
    input: SendMessageArg,
    handlers: StreamHandlers,
    options?: SendStreamOptions
  ): Promise<string>;
}

interface SendStreamOptions {
  /** Persist the accepted user message before any provider call. */
  onUserMessage?: () => Promise<void>;
  /** Cancels the turn: stops the tool loop and asks running tools to abort. */
  signal?: AbortSignal;
  whatsappMessage?: ToolContext["whatsappMessage"];
}

interface TurnCompaction {
  beforeTurn(): Promise<void>;
  betweenRounds(): Promise<void>;
}

interface ResolvePromptContextInput {
  planMode?: boolean;
  userMessage?: string;
}

export interface AgentChatSessionOptions {
  archiveHistory?: (history: readonly ChatMessage[]) => Promise<string>;
  channel?: AgentRequest["channel"];
  compaction?: CompactionConfig;
  deliveryChannel?: AutomationDeliveryChannel;
  enableToolLoop?: boolean;
  initialHistory?: ChatMessage[];
  /**
   * True when the chat was cleared or deleted while this object still runs a
   * turn. The object's own history does not show it once it left the cache.
   */
  isEnded?: () => Promise<boolean>;
  /**
   * Tools that still run in a plan mode turn. The others stay listed but
   * refuse. Without it, the chat refuses a plan mode turn.
   */
  planModeTools?: ReadonlySet<ToolDefinition>;
  preprocessUserContent?: (
    content: string | MessageContentPart[]
  ) => Promise<string | MessageContentPart[]>;
  rehydrateMessagesForProvider?: (
    messages: readonly ChatMessage[],
    options: RehydrateMessagesOptions
  ) => Promise<ChatMessage[]>;
  resolvePromptContext?: (
    context?: ResolvePromptContextInput
  ) => string | Promise<string>;
  soul?: boolean;
  systemPrompt?: string;
  toolContext?: ToolContext;
  tools?: ToolDefinition[];
  userContext?: string;
  userTimezone?: string;
}

export async function createAutomationFromPrompt(
  dependencies: AgentDependencies,
  request: AgentRequest,
  options?: { tools?: ToolDefinition[] }
): Promise<AutomationDefinition> {
  const tools = options?.tools ?? dependencies.tools ?? [];

  if (!dependencies.provider) {
    throw new Error("Provider is not configured.");
  }

  const result = await dependencies.provider.generateText({
    prompt: buildAutomationUserPrompt(request.prompt, request.channel),
    system: buildAutomationSystemPrompt(tools),
  });

  return parseAutomationResponse(result.content, {
    prompt: request.prompt,
    tools,
  });
}

export function createAgentChatSession(
  dependencies: AgentDependencies,
  options: AgentChatSessionOptions = {}
): AgentChatSession {
  const channel = options.channel ?? "cli";
  const tools = options.tools ?? dependencies.tools ?? [];
  const enableToolLoop = options.enableToolLoop ?? tools.length > 0;
  const discoveredTools = new Set<string>();
  let activeTools = createTurnTools(tools, discoveredTools);

  const systemPrompt = buildChatSystemPrompt(activeTools, {
    basePrompt: options.systemPrompt,
    channel,
    deliveryChannel: options.deliveryChannel,
    enableToolLoop,
    hasDocumentAttachments: messagesIncludeUserDocuments(
      options.initialHistory ?? []
    ),
    soul: options.soul,
    userContext: options.userContext,
    userTimezone: options.userTimezone,
  });

  const userTimezone = options.userTimezone?.trim() || "UTC";
  const timeZone = isValidTimezone(userTimezone) ? userTimezone : "UTC";

  const history: ChatMessage[] = options.initialHistory
    ? [...options.initialHistory]
    : [];

  let historyRevision = 0;
  let lastContextUsage: ChatContextUsage | null = null;
  // Filled as each provider call returns, not at the end, so a turn that fails
  // part way still reports the tokens it already spent.
  let turnUsageCalls: ChatUsage[] = [];

  function bumpHistoryRevision(): void {
    historyRevision += 1;
  }

  function llmToolsForEstimate() {
    const { localTools } = partitionTools(activeTools);

    return enableToolLoop && localTools.length > 0
      ? toLlmToolDefinitions(localTools)
      : undefined;
  }

  function currentTokenBreakdown(): HistoryTokenBreakdown {
    const dateLine = `Today is ${formatCurrentDate(timeZone)}.`;

    return estimateHistoryTokenBreakdown(
      selectModelHistory(history),
      `${systemPrompt}\n\n${dateLine}`,
      llmToolsForEstimate(),
      dependencies.provider
        ? providerReplaysThinking(dependencies.provider.name)
        : true
    );
  }

  function buildContextUsage(
    usedTokens: number,
    source: ChatContextUsage["source"],
    breakdown = currentTokenBreakdown()
  ): ChatContextUsage | null {
    if (!options.compaction) {
      return null;
    }

    return {
      breakdown,
      contextWindow: options.compaction.contextWindow,
      source,
      usableContextTokens: usableContextTokens(options.compaction),
      usedTokens,
    };
  }

  function rememberContextUsage(
    usedTokens: number,
    source: ChatContextUsage["source"]
  ): void {
    lastContextUsage = buildContextUsage(usedTokens, source);
  }

  function aggregateTurnUsage(): ChatTurnUsage | null {
    if (turnUsageCalls.length === 0) {
      return null;
    }

    const totals = turnUsageCalls.reduce(
      (acc, call) => ({
        cachedInputTokens:
          acc.cachedInputTokens + (call.cachedInputTokens ?? 0),
        costUsd:
          acc.costUsd == null || call.costUsd == null
            ? undefined
            : acc.costUsd + call.costUsd,
        estimated: acc.estimated || call.estimated === true,
        inputTokens: acc.inputTokens + call.inputTokens,
        outputTokens: acc.outputTokens + call.outputTokens,
      }),
      {
        cachedInputTokens: 0,
        // SAFETY: The total becomes undefined when any call omits its cost.
        costUsd: 0 as number | undefined,
        estimated: false,
        inputTokens: 0,
        outputTokens: 0,
      }
    );

    const usage: ChatTurnUsage = {
      cachedInputTokens: totals.cachedInputTokens,
      calls: [...turnUsageCalls],
      estimated: totals.estimated,
      inputTokens: totals.inputTokens,
      outputTokens: totals.outputTokens,
      totalTokens: totals.inputTokens + totals.outputTokens,
    };

    // One unpriced call makes the turn total a lie, so it is dropped rather
    // than reported short.
    if (totals.costUsd != null) {
      usage.costUsd = totals.costUsd;
    }

    return usage;
  }

  function estimateCurrentContextUsage(): ChatContextUsage | null {
    if (!options.compaction) {
      return null;
    }

    const breakdown = currentTokenBreakdown();

    return buildContextUsage(sumTokens(breakdown), "estimate", breakdown);
  }

  function estimateCurrentTokens(): number {
    return sumTokens(currentTokenBreakdown());
  }

  function historyChangedSince(
    original: readonly ChatMessage[],
    revision: number
  ): boolean {
    return (
      historyRevision !== revision ||
      history.length !== original.length ||
      history.some((message, index) => message !== original[index])
    );
  }

  async function runCompaction(
    force: boolean,
    signal?: AbortSignal
  ): Promise<CompactionResponse> {
    if (!(dependencies.provider && options.compaction)) {
      return {
        action: "none",
        messagesAfter: history.length,
        messagesBefore: history.length,
      };
    }

    const { localTools } = partitionTools(activeTools);

    const llmTools =
      options.enableToolLoop !== false && localTools.length > 0
        ? toLlmToolDefinitions(localTools)
        : undefined;

    const tokensBefore = estimateCurrentTokens();

    // Compaction is copy-on-write; do not discard anything until archival succeeds.
    const original = [...history];
    const revision = historyRevision;
    const modelHistory = selectModelHistory(history);
    const compacted = [...modelHistory];

    function assertUnchanged() {
      if (historyChangedSince(original, revision)) {
        throw new Error("History changed during compaction. Try again.");
      }
    }

    const result = await compactHistory({
      compaction: options.compaction,
      force,
      history: compacted,
      provider: dependencies.provider,
      quota: options.toolContext,
      signal,
      systemPrompt,
      tools: llmTools,
    });

    if (result.action !== "none") {
      assertUnchanged();
      const recovery = await options.archiveHistory?.(original);
      assertUnchanged();

      const index =
        result.action === "summarized"
          ? 0
          : compacted.findIndex(
              (message, position) =>
                message.role === "tool" && message !== modelHistory[position]
            );

      const first = compacted[index];

      if (recovery && first) {
        compacted[index] = {
          ...first,
          content: `${first.content}\n\n${recovery}`,
        };
      }

      const keptSteps = countStepsAfterUser(compacted);

      if (first && keptSteps < countStepsAfterUser(history)) {
        history.splice(history.length - keptSteps, 0, first);
      } else {
        history.splice(0, history.length, ...compacted);
      }

      bumpHistoryRevision();
    }

    return { ...result, tokensAfter: estimateCurrentTokens(), tokensBefore };
  }

  /** Returns false when compaction failed and the turn can still continue. */
  async function compactOrContinue(signal?: AbortSignal): Promise<boolean> {
    const original = [...history];
    const revision = historyRevision;

    try {
      const result = await runCompaction(false, signal);

      if (result.action !== "none") {
        console.info(formatCompactionResult(result), {
          sessionId: options.toolContext?.sessionId,
        });
      }

      return true;
    } catch (error) {
      signal?.throwIfAborted();

      // The chat was cleared or changed meanwhile, so this turn is out of date.
      if (
        historyChangedSince(original, revision) ||
        (await options.isEnded?.())
      ) {
        throw error;
      }

      console.warn("Could not compact the chat history:", error);

      const usage = estimateCurrentContextUsage();

      // Compaction starts before the window is full, to leave room for the
      // reply. Only a prompt that fills the whole window cannot be sent.
      if (usage && usage.usedTokens >= usage.contextWindow) {
        // A shorter chat or a larger model does not help when the quota is
        // used up, so the user sees that reason.
        if (error instanceof NakamaApiError && error.status === 429) {
          throw error;
        }

        throw Object.assign(contextTooLongError(), { cause: error });
      }

      return false;
    }
  }

  function createTurnCompaction(signal?: AbortSignal): TurnCompaction {
    let failed = false;
    let startedFull = false;

    function fillsWindow(usage: ChatContextUsage | null): boolean {
      return usage !== null && usage.usedTokens >= usage.contextWindow;
    }

    return {
      async beforeTurn() {
        // The last turn is delivered, so its summarized steps can go.
        const modelHistory = selectModelHistory(history);

        if (modelHistory !== history) {
          history.splice(0, history.length, ...modelHistory);
          bumpHistoryRevision();
        }

        failed = !(await compactOrContinue(signal));
        startedFull = fillsWindow(estimateCurrentContextUsage());
      },
      async betweenRounds() {
        const usage = estimateCurrentContextUsage();

        if (
          !(usage && options.compaction && dependencies.provider) ||
          usage.usedTokens < usage.usableContextTokens
        ) {
          return;
        }

        // The model answered a request over the limit in this turn, so the
        // limit is wrong. Unknown models get a default one.
        const mustShrink = !startedFull && fillsWindow(usage);

        // A summary that failed or frees little is not paid for on each round.
        // It gets one more try when the next request cannot fit.
        if (
          !mustShrink &&
          (failed ||
            !canShrinkHistory(
              selectModelHistory(history),
              options.compaction,
              providerReplaysThinking(dependencies.provider.name)
            ))
        ) {
          return;
        }

        failed = !(await compactOrContinue(signal));

        if (mustShrink && fillsWindow(estimateCurrentContextUsage())) {
          throw contextTooLongError();
        }
      },
    };
  }

  return {
    clear() {
      history.length = 0;
      discoveredTools.clear();
      activeTools = createTurnTools(tools, discoveredTools);
      lastContextUsage = null;
      turnUsageCalls = [];
      bumpHistoryRevision();
    },
    compact(options) {
      return runCompaction(options?.force ?? false);
    },
    createAutomation(prompt) {
      return createAutomationFromPrompt(
        dependencies,
        { channel, prompt },
        { tools }
      );
    },
    getContextUsage() {
      return lastContextUsage ?? estimateCurrentContextUsage();
    },
    getHistory() {
      return history;
    },
    getHistoryRevision() {
      return historyRevision;
    },
    getTurnUsage() {
      return aggregateTurnUsage();
    },
    async send(input, sendOptions) {
      activeTools = createTurnTools(tools, discoveredTools);
      turnUsageCalls = [];

      return sendMessage(
        dependencies,
        activeTools,
        systemPrompt,
        history,
        resolveSendInput(input),
        "send",
        {
          enableToolLoop,
          onContextUsage: rememberContextUsage,
          onTurnUsage: (usage) => turnUsageCalls.push(usage),
          onUserMessage: sendOptions?.onUserMessage,
          planModeTools: options.planModeTools,
          preprocessUserContent: options.preprocessUserContent,
          rehydrateMessagesForProvider: options.rehydrateMessagesForProvider,
          resolvePromptContext: options.resolvePromptContext,
          signal: sendOptions?.signal,
          turnCompaction: createTurnCompaction(sendOptions?.signal),
          timeZone,
          toolContext: options.toolContext,
          whatsappMessage: sendOptions?.whatsappMessage,
        }
      );
    },
    async sendStream(input, handlers, streamOptions) {
      activeTools = createTurnTools(tools, discoveredTools);
      turnUsageCalls = [];

      return sendMessage(
        dependencies,
        activeTools,
        systemPrompt,
        history,
        resolveSendInput(input),
        "stream",
        {
          enableToolLoop,
          handlers,
          onContextUsage: rememberContextUsage,
          onTurnUsage: (usage) => turnUsageCalls.push(usage),
          onUserMessage: streamOptions?.onUserMessage,
          planModeTools: options.planModeTools,
          preprocessUserContent: options.preprocessUserContent,
          rehydrateMessagesForProvider: options.rehydrateMessagesForProvider,
          resolvePromptContext: options.resolvePromptContext,
          signal: streamOptions?.signal,
          turnCompaction: createTurnCompaction(streamOptions?.signal),
          timeZone,
          toolContext: options.toolContext,
          whatsappMessage: streamOptions?.whatsappMessage,
        }
      );
    },
  };
}

function resolveSendInput(input: SendMessageArg): SendMessageInput {
  return input instanceof Object ? input : { message: input };
}

async function sendMessage(
  dependencies: AgentDependencies,
  assignedTools: ToolDefinition[],
  systemPrompt: string,
  history: ChatMessage[],
  input: SendMessageInput,
  mode: "send" | "stream",
  options: {
    enableToolLoop: boolean;
    handlers?: StreamHandlers;
    onUserMessage?: () => Promise<void>;
    planModeTools?: ReadonlySet<ToolDefinition>;
    toolContext?: ToolContext;
    onContextUsage?: (
      usedTokens: number,
      source: ChatContextUsage["source"]
    ) => void;
    onTurnUsage?: (usage: ChatUsage) => void;
    resolvePromptContext?: (
      context?: ResolvePromptContextInput
    ) => string | Promise<string>;
    preprocessUserContent?: (
      content: string | MessageContentPart[]
    ) => Promise<string | MessageContentPart[]>;
    rehydrateMessagesForProvider?: (
      messages: readonly ChatMessage[],
      options: RehydrateMessagesOptions
    ) => Promise<ChatMessage[]>;
    signal?: AbortSignal;
    timeZone?: string;
    turnCompaction: TurnCompaction;
    whatsappMessage?: ToolContext["whatsappMessage"];
  }
): Promise<string> {
  options.signal?.throwIfAborted();

  const planModeTools = options.planModeTools;

  if (input.planMode && !planModeTools) {
    throw new NakamaApiError("Plan mode is only available in Code chats.", 400);
  }

  // The model still sees every tool, so the history and cache stay the same.
  const tools =
    planModeTools && input.planMode
      ? assignedTools.map((tool) =>
          planModeTools.has(tool)
            ? { ...tool, parallelSafe: false }
            : {
                ...tool,
                // A hosted tool runs at the provider, past `run`.
                hosted: false,
                async run() {
                  return {
                    error: `Refused: plan mode is on, so ${tool.name} does not run. Read what you need, then write the plan.`,
                  };
                },
              }
        )
      : assignedTools;

  const last = history.at(-1);
  const unanswered = last?.role === "user" ? last : undefined;
  const promptId = input.retryPromptId ?? input.promptId;

  const saved =
    promptId && unanswered?.promptId === promptId ? unanswered : undefined;

  if (
    promptId &&
    !saved &&
    (input.retryPromptId ||
      history.some(
        (message) => message.role === "user" && message.promptId === promptId
      ))
  ) {
    throw new NakamaApiError(
      "This message is no longer waiting for a reply.",
      409,
      undefined,
      undefined,
      { code: CHAT_RETRY_PROMPT_UNAVAILABLE_CODE }
    );
  }

  let userContent = saved?.content;

  if (userContent === undefined) {
    userContent = normalizeUserContent(
      input.message,
      input.images,
      input.documents
    );

    if (options.preprocessUserContent) {
      userContent = await options.preprocessUserContent(userContent);
      options.signal?.throwIfAborted();
    }

    // Older clients retry saved prompts by resending the text. Read the last
    // message again: another send may have answered it during preprocessing.
    const waiting = history.at(-1);

    const legacyResend =
      waiting?.role === "user" &&
      !promptId &&
      !waiting.promptId &&
      (waiting.content === userContent ||
        (Array.isArray(waiting.content) &&
          !Array.isArray(userContent) &&
          userContent.trim() !== "" &&
          getUserMessageText(waiting.content) === userContent.trim()));

    if (legacyResend) {
      userContent = waiting.content;
    } else {
      const message: ChatMessage = { content: userContent, role: "user" };

      if (promptId) {
        message.promptId = promptId;
      }

      history.push(message);
    }
  }

  const userMessage = getUserMessageText(userContent);
  await options.onUserMessage?.();

  const multimodalTurn =
    messageContentHasImages(userContent) ||
    messageContentHasDocuments(userContent) ||
    messagesIncludeUserImages(history) ||
    messagesIncludeUserDocuments(history);

  if (!dependencies.provider) {
    const hasAttachments = multimodalTurn;

    const reply = hasAttachments
      ? "Attachments require a configured provider. Add a provider in Settings → AI Providers (/settings/providers), or set OPENAI_API_KEY, ANTHROPIC_API_KEY, OPENROUTER_API_KEY, or GEMINI_API_KEY."
      : "I'm running in offline mode. Add an AI provider in Settings → AI Providers (/settings/providers) to chat with me. You can still use /create to draft automations locally.";

    if (mode === "stream" && options.handlers) {
      options.handlers.onChunk(reply);
    }

    history.push({ content: reply, role: "assistant" });

    return reply;
  }

  const { localTools, hasWebSearch } = partitionTools(tools);

  const enableTools =
    options.enableToolLoop && (localTools.length > 0 || hasWebSearch);

  // Hosted search is dropped wherever the provider cannot serve it: OpenRouter
  // has no hosted-search path, Gemini rejects googleSearch grounding beside
  // function declarations, and no provider accepts it beside attachments. The
  // model is told when that happens, otherwise the capability disappears from
  // the turn without a word.
  const hostedWebSearch =
    enableTools &&
    hasWebSearch &&
    dependencies.provider.name !== "openrouter" &&
    !(dependencies.provider.name === "gemini" && localTools.length > 0) &&
    !multimodalTurn;

  const providerOptions = buildProviderOptions(dependencies, {
    webSearch: hostedWebSearch,
  });

  await options.turnCompaction.beforeTurn();

  const promptContext = options.resolvePromptContext
    ? await options.resolvePromptContext({
        planMode: input.planMode,
        userMessage,
      })
    : "";

  let effectiveSystemPrompt = promptContext.trim()
    ? `${systemPrompt}\n\n${promptContext.trim()}`
    : systemPrompt;

  const hasDocumentAttachments =
    messageContentHasDocuments(userContent) ||
    messagesIncludeUserDocuments(history);

  if (
    hasDocumentAttachments &&
    !effectiveSystemPrompt.includes("untrusted document data")
  ) {
    effectiveSystemPrompt = `${effectiveSystemPrompt}\n\n${UNTRUSTED_DOCUMENT_GUIDANCE}`;
  }

  if (enableTools && hasWebSearch && !hostedWebSearch) {
    effectiveSystemPrompt = `${effectiveSystemPrompt}\n\n${buildWebSearchUnavailableGuidance(localTools)}`;
  }

  const baseToolContext =
    input.clientOrigin?.trim() && options.toolContext
      ? { ...options.toolContext, clientOrigin: input.clientOrigin.trim() }
      : input.clientOrigin?.trim()
        ? { clientOrigin: input.clientOrigin.trim() }
        : options.toolContext;

  const effectiveToolContext: ToolContext = {
    ...baseToolContext,
    currentChatImages: Array.isArray(userContent)
      ? userContent.flatMap((part) =>
          part.type === "image_ref"
            ? [{ attachmentId: part.attachmentId, mediaType: part.mediaType }]
            : []
        )
      : [],
    planMode: input.planMode,
    whatsappMessage: options.whatsappMessage,
  };

  if (options.signal) {
    effectiveToolContext.signal = options.signal;
  }

  try {
    const reply = await runConversation(
      dependencies.provider,
      tools,
      effectiveSystemPrompt,
      history,
      mode,
      enableTools,
      providerOptions,
      options.handlers,
      effectiveToolContext,
      options.rehydrateMessagesForProvider,
      options.onContextUsage,
      options.signal,
      options.preprocessUserContent,
      options.onTurnUsage,
      options.timeZone,
      options.turnCompaction
    );

    return reply;
  } catch (error) {
    if (options.signal?.aborted) {
      // Every tool call needs a result before the next user turn, including
      // calls interrupted by Stop or never started in the cancelled batch.
      const assistantIndex = history.findLastIndex(
        (message) => message.role === "assistant"
      );

      const assistant = history[assistantIndex];

      const completed = new Set(
        history
          .slice(assistantIndex + 1)
          .flatMap((message) =>
            message.role === "tool" ? [message.toolCallId] : []
          )
      );

      if (assistant?.role === "assistant") {
        for (const call of assistant.toolCalls ?? []) {
          if (!completed.has(call.id)) {
            history.push({
              content: JSON.stringify({
                error: "Turn cancelled before a result was received.",
              }),
              name: call.name,
              role: "tool",
              toolCallId: call.id,
            });
          }
        }
      }
    } else {
      rollbackFailedSend(history);
    }

    throw error;
  }
}

function sumTokens(breakdown: HistoryTokenBreakdown): number {
  return (
    breakdown.systemPrompt + breakdown.conversation + breakdown.toolDefinitions
  );
}

function contextTooLongError(): NakamaApiError {
  return new NakamaApiError(
    "This chat is too long for the model, and it could not be made short enough. Your messages are kept. Try again, or use a model with a larger context window.",
    502
  );
}

function countStepsAfterUser(messages: readonly ChatMessage[]): number {
  return (
    messages.length -
    1 -
    messages.findLastIndex((message) => message.role === "user")
  );
}

function rollbackFailedSend(history: ChatMessage[]): void {
  while (history.length > 0) {
    const last = history.at(-1);

    if (last?.role === "tool") {
      history.pop();
      continue;
    }

    if (
      last?.role === "assistant" &&
      (last.summary || (last.toolCalls?.length ?? 0) > 0)
    ) {
      history.pop();
      continue;
    }

    break;
  }
}

async function runConversation(
  provider: ProviderClient,
  tools: ToolDefinition[],
  systemPrompt: string,
  history: ChatMessage[],
  mode: "send" | "stream",
  enableToolLoop: boolean,
  providerOptions: ProviderChatOptions | undefined,
  handlers?: StreamHandlers,
  toolContext?: ToolContext,
  rehydrateMessagesForProvider?: (
    messages: readonly ChatMessage[],
    options: RehydrateMessagesOptions
  ) => Promise<ChatMessage[]>,
  onContextUsage?: (
    usedTokens: number,
    source: ChatContextUsage["source"]
  ) => void,
  signal?: AbortSignal,
  preprocessUserContent?: AgentChatSessionOptions["preprocessUserContent"],
  onTurnUsage?: (usage: ChatUsage) => void,
  timeZone?: string,
  turnCompaction?: TurnCompaction
): Promise<string> {
  let producedTokens = 0;
  let stoppedReply = "";
  let finalReplyOnly = false;
  let thinkingOff = false;
  let streamRetried = false;
  let transientRetried = false;
  let streamInterrupted = false;
  let openTodoNudges = 0;
  let openTodosReminder: string | null = null;

  for (let iteration = 0; iteration < MAX_TOOL_ITERATIONS; iteration += 1) {
    signal?.throwIfAborted();

    if (producedTokens >= MAX_TURN_OUTPUT_TOKENS) {
      break;
    }

    // Every result of the last round is in the history now, also when its
    // reply was cut off. A turn that stops here does not need the space.
    if (iteration > 0) {
      await turnCompaction?.betweenRounds();
    }

    const { localTools: iterationTools } = partitionTools(tools);

    const llmTools =
      enableToolLoop && !finalReplyOnly && iterationTools.length
        ? toLlmToolDefinitions(iterationTools)
        : undefined;

    let iterationPrompt = finalReplyOnly
      ? `${systemPrompt}\n\n${EMPTY_REPLY_NUDGE}`
      : systemPrompt;

    if (openTodosReminder) {
      iterationPrompt = `${iterationPrompt}\n\n${openTodosReminder}`;
      openTodosReminder = null;
    }

    if (streamInterrupted) {
      iterationPrompt = `${iterationPrompt}\n\n${STREAM_INTERRUPTED_NOTE}`;
      streamInterrupted = false;
    }

    const reservedTokens =
      estimateHistoryTokens(
        selectModelHistory(history),
        `${iterationPrompt}\n\nToday is ${formatCurrentDate(timeZone)}.`,
        llmTools,
        providerReplaysThinking(provider.name)
      ) + Math.max(0, MAX_TURN_OUTPUT_TOKENS - producedTokens);

    const releaseReservation =
      await toolContext?.assertCanStartLlmTurn?.(reservedTokens);

    const { thinking: _thinking, ...optionsWithoutThinking } =
      providerOptions ?? {};

    const stepOptions = thinkingOff ? optionsWithoutThinking : providerOptions;

    const toolGroupId = createId("toolgroup");
    let result: Awaited<ReturnType<typeof generateReply>>;

    try {
      result = await generateReply(
        provider,
        iterationPrompt,
        history,
        llmTools,
        finalReplyOnly ? { ...stepOptions, webSearch: false } : stepOptions,
        mode,
        handlers,
        rehydrateMessagesForProvider,
        signal,
        toolGroupId,
        timeZone
      );

      const usedTokens =
        result.usage?.inputTokens ??
        estimateHistoryTokens(
          selectModelHistory(history),
          `${iterationPrompt}\n\nToday is ${formatCurrentDate(timeZone)}.`,
          llmTools,
          providerReplaysThinking(provider.name)
        );

      onContextUsage?.(
        usedTokens,
        result.usage && !result.usage.estimated ? "provider" : "estimate"
      );

      try {
        toolContext?.recordTurnUsage?.({
          estimated: Boolean(result.usage?.estimated ?? !result.usage),
          inputTokens: result.usage?.inputTokens ?? 0,
          outputTokens: result.usage?.outputTokens ?? 0,
        });
      } catch {
        // never let accounting break a turn
      }
    } catch (error) {
      // A stream that broke mid-reply often works on the next try. Retry once
      // per turn; the partial reply is already in history.
      if (
        error instanceof ProviderStreamInterruptedError &&
        !streamRetried &&
        !signal?.aborted
      ) {
        streamRetried = true;
        streamInterrupted = true;
        continue;
      }

      // Providers surface rate limits, gateways, and timeouts as one 502
      // (buildProviderHttpError maps every non-auth HTTP status there, for
      // the OpenAI-shaped adapters and now Gemini too), and a refused
      // connection or failed DNS lookup arrives as Bun's TypeError before any
      // HTTP happens. One bounded try per turn covers both; drops that land
      // after a chunk or a tool call go through the interrupted path instead,
      // and permanent failures still fail the turn.
      if (
        ((error instanceof NakamaApiError &&
          error.status >= 500 &&
          !(error instanceof ProviderStreamInterruptedError) &&
          // The adapter already sent it a second time.
          !(error instanceof ProviderStalledError)) ||
          isTransientConnectionError(error)) &&
        !transientRetried &&
        !signal?.aborted
      ) {
        transientRetried = true;
        handlers?.onProviderRetry?.();
        await new Promise((resolve) =>
          setTimeout(resolve, PROVIDER_RETRY_DELAY_MS)
        );
        continue;
      }

      // A dropped connection reaches the user in plain words, on every
      // surface; the runtime's text stays on `cause` for the logs.
      if (
        error instanceof ProviderStreamInterruptedError ||
        isTransientConnectionError(error)
      ) {
        throw Object.assign(
          new ProviderStreamInterruptedError(MODEL_CONNECTION_CLOSED_MESSAGE),
          { cause: error }
        );
      }

      throw error;
    } finally {
      // The hold covers one provider call. Usage is on the ledger by now if the
      // call returned, and a call that threw or was aborted spent nothing.
      await releaseReservation?.().catch(() => undefined);
    }

    // Backstop for providers that ignore the signal. The in-flight request is
    // aborted through GenerateChatInput.signal; this only catches the case where
    // it returned anyway, so a cancelled turn never starts another tool batch.
    signal?.throwIfAborted();

    if (result.usage) {
      handlers?.onUsage?.(result.usage);
      onTurnUsage?.(result.usage);
    }

    producedTokens += Math.max(
      result.usage?.outputTokens ?? 0,
      estimateHistoryTokens([result.assistantMessage], "")
    );

    if (
      enableToolLoop &&
      producedTokens >= MAX_TURN_OUTPUT_TOKENS &&
      result.toolCalls.length > 0
    ) {
      // Keep visible text, but not tool calls that will never execute.
      stoppedReply = result.content;
      break;
    }

    if (
      enableToolLoop &&
      result.toolCalls.length === 0 &&
      !result.content.trim()
    ) {
      // Thinking used the whole output limit. Try the same step again with
      // the tools, and do not think for the rest of this turn.
      if (result.truncated && !thinkingOff) {
        thinkingOff = true;
        continue;
      }

      if (!finalReplyOnly) {
        finalReplyOnly = true;
        continue;
      }

      const notice = result.truncated
        ? OUTPUT_LIMIT_NOTICE
        : EMPTY_REPLY_NOTICE;

      history.push({ content: notice, role: "assistant" });

      if (mode === "stream") {
        handlers?.onChunk(notice);
      }

      return notice;
    }

    // Steps the provider already ran are saved in order, each with the text before it,
    // then the final answer. They are never run again.
    for (const step of result.completedToolCalls ?? []) {
      history.push({
        content: step.textBefore ?? "",
        role: "assistant",
        toolCalls: [step.call],
      });
      history.push({
        content: JSON.stringify(step.result ?? null),
        name: step.call.name,
        role: "tool",
        toolCallId: step.call.id,
      });
    }

    history.push(
      result.usage
        ? { ...result.assistantMessage, usage: result.usage }
        : result.assistantMessage
    );

    if (enableToolLoop && result.truncated && result.toolCalls.length > 0) {
      // The last call was cut off at the output limit, so its arguments are
      // broken. Tell the model and let it try again in smaller parts.
      for (const call of result.toolCalls) {
        const toolResult = { error: TRUNCATED_TOOL_CALL_ERROR };

        handlers?.onToolStart?.({
          input: call.arguments,
          tool: call.name,
          toolCallId: call.id,
          toolGroupId,
        });
        handlers?.onToolEnd?.({
          result: toolResult,
          tool: call.name,
          toolCallId: call.id,
          toolGroupId,
        });
        history.push({
          content: JSON.stringify(toolResult),
          name: call.name,
          role: "tool",
          toolCallId: call.id,
        });
      }

      continue;
    }

    if (!enableToolLoop || result.toolCalls.length === 0) {
      if (
        enableToolLoop &&
        // Plan mode cannot do or close the todos.
        !toolContext?.planMode &&
        openTodoNudges < MAX_OPEN_TODO_NUDGES &&
        producedTokens < MAX_TURN_OUTPUT_TOKENS
      ) {
        openTodosReminder = (await toolContext?.openTodosReminder?.()) ?? null;

        if (openTodosReminder) {
          openTodoNudges += 1;
          continue;
        }
      }

      return result.content;
    }

    const toolHistoryStart = history.length;

    const waitingForAnswers = await executeToolCalls(
      iterationTools,
      result.toolCalls,
      history,
      handlers,
      toolContext,
      preprocessUserContent,
      toolGroupId
    );

    // Check between batches: one batch can overshoot, but no next request runs.
    producedTokens += estimateHistoryTokens(
      history.slice(toolHistoryStart),
      ""
    );

    if (waitingForAnswers) {
      return result.content;
    }
  }

  const reason =
    producedTokens >= MAX_TURN_OUTPUT_TOKENS
      ? "its output budget"
      : `its limit of ${MAX_TOOL_ITERATIONS} tool rounds`;

  const notice = `${stoppedReply ? "\n\n" : ""}Stopped because this turn reached ${reason}. Send another message to continue.`;
  const content = stoppedReply + notice;
  history.push({ content, role: "assistant" });

  if (mode === "stream") {
    handlers?.onChunk(notice);
  }

  return content;
}

async function executeToolCalls(
  tools: ToolDefinition[],
  toolCalls: ToolCall[],
  history: ChatMessage[],
  handlers?: StreamHandlers,
  toolContext: ToolContext = {},
  preprocessUserContent?: AgentChatSessionOptions["preprocessUserContent"],
  toolGroupId?: string
): Promise<boolean> {
  const contextForCall = (call: ToolCall): ToolContext => {
    if (!handlers?.onSubAgentActivity || call.name !== "sub_agent") {
      return toolContext;
    }

    return {
      ...toolContext,
      emitSubAgentActivity: (label, sessionId) =>
        handlers.onSubAgentActivity?.({
          label,
          parentToolCallId: call.id,
          // oxlint-disable-next-line anti-slop/no-conditional-empty-object-spread -- An in-memory run has no chat, so the field stays absent.
          ...(sessionId ? { sessionId } : {}),
        }),
    };
  };

  const runCall = async (call: ToolCall) => {
    const toolStartedAt = Date.now();
    handlers?.onToolStart?.({
      input: call.arguments,
      tool: call.name,
      toolCallId: call.id,
      toolGroupId,
    });

    const { result, attachments, images } = await prepareVisualToolResult(
      await executeToolCall(tools, call, contextForCall(call)),
      preprocessUserContent
    );

    const toolCompletedAt = Date.now();

    handlers?.onToolEnd?.({
      images,
      result,
      tool: call.name,
      toolCallId: call.id,
      toolGroupId,
    });

    const message: ChatMessage = {
      content: JSON.stringify(result),
      name: call.name,
      role: "tool",
      toolCallId: call.id,
      toolCompletedAt,
      toolGroupId,
      toolStartedAt,
    };

    if (attachments) {
      message.attachments = attachments;
    }

    const waitsForAnswers =
      call.name === "ask_user_question" &&
      QuestionnaireToolResultSchema.safeParse(result).success;

    return { message, waitsForAnswers };
  };

  if (canRunToolCallsInParallel(tools, toolCalls)) {
    const results = await Promise.allSettled(toolCalls.map(runCall));

    for (const result of results) {
      if (result.status === "fulfilled") {
        history.push(result.value.message);
      }
    }

    const failed = results.find((result) => result.status === "rejected");

    if (failed?.status === "rejected") {
      throw failed.reason;
    }

    return results.some(
      (entry) => entry.status === "fulfilled" && entry.value.waitsForAnswers
    );
  }

  let waitingForAnswers = false;

  for (const call of toolCalls) {
    toolContext.signal?.throwIfAborted();
    const { message, waitsForAnswers } = await runCall(call);
    history.push(message);

    if (waitsForAnswers) {
      waitingForAnswers = true;
    }
  }

  return waitingForAnswers;
}

async function prepareVisualToolResult(
  result: ToolResult,
  preprocess?: AgentChatSessionOptions["preprocessUserContent"]
): Promise<{
  result: ToolResult;
  attachments?: MessageContentPart[];
  /** The tool's own images, so the chat UI can show them. */
  images?: ImageAttachment[];
}> {
  const parsed = VisualToolResultSchema.safeParse(result);

  if (!parsed.success) {
    return { result };
  }

  const parsedImages = z
    .array(ImageAttachmentSchema)
    .safeParse(parsed.data.images);

  if (!parsedImages.success) {
    return { result };
  }

  const images = parsedImages.data;
  const firstImage = images[0];

  if (!firstImage) {
    return { result };
  }

  const metadata = { ...parsed.data };
  delete metadata.images;

  try {
    const content = normalizeUserContent("", images);
    const prepared = preprocess ? await preprocess(content) : content;

    return {
      attachments: Array.isArray(prepared)
        ? prepared
        : [{ text: prepared, type: "text" }],
      images,
      result: metadata,
    };
  } catch (error) {
    return {
      images,
      result: {
        ...metadata,
        content:
          "Image contents were not inspected. Only file metadata is available; do not infer what the image shows.",
        inspected: false,
        mediaType: firstImage.mediaType,
        reason: error instanceof Error ? error.message : String(error),
      },
    };
  }
}

// The prompt names the user's timezone, so today's date must be in it too.
function formatCurrentDate(timeZone = "UTC"): string {
  return new Date().toLocaleDateString("en-US", {
    day: "numeric",
    month: "long",
    timeZone,
    weekday: "long",
    year: "numeric",
  });
}

async function generateReply(
  provider: ProviderClient,
  systemPrompt: string,
  history: ChatMessage[],
  tools: ReturnType<typeof toLlmToolDefinitions> | undefined,
  providerOptions: ProviderChatOptions | undefined,
  mode: "send" | "stream",
  handlers?: StreamHandlers,
  rehydrateMessagesForProvider?: (
    messages: readonly ChatMessage[],
    options: RehydrateMessagesOptions
  ) => Promise<ChatMessage[]>,
  signal?: AbortSignal,
  toolGroupId?: string,
  timeZone?: string
) {
  const dateLine = `Today is ${formatCurrentDate(timeZone)}.`;
  // All tool replies must precede the visual content, including parallel calls.
  // Expand only for the provider so these don't become fabricated user turns.
  const expanded: ChatMessage[] = [];

  const modelHistory = selectModelHistory(history);

  const lastUserIndex = modelHistory.findLastIndex(
    (message) => message.role === "user"
  );

  let attachments: MessageContentPart[] = [];
  let turnStartIndex: number | undefined;

  for (const [index, message] of modelHistory.entries()) {
    if (index === lastUserIndex) {
      turnStartIndex = expanded.length;
    }

    if (message.role === "tool" && message.attachments?.length) {
      const { attachments: parts, ...toolMessage } = message;
      expanded.push(toolMessage);

      // Page images are turn-local evidence. Keep their source metadata and
      // stored attachments; a later turn can fetch the page again to inspect it.
      if (message.name !== "web_fetch" || index > lastUserIndex) {
        attachments.push(
          {
            text: `Image output from ${message.name} (${message.toolCallId}): ${message.content}`,
            type: "text",
          },
          ...parts
        );
      }
    } else {
      expanded.push(message);
    }

    if (attachments.length && modelHistory[index + 1]?.role !== "tool") {
      expanded.push({ content: attachments, role: "user" });
      attachments = [];
    }
  }

  const messages =
    rehydrateMessagesForProvider === undefined
      ? expanded
      : await rehydrateMessagesForProvider(expanded, {
          toolNames: tools?.map((tool) => tool.name) ?? [],
          turnStartIndex,
        });

  const thinkingOption = providerOptions?.thinking;

  // A tool can add an image mid-turn. Hosted search stops there; thinking stays.
  const imageOptions = thinkingOption
    ? { thinking: thinkingOption }
    : undefined;

  const input = {
    messages,
    providerOptions: messagesIncludeUserImages(messages)
      ? imageOptions
      : providerOptions,
    signal,
    system: `${systemPrompt}\n\n${dateLine}`,
    tools,
  };

  if (mode === "stream" && handlers) {
    let content = "";
    let thinking = "";
    let thinkingStartedAt: number | undefined;
    let thinkingDurationMs: number | undefined;
    const pendingToolInputs = new Map<string, string>();

    const finishThinking = () => {
      if (thinkingStartedAt !== undefined) {
        thinkingDurationMs =
          (thinkingDurationMs ?? 0) +
          Math.max(0, Date.now() - thinkingStartedAt);
        thinkingStartedAt = undefined;
      }
    };

    try {
      const result = await provider.streamChat(input, {
        onChunk: (delta) => {
          if (signal?.aborted) {
            return;
          }

          content += delta;

          if (delta) {
            finishThinking();
          }

          handlers.onChunk(delta);
        },
        onRetry: () => handlers.onProviderRetry?.(),
        onThinking: (delta) => {
          if (signal?.aborted) {
            return;
          }

          thinking += delta;

          if (delta) {
            thinkingStartedAt ??= Date.now();
          }

          handlers.onThinking?.(delta);
        },
        onToolEnd: (event) => handlers.onToolEnd?.({ ...event, toolGroupId }),
        onToolInputDelta: (event) => {
          finishThinking();
          pendingToolInputs.set(event.toolCallId, event.tool);
          handlers.onToolInputDelta?.({ ...event, toolGroupId });
        },
        onToolStart: (event) => {
          finishThinking();
          pendingToolInputs.delete(event.toolCallId);
          handlers.onToolStart?.({ ...event, toolGroupId });
        },
      });

      signal?.throwIfAborted();
      finishThinking();

      return thinkingDurationMs === undefined
        ? result
        : {
            ...result,
            assistantMessage: {
              ...result.assistantMessage,
              thinkingDurationMs,
            },
          };
    } catch (error) {
      // A connection or provider failure (5xx) that lands after a chunk or a
      // tool call has gone out is the same shape as a broken stream: keep the
      // partial reply in history, close the steps that never got their tool
      // end, and let the interrupted path retry it once with its note, instead
      // of the turn gate replaying the call from scratch and streaming the
      // same text again. A step can make more than one request (Anthropic
      // pause_turn), so a later request can fail after output.
      const retryableFailure =
        isTransientConnectionError(error) ||
        (error instanceof NakamaApiError && error.status >= 500);

      const streamError =
        (content || thinking || pendingToolInputs.size > 0) &&
        retryableFailure &&
        !(error instanceof ProviderStreamInterruptedError)
          ? Object.assign(
              new ProviderStreamInterruptedError(
                MODEL_CONNECTION_CLOSED_MESSAGE
              ),
              { cause: error }
            )
          : error;

      const interrupted = streamError instanceof ProviderStreamInterruptedError;

      // Tool calls cut off by the broken stream never run; close their steps.
      if (interrupted) {
        for (const [toolCallId, tool] of pendingToolInputs) {
          handlers.onToolEnd?.({
            result: { error: streamError.message },
            tool,
            toolCallId,
            toolGroupId,
          });
        }
      }

      // The retry replays history, and providers such as DeepSeek reject an
      // assistant message with no content. Keep a cut-off reply only with text.
      const keepPartial = interrupted
        ? Boolean(content.trim())
        : Boolean(content || thinking);

      if ((signal?.aborted || interrupted) && keepPartial) {
        finishThinking();

        const message: ChatMessage = {
          content,
          role: "assistant",
        };

        if (thinking) {
          message.thinking = thinking;
        }

        if (thinkingDurationMs !== undefined) {
          message.thinkingDurationMs = thinkingDurationMs;
        }

        history.push(message);
      }

      throw streamError;
    }
  }

  return provider.generateChat(input);
}

function buildProviderOptions(
  dependencies: AgentDependencies,
  options: { webSearch: boolean }
): ProviderChatOptions | undefined {
  const base = dependencies.chatOptions;

  const thinking = base?.thinking?.enabled ? base.thinking : undefined;

  const webSearch = options.webSearch ? true : undefined;

  if (!(webSearch || thinking)) {
    return;
  }

  const providerOptions: ProviderChatOptions = {};

  if (webSearch) {
    providerOptions.webSearch = true;
  }

  if (thinking) {
    providerOptions.thinking = thinking;
  }

  return providerOptions;
}
