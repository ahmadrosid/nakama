import type {
  ChatCompletionResult,
  ChatMessage,
  CompactionResponse,
  LlmToolDefinition,
  ProviderClient,
  ProviderName,
  ToolContext,
} from "@nakama/core";
import {
  estimateUserContentTokens,
  NakamaApiError,
  stripImagesForCompaction,
} from "@nakama/core";

const COMPACTION_BUFFER = 20_000;

// Pruning thresholds are fractions of the model's usable context so that
// large-window models keep their history intact when tool output is small
// relative to the window, while small-window models still reclaim tokens
// before overflow. See #342.
const PRUNE_PROTECT_FRACTION = 0.5;

const PRUNE_MINIMUM_FRACTION = 0.1;

const TAIL_TURNS = 2;

const TOKEN_ESTIMATE_RATIO = 4;

const PRUNE_TRUNCATION = "[output truncated by compaction]";

const COMPACTION_SYSTEM =
  "You summarize conversation history for context continuity. Follow the user instructions exactly.";

const SUMMARY_TEMPLATE = `Output exactly the Markdown structure shown inside <template> and keep the section order unchanged. Do not include the <template> tags in your response.
<template>
## Goal
- [single-sentence task summary]

## Constraints & Preferences
- [user constraints, preferences, specs, or "(none)"]

## Progress
### Done
- [completed work or "(none)"]

### In Progress
- [current work or "(none)"]

### Blocked
- [blockers or "(none)"]

## Key Decisions
- [decision and why, or "(none)"]

## Next Steps
- [ordered next actions or "(none)"]

## Critical Context
- [important technical facts, errors, open questions, or "(none)"]

## Relevant Files
- [file or directory path: why it matters, or "(none)"]
</template>

Rules:
- Keep every section, even when empty.
- Use terse bullets, not prose paragraphs.
- Preserve exact file paths, commands, error strings, and identifiers when known.
- Do not mention the summary process or that context was compacted.`;

// The summary goes before the user message, so the model could read that
// message as work that has not started.
const CURRENT_TURN_NOTE =
  "The work above includes finished steps for the user message that follows. Continue from there and do not repeat finished steps.";

export interface CompactionConfig {
  /** Compact when the prompt fills this percent of the window. */
  compactAtPercent?: number;
  contextWindow: number;
  maxOutputTokens: number;
}

interface CompactionRange {
  head: ChatMessage[];
  tailStartIndex: number;
}

interface PruneToolOutputsResult {
  prunedTokens: number;
}

export interface CompactHistoryInput {
  compaction: CompactionConfig;
  force?: boolean;
  history: ChatMessage[];
  provider: ProviderClient;
  /** The organization's monthly quota, which also pays for the summary. */
  quota?: Pick<ToolContext, "assertCanStartLlmTurn" | "recordTurnUsage">;
  signal?: AbortSignal;
  systemPrompt: string;
  tools?: LlmToolDefinition[];
}

function estimateTokens(text: string): number {
  return Math.ceil(text.length / TOKEN_ESTIMATE_RATIO);
}

// Unsigned Gemini thinking is display-only. Signed parts are replayed and
// counted through providerContent instead.
// ACP agents keep their own history, so Nakama never replays thinking to them.
export function providerReplaysThinking(
  provider: ProviderName | "acp"
): boolean {
  return provider !== "gemini" && provider !== "acp";
}

function estimateMessageTokens(
  messages: readonly ChatMessage[],
  replaysThinking: boolean
): number {
  let total = 0;

  for (const message of messages) {
    if (message.role === "user") {
      total += estimateUserContentTokens(message.content);
      continue;
    }

    if (message.role === "assistant") {
      // When providerContent is present it is what providers replay (#340).
      // Count it verbatim (thinking/reasoning included) and skip content/
      // toolCalls, which already live inside it. OpenAI tool turns can
      // diverge slightly: Responses rebuilds function_call items from
      // toolCalls and drops id/status; that gap is accepted deliberately
      // rather than making the estimator provider-aware.
      if (message.providerContent?.length) {
        total += estimateTokens(JSON.stringify(message.providerContent));
      } else {
        total += estimateTokens(message.content);

        // The chat-completions mapper replays this trace as reasoning_content.
        // Anthropic and Responses carry it inside providerContent, counted
        // above, and their parsers set that whenever a trace is present.
        if (replaysThinking && message.thinking) {
          total += estimateTokens(message.thinking);
        }

        if (message.toolCalls?.length) {
          total += estimateTokens(JSON.stringify(message.toolCalls));
        }
      }

      continue;
    }

    total += estimateTokens(message.content);
    total += estimateUserContentTokens(message.attachments ?? []);
  }

  return total;
}

export interface HistoryTokenBreakdown {
  conversation: number;
  systemPrompt: number;
  toolDefinitions: number;
}

export function estimateHistoryTokenBreakdown(
  messages: readonly ChatMessage[],
  systemPrompt: string,
  tools?: LlmToolDefinition[],
  replaysThinking = true
): HistoryTokenBreakdown {
  return {
    conversation: estimateMessageTokens(messages, replaysThinking),
    systemPrompt: estimateTokens(systemPrompt),
    toolDefinitions: estimateTokens(JSON.stringify(tools ?? [])),
  };
}

export function estimateHistoryTokens(
  messages: readonly ChatMessage[],
  systemPrompt: string,
  tools?: LlmToolDefinition[],
  replaysThinking = true
): number {
  const breakdown = estimateHistoryTokenBreakdown(
    messages,
    systemPrompt,
    tools,
    replaysThinking
  );

  return (
    breakdown.systemPrompt + breakdown.conversation + breakdown.toolDefinitions
  );
}

function reservedTokens(maxOutputTokens: number): number {
  return Math.min(COMPACTION_BUFFER, maxOutputTokens);
}

/** The window without the room for the reply, whatever the operator set. */
function windowTokens(compaction: CompactionConfig): number {
  return compaction.contextWindow - reservedTokens(compaction.maxOutputTokens);
}

export function usableContextTokens(compaction: CompactionConfig): number {
  const { compactAtPercent = 100, contextWindow } = compaction;

  // The setting can only start compaction earlier. The reply keeps its room.
  return Math.min(
    windowTokens(compaction),
    Math.floor((contextWindow * compactAtPercent) / 100)
  );
}

export function isOverflow(
  usedTokens: number,
  compaction: CompactionConfig
): boolean {
  return usedTokens >= usableContextTokens(compaction);
}

type Turn = {
  start: number;
  end: number;
};

function getTurns(messages: readonly ChatMessage[]): Turn[] {
  const turns: Turn[] = [];

  for (let index = 0; index < messages.length; index += 1) {
    if (messages[index]?.role === "user") {
      turns.push({ end: messages.length, start: index });
    }
  }

  for (let index = 0; index < turns.length - 1; index += 1) {
    turns[index]!.end = turns[index + 1]!.start;
  }

  return turns;
}

function findPreviousSummary(
  messages: readonly ChatMessage[]
): string | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];

    if (
      message?.role === "assistant" &&
      message.summary &&
      message.content.trim()
    ) {
      return message.content.trim();
    }
  }
}

function buildCompactionPrompt(previousSummary?: string): string {
  const anchor = previousSummary
    ? [
        "Update the anchored summary below using the conversation history above.",
        "Preserve still-true details, remove stale details, and merge in the new facts.",
        "<previous-summary>",
        previousSummary,
        "</previous-summary>",
      ].join("\n")
    : "Create a new anchored summary from the conversation history above.";

  return `${anchor}\n\n${SUMMARY_TEMPLATE}`;
}

export function selectCompactionRange(
  messages: readonly ChatMessage[],
  tailTurns = TAIL_TURNS
): CompactionRange {
  const turns = getTurns(messages);

  if (turns.length <= tailTurns) {
    return { head: messages.slice(0, 0), tailStartIndex: 0 };
  }

  const tailStartIndex = turns[turns.length - tailTurns]!.start;

  if (tailStartIndex <= 0) {
    return { head: messages.slice(0, 0), tailStartIndex: 0 };
  }

  return {
    head: messages.slice(0, tailStartIndex),
    tailStartIndex,
  };
}

/**
 * Keeps the last user message and the newest step, which the model may not have
 * read yet. Cutting at an assistant message keeps tool calls with their results.
 */
function selectCurrentTurnRange(messages: readonly ChatMessage[]) {
  const userIndex = messages.findLastIndex(({ role }) => role === "user");
  const stepIndex = messages.findLastIndex(({ role }) => role === "assistant");
  const hasFinishedSteps = userIndex >= 0 && stepIndex > userIndex + 1;
  const head = messages.slice(0, hasFinishedSteps ? stepIndex : userIndex);

  // Without a user message, or with only an old summary, nothing can shrink.
  if (
    userIndex < 0 ||
    head.every((message) => message.role === "assistant" && message.summary)
  ) {
    return { hasFinishedSteps: false, head: [], tail: [...messages] };
  }

  const tail = messages.slice(head.length);

  return {
    hasFinishedSteps,
    head,
    tail: hasFinishedSteps
      ? [...messages.slice(userIndex, userIndex + 1), ...tail]
      : tail,
  };
}

/**
 * A large user message stays in every request, so a summary of a few small
 * steps frees almost nothing. Without this check each round would pay for one.
 * It measures against the window: the system prompt and tools can pass a low
 * compactAtPercent on their own, and a share of that limit is soon reached.
 */
export function canShrinkHistory(
  messages: readonly ChatMessage[],
  compaction: CompactionConfig,
  replaysThinking: boolean
): boolean {
  const kept = new Set(selectCurrentTurnRange(messages).tail);

  const removable = messages.filter(
    (message) =>
      !(kept.has(message) || (message.role === "assistant" && message.summary))
  );

  return (
    estimateMessageTokens(removable, replaysThinking) >
    windowTokens(compaction) * PRUNE_MINIMUM_FRACTION
  );
}

/**
 * The part of the history the model gets. A summary made during a turn sits
 * after the steps it covers. Those steps stay in the history until the next
 * message, because file delivery and the web chat read the finished turn.
 */
export function selectModelHistory(history: ChatMessage[]): ChatMessage[] {
  const summaryIndex = history.findLastIndex(
    (message) => message.role === "assistant" && message.summary
  );

  if (summaryIndex <= 0) {
    return history;
  }

  const userMessage = history
    .slice(0, summaryIndex)
    .findLast(({ role }) => role === "user");

  return [
    ...history.slice(summaryIndex, summaryIndex + 1),
    ...(userMessage ? [userMessage] : []),
    ...history.slice(summaryIndex + 1),
  ];
}

export function pruneToolOutputs(
  messages: ChatMessage[],
  compaction: CompactionConfig
): PruneToolOutputsResult {
  // Not the operator's limit, or tool outputs would go long before it.
  const usable = windowTokens(compaction);
  const protect = Math.floor(usable * PRUNE_PROTECT_FRACTION);
  const minimum = Math.floor(usable * PRUNE_MINIMUM_FRACTION);

  // Degenerate configs (small contextWindow vs. maxOutputTokens) yield a
  // non-positive usable budget; pruning would have nothing to protect.
  if (usable <= 0) {
    return { prunedTokens: 0 };
  }

  let total = 0;
  let pruned = 0;
  const pruneIndexes: number[] = [];
  let turns = 0;

  for (
    let messageIndex = messages.length - 1;
    messageIndex >= 0;
    messageIndex -= 1
  ) {
    const message = messages[messageIndex];

    if (!message) {
      continue;
    }

    if (message.role === "user") {
      turns += 1;
    }

    if (turns < 2) {
      continue;
    }

    if (message.role === "assistant" && message.summary) {
      break;
    }

    if (message.role !== "tool") {
      continue;
    }

    if (message.content === PRUNE_TRUNCATION) {
      break;
    }

    const estimate =
      estimateTokens(message.content) +
      estimateUserContentTokens(message.attachments ?? []);

    total += estimate;

    if (total <= protect) {
      continue;
    }

    pruned += estimate;
    pruneIndexes.push(messageIndex);
  }

  if (pruned <= minimum) {
    return { prunedTokens: 0 };
  }

  // Copy-on-write (#589): replace slots so in-flight providers keep originals.
  for (const index of pruneIndexes) {
    const message = messages[index];

    if (!message || message.role !== "tool") {
      continue;
    }

    messages[index] = {
      ...message,
      attachments: undefined,
      content: PRUNE_TRUNCATION,
    };
  }

  return { prunedTokens: pruned };
}

export async function compactHistory(
  input: CompactHistoryInput
): Promise<CompactionResponse> {
  const messagesBefore = input.history.length;
  const { prunedTokens } = pruneToolOutputs(input.history, input.compaction);

  const replaysThinking = providerReplaysThinking(input.provider.name);

  const estimate = (messages: readonly ChatMessage[]) =>
    estimateHistoryTokens(
      messages,
      input.systemPrompt,
      input.tools,
      replaysThinking
    );

  const overflows = (messages: readonly ChatMessage[]) =>
    isOverflow(estimate(messages), input.compaction);

  // While the prompt still fits the window, a summary must free enough to pay
  // for itself.
  const shouldSummarize =
    input.force === true ||
    (overflows(input.history) &&
      (estimate(input.history) >= windowTokens(input.compaction) ||
        canShrinkHistory(input.history, input.compaction, replaysThinking)));

  if (!shouldSummarize) {
    return {
      action: prunedTokens > 0 ? "pruned" : "none",
      messagesAfter: input.history.length,
      messagesBefore,
      prunedTokens: prunedTokens > 0 ? prunedTokens : undefined,
    };
  }

  const olderTurns = selectCompactionRange(input.history);
  const lastTurns = input.history.slice(olderTurns.tailStartIndex);

  // The last two turns can be the whole history, or too large to keep.
  const { hasFinishedSteps, head, tail } =
    olderTurns.head.length === 0 || overflows(lastTurns)
      ? selectCurrentTurnRange(input.history)
      : { hasFinishedSteps: false, head: olderTurns.head, tail: lastTurns };

  if (head.length === 0) {
    return {
      action: prunedTokens > 0 ? "pruned" : "none",
      messagesAfter: input.history.length,
      messagesBefore,
      prunedTokens: prunedTokens > 0 ? prunedTokens : undefined,
    };
  }

  const previousSummary = findPreviousSummary(head);
  const compactionPrompt = buildCompactionPrompt(previousSummary);

  const messages: ChatMessage[] = [
    ...stripImagesForCompaction(head),
    { content: compactionPrompt, role: "user" },
  ];

  const releaseReservation = await input.quota?.assertCanStartLlmTurn?.(
    estimateHistoryTokens(
      messages,
      COMPACTION_SYSTEM,
      undefined,
      replaysThinking
    ) + input.compaction.maxOutputTokens
  );

  let result: ChatCompletionResult;

  try {
    result = await input.provider.generateChat({
      messages,
      signal: input.signal,
      system: COMPACTION_SYSTEM,
    });

    try {
      // The user did not send a message for this call, so it is not a turn.
      input.quota?.recordTurnUsage?.({
        estimated: Boolean(result.usage?.estimated ?? !result.usage),
        inputTokens: result.usage?.inputTokens ?? 0,
        outputTokens: result.usage?.outputTokens ?? 0,
        turns: 0,
      });
    } catch {
      // never let accounting break a turn
    }
  } finally {
    await releaseReservation?.().catch(() => {
      // Safe to drop: a hold that is not released stops counting after an hour.
    });
  }

  const summary =
    result.content.trim() || result.assistantMessage.content.trim();

  // A blank summary would erase the older messages from the model's context.
  if (!summary) {
    throw new NakamaApiError(
      "The model returned an empty summary, so the chat was not compacted. Try again.",
      502
    );
  }

  const summaryMessage: Extract<ChatMessage, { role: "assistant" }> = {
    content: hasFinishedSteps ? `${summary}\n\n${CURRENT_TURN_NOTE}` : summary,
    role: "assistant",
    summary: true,
  };

  input.history.splice(0, input.history.length, summaryMessage, ...tail);

  return {
    action: "summarized",
    messagesAfter: input.history.length,
    messagesBefore,
    prunedTokens: prunedTokens > 0 ? prunedTokens : undefined,
  };
}
