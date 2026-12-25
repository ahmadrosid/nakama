import type {
  ChatCompletionResult,
  ChatMessage,
  GenerateChatInput,
  GenerateTextInput,
  GenerateTextResult,
  LlmToolDefinition,
  StreamChatHandlers,
  ThinkingEffort,
  ToolCall,
} from "@nakama/core";
import {
  MODEL_CONNECTION_CLOSED_MESSAGE,
  NakamaApiError,
  ProviderStreamInterruptedError,
} from "@nakama/core";
import {
  clampThinkingEffort,
  isThinkingEffort,
} from "@nakama/core/thinking-effort";
import { z } from "zod";

export type ProviderJsonValue =
  | string
  | number
  | boolean
  | null
  | ProviderJsonValue[]
  | ProviderJsonRecord;

export interface ProviderJsonRecord {
  [key: string]: ProviderJsonValue;
}

const providerNumberSchema = z.number().finite();

const providerStringSchema = z.string();

export function readProviderNumber<Value>(value: Value): number | undefined {
  const parsed = providerNumberSchema.safeParse(value);

  return parsed.success ? parsed.data : undefined;
}

export function readProviderString<Value>(value: Value): string | undefined {
  const parsed = providerStringSchema.safeParse(value);

  return parsed.success ? parsed.data : undefined;
}

export function buildTokenUsage(options: {
  cachedInputTokens?: unknown;
  inputTokens?: unknown;
  outputTokens?: unknown;
  totalTokens?: unknown;
}): ChatCompletionResult["usage"] | undefined {
  const cachedInputTokens = readProviderNumber(options.cachedInputTokens);
  let inputTokens = readProviderNumber(options.inputTokens);
  let outputTokens = readProviderNumber(options.outputTokens);
  let totalTokens = readProviderNumber(options.totalTokens);

  if (inputTokens === undefined && outputTokens === undefined) {
    return;
  }

  if (
    inputTokens === undefined &&
    totalTokens !== undefined &&
    outputTokens !== undefined
  ) {
    inputTokens = Math.max(totalTokens - outputTokens, 0);
  }

  if (
    outputTokens === undefined &&
    totalTokens !== undefined &&
    inputTokens !== undefined
  ) {
    outputTokens = Math.max(totalTokens - inputTokens, 0);
  }

  if (inputTokens === undefined || outputTokens === undefined) {
    return;
  }

  if (totalTokens === undefined) {
    totalTokens = inputTokens + outputTokens;
  }

  const usage: NonNullable<ChatCompletionResult["usage"]> = {
    inputTokens,
    outputTokens,
    totalTokens,
  };

  // A zero carries the same information as the provider saying nothing, and
  // emitting it would change the shape of every existing usage object.
  if (cachedInputTokens) {
    usage.cachedInputTokens = cachedInputTokens;
  }

  return usage;
}

export function extractOpenAITokenUsage<Value>(
  value: Value
): ChatCompletionResult["usage"] | undefined {
  const record = readRecord(value);
  // OpenAI counts cached tokens inside prompt_tokens, so this is a subset.
  const details = readRecord(record.prompt_tokens_details);

  return buildTokenUsage({
    cachedInputTokens: details.cached_tokens,
    inputTokens: record.prompt_tokens,
    outputTokens: record.completion_tokens,
    totalTokens: record.total_tokens,
  });
}

export function extractGeminiTokenUsage<Value>(
  value: Value
): ChatCompletionResult["usage"] | undefined {
  const record = readRecord(value);

  return buildTokenUsage({
    cachedInputTokens: record.cachedContentTokenCount,
    inputTokens: record.promptTokenCount,
    outputTokens: record.candidatesTokenCount,
    totalTokens: record.totalTokenCount,
  });
}

export function notifyToolInputDelta(
  handlers: StreamChatHandlers | undefined,
  call: { id: string; name: string; arguments: string },
  delta: string
): void {
  if (!(handlers?.onToolInputDelta && call.id && call.name && delta)) {
    return;
  }

  handlers.onToolInputDelta({
    accumulatedArguments: call.arguments,
    delta,
    tool: call.name,
    toolCallId: call.id,
  });
}

export function buildChatCompletionResult(options: {
  content: string | null | undefined;
  providerContent?: unknown[];
  toolCalls: ToolCall[];
  thinking?: string | null | undefined;
  truncated?: boolean;
  usage?: ChatCompletionResult["usage"];
}): ChatCompletionResult {
  const content = options.content?.trim() ?? "";
  const thinking = options.thinking?.trim();

  const assistantMessage: Extract<ChatMessage, { role: "assistant" }> = {
    content,
    role: "assistant",
  };

  if (options.providerContent?.length) {
    assistantMessage.providerContent = options.providerContent;
  }

  if (thinking) {
    assistantMessage.thinking = thinking;
  }

  if (options.toolCalls.length > 0) {
    assistantMessage.toolCalls = options.toolCalls;
  }

  const result: ChatCompletionResult = {
    assistantMessage,
    content,
    toolCalls: options.toolCalls,
  };

  if (options.truncated) {
    result.truncated = true;
  }

  if (options.usage) {
    result.usage = options.usage;
  }

  return result;
}

/**
 * Drop orphaned assistant tool_calls / tool results so partial histories cannot
 * produce provider 400s ("insufficient tool messages following tool_calls").
 * Intact tool_call ↔ tool pairs are left untouched.
 */
export function sanitizeToolCallHistory(
  messages: ChatMessage[]
): ChatMessage[] {
  const toolResultIds = new Set(
    messages.flatMap((message) =>
      message.role === "tool" ? [message.toolCallId] : []
    )
  );

  const validToolCallIds = new Set<string>();

  for (const message of messages) {
    if (message.role !== "assistant" || !message.toolCalls?.length) {
      continue;
    }

    const ids = message.toolCalls.map((call) => call.id);

    if (ids.every((id) => toolResultIds.has(id))) {
      for (const id of ids) {
        validToolCallIds.add(id);
      }
    }
  }

  return messages.filter((message) => {
    if (message.role === "assistant" && message.toolCalls?.length) {
      return message.toolCalls.every((call) => validToolCallIds.has(call.id));
    }

    if (message.role === "tool") {
      return validToolCallIds.has(message.toolCallId);
    }

    return true;
  });
}

export interface SseEvent {
  data: string;
  event: string;
}

export async function readSseEvents(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: SseEvent) => void | Promise<void>
): Promise<boolean> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let sawDone = false;

  while (true) {
    const { done, value } = await readStreamChunk(reader);

    if (value) {
      buffer += decoder.decode(value, { stream: true });
    }

    if (done) {
      buffer += decoder.decode();
    }

    while (true) {
      const boundary = findSseBoundary(buffer);

      if (!boundary) {
        break;
      }

      const eventBlock = buffer.slice(0, boundary.index);
      buffer = buffer.slice(boundary.index + boundary.length);
      sawDone = (await emitSseEvent(eventBlock, onEvent)) || sawDone;
    }

    if (done) {
      break;
    }
  }

  if (buffer.trim()) {
    sawDone = (await emitSseEvent(buffer, onEvent)) || sawDone;
  }

  return sawDone;
}

// A socket that drops mid-stream (ECONNRESET) becomes an interruption, so the
// chat loop retries once. Cancels and deadlines keep their own errors.
async function readStreamChunk(
  reader: ReadableStreamDefaultReader<Uint8Array>
): ReturnType<ReadableStreamDefaultReader<Uint8Array>["read"]> {
  try {
    return await reader.read();
  } catch (error) {
    if (
      error instanceof Error &&
      (error.name === "AbortError" || error.name === "TimeoutError")
    ) {
      throw error;
    }

    throw Object.assign(
      new ProviderStreamInterruptedError(MODEL_CONNECTION_CLOSED_MESSAGE),
      { cause: error }
    );
  }
}

async function emitSseEvent(
  eventBlock: string,
  onEvent: (event: SseEvent) => void | Promise<void>
): Promise<boolean> {
  let event = "message";
  const dataLines: string[] = [];

  for (const line of eventBlock.split(/\r?\n/)) {
    const eventValue = readSseField(line, "event:");

    if (eventValue !== null) {
      event = eventValue.trim() || "message";
      continue;
    }

    const dataValue = readSseField(line, "data:");

    if (dataValue !== null) {
      dataLines.push(dataValue);
    }
  }

  const data = dataLines.join("\n");
  const normalized = data.trim();

  if (normalized === "[DONE]") {
    return true;
  }

  if (!normalized) {
    return false;
  }

  await onEvent({ data, event });

  return false;
}

function findSseBoundary(
  buffer: string
): { index: number; length: number } | null {
  const match = /\r?\n\r?\n/.exec(buffer);

  if (!match || match.index === undefined) {
    return null;
  }

  return {
    index: match.index,
    length: match[0].length,
  };
}

function readSseField(line: string, prefix: string): string | null {
  if (!line.startsWith(prefix)) {
    return null;
  }

  let value = line.slice(prefix.length);

  if (value.startsWith(" ")) {
    value = value.slice(1);
  }

  return value;
}

export function parseJsonRecord(raw: string): ProviderJsonRecord {
  const trimmed = raw.trim();

  if (!trimmed) {
    return {};
  }

  try {
    const parsed = JSON.parse(trimmed);

    return readRecord(parsed);
  } catch {
    return {};
  }
}

export interface PendingToolCall {
  arguments: string;
  id: string;
  name: string;
}

export function mergePendingToolCall(
  pending: Map<number, PendingToolCall>,
  toolDelta: {
    index?: number;
    id?: string;
    function?: { name?: string; arguments?: string };
  }
): void {
  const index = toolDelta.index ?? 0;

  const current = pending.get(index) ?? {
    arguments: "",
    id: "",
    name: "",
  };

  if (toolDelta.id) {
    current.id = toolDelta.id;
  }

  if (toolDelta.function?.name) {
    current.name = toolDelta.function.name;
  }

  if (toolDelta.function?.arguments) {
    current.arguments += toolDelta.function.arguments;
  }

  pending.set(index, current);
}

export function finalizePendingToolCalls(
  pending: Map<number, PendingToolCall>
): ToolCall[] {
  return [...pending.entries()]
    .sort(([left], [right]) => left - right)
    .map(([, call]) => call)
    .flatMap((call) => {
      if (!(call.id && call.name)) {
        return [];
      }

      return [
        {
          arguments: parseJsonRecord(call.arguments),
          id: call.id,
          name: call.name,
        },
      ];
    });
}

/**
 * Anthropic and Gemini need a user turn first. History can start with an
 * assistant turn (a compacted summary, a thread root), so the mappers put this
 * neutral user turn in front without a change to stored history.
 */
export const LEADING_ASSISTANT_USER_ANCHOR = "(Earlier conversation follows.)";

export function readRecord<Value>(value: Value): ProviderJsonRecord {
  if (!(value instanceof Object) || Array.isArray(value)) {
    return {};
  }

  // SAFETY: Provider records come from JSON or SDK-decoded JSON payloads.
  return value as ProviderJsonRecord;
}

const loggedEnumRewrites = new WeakSet<object>();

/**
 * Gemini rejects a function-declaration enum with an empty or non-scalar member,
 * and MCP servers publish such schemas. Gateways cannot tell which model sits
 * behind them, so they drop those members too: an absent member still allows the
 * request, while the empty one fails the whole turn. Unchanged tools keep their
 * original schema object.
 */
export function dropEmptyToolEnumMembers(
  tools: LlmToolDefinition[] | undefined,
  label: string
): LlmToolDefinition[] | undefined {
  return tools?.map((tool) => {
    const parameters = dropEmptyEnumMembers(tool.parameters);

    if (parameters === tool.parameters) {
      return tool;
    }

    if (!loggedEnumRewrites.has(tool.parameters)) {
      loggedEnumRewrites.add(tool.parameters);
      console.warn(
        `${label}: removed empty or non-scalar enum members from the "${tool.name}" tool schema.`
      );
    }

    return { ...tool, parameters };
  });
}

// Keywords whose value is one subschema or a list of subschemas. Other keys
// (default, examples, const, x-*) hold data and stay as published.
const SUBSCHEMA_KEYS = new Set([
  "additionalItems",
  "additionalProperties",
  "allOf",
  "anyOf",
  "contains",
  "else",
  "if",
  "items",
  "not",
  "oneOf",
  "prefixItems",
  "propertyNames",
  "then",
  "unevaluatedItems",
  "unevaluatedProperties",
]);

// Keywords whose value maps names to subschemas.
const SUBSCHEMA_MAP_KEYS = new Set([
  "$defs",
  "definitions",
  "dependentSchemas",
  "patternProperties",
  "properties",
]);

const usableEnumMemberSchema = z.union([
  z.string().min(1),
  providerNumberSchema,
  z.boolean(),
]);

function dropEmptyEnumMembers<Schema>(schema: Schema): Schema {
  if (!isJsonRecord(schema)) {
    return schema;
  }

  const entries = Object.entries(schema);

  const next = entries.flatMap(([key, entry]) => {
    const value = sanitizeSchemaKeyword(key, entry);

    return value === undefined ? [] : [[key, value] as const];
  });

  const changed =
    next.length !== entries.length ||
    next.some(([, value], index) => value !== entries[index]?.[1]);

  // SAFETY: Only enum members were removed; every other key keeps its shape.
  return changed ? (Object.fromEntries(next) as Schema) : schema;
}

function sanitizeSchemaKeyword(
  key: string,
  entry: ProviderJsonValue
): ProviderJsonValue | undefined {
  if (key === "enum") {
    if (!Array.isArray(entry)) {
      return entry;
    }

    const members = entry.filter(
      (member) => usableEnumMemberSchema.safeParse(member).success
    );

    if (members.length === entry.length) {
      return entry;
    }

    return members.length > 0 ? members : undefined;
  }

  if (SUBSCHEMA_KEYS.has(key)) {
    return Array.isArray(entry)
      ? sanitizeEach(entry)
      : dropEmptyEnumMembers(entry);
  }

  if (SUBSCHEMA_MAP_KEYS.has(key) && isJsonRecord(entry)) {
    const entries = Object.entries(entry);
    const values = entries.map(([, value]) => value);
    const sanitized = sanitizeEach(values);

    return sanitized === values
      ? entry
      : Object.fromEntries(
          entries.map(([name], index) => [name, sanitized[index] ?? null])
        );
  }

  return entry;
}

function sanitizeEach(values: ProviderJsonValue[]): ProviderJsonValue[] {
  const next = values.map(dropEmptyEnumMembers);

  return next.every((value, index) => value === values[index]) ? values : next;
}

// Also accepts null-prototype objects, which `instanceof Object` misses.
function isJsonRecord<Value>(
  value: Value
): value is Value & ProviderJsonRecord {
  if (value === null || value === undefined || Array.isArray(value)) {
    return false;
  }

  return value instanceof Object || Object.getPrototypeOf(value) === null;
}

/** Defaults a missing effort to medium and lowers it to what the host and model accept. */
export function normalizeThinkingEffort(
  effort: ThinkingEffort | undefined,
  model: string,
  provider: string
): ThinkingEffort {
  return isThinkingEffort(effort)
    ? clampThinkingEffort(effort, model, provider)
    : "medium";
}

const HTML_PAGE = /^<!doctype\s+html|^<html[\s>]/i;

export function formatHttpErrorBody(
  label: string,
  status: number,
  body: string
): string {
  const trimmed = body.trim();

  if (!trimmed) {
    return `${label} request failed (${status}).`;
  }

  if (HTML_PAGE.test(trimmed)) {
    return `${label} request failed (${status}): received an HTML error page.`;
  }

  try {
    const parsed = parseJsonRecord(trimmed);
    const nested = parsed.error;

    const record = readRecord(nested);
    const message = readProviderString(record.message)?.trim() ?? "";
    const type = readProviderString(record.type)?.trim() ?? "";

    if (message) {
      const upstream = readUpstreamReason(readRecord(record.metadata).raw);

      const reason =
        upstream && upstream !== message ? `${message}: ${upstream}` : message;

      return `${label} request failed (${status}${type ? ` ${type}` : ""}): ${reason}`;
    }

    const topLevelMessage = readProviderString(parsed.message)?.trim() ?? "";

    if (topLevelMessage) {
      return `${label} request failed (${status}): ${topLevelMessage}`;
    }
  } catch {
    // fall through to raw body
  }

  return `${label} request failed (${status}): ${trimmed.slice(0, 500)}`;
}

const MAX_UPSTREAM_REASON_LENGTH = 300;

/**
 * Gateways such as OpenRouter answer "Provider returned error" and put the
 * upstream reason (often a rate limit on a free model) in `error.metadata.raw`,
 * as plain text or as the upstream's own JSON body. HTML pages are not a reason.
 */
function readUpstreamReason<Value>(raw: Value): string | undefined {
  const text = readProviderString(raw)?.trim();

  if (!text || HTML_PAGE.test(text)) {
    return undefined;
  }

  const parsed = parseJsonRecord(text);

  const reason = text.startsWith("{")
    ? readProviderString(readRecord(parsed.error).message)?.trim() ||
      readProviderString(parsed.message)?.trim()
    : text;

  return reason ? reason.slice(0, MAX_UPSTREAM_REASON_LENGTH) : undefined;
}

/** A provider answered but the answer is unusable. The user sees the message. */
export function buildProviderResponseError(message: string): NakamaApiError {
  return new NakamaApiError(message, 502);
}

// Account refusals that some providers send without a 401/402/403: OpenAI
// sends an empty quota as a 429, Anthropic an empty balance as a 400.
const ACCOUNT_ERROR_KINDS = new Set(["billing_error", "insufficient_quota"]);

const LOW_CREDIT_MESSAGE = /credit balance is too low/i;

/** A provider's HTTP refusal. `status` is the one a client gets. */
export class ProviderHttpError extends NakamaApiError {
  /** The provider's own HTTP status. */
  readonly upstreamStatus: number;

  constructor(message: string, status: number, upstreamStatus: number) {
    super(message, status);
    this.upstreamStatus = upstreamStatus;
  }
}

/**
 * A rejected API key or an exhausted credit balance is the caller's account to
 * fix, not a Nakama bug: 400 so the global error handler's `status >= 500`
 * check never reports it and the chat loop does not retry it. Anything else
 * from the provider (rate limits, 5xx, timeouts) stays worth seeing.
 */
export function buildProviderHttpError(
  label: string,
  status: number,
  body: string
): ProviderHttpError {
  const parsed = parseJsonRecord(body);
  // Raw bodies nest the error under `error`; OpenAI SDK errors arrive flat.
  const error = { ...parsed, ...readRecord(parsed.error) };

  const accountRefused =
    status === 401 ||
    status === 402 ||
    status === 403 ||
    ACCOUNT_ERROR_KINDS.has(readProviderString(error.type) ?? "") ||
    ACCOUNT_ERROR_KINDS.has(readProviderString(error.code) ?? "") ||
    LOW_CREDIT_MESSAGE.test(readProviderString(error.message) ?? "");

  const clientStatus = accountRefused ? 400 : 502;

  return new ProviderHttpError(
    formatHttpErrorBody(label, status, body),
    clientStatus,
    status
  );
}

/** The `generateText` system prompt, asking for JSON or for plain text only. */
export function generateTextSystemPrompt(input: GenerateTextInput): string {
  return (input.format ?? "json") === "json"
    ? `${input.system}\n\nRespond with valid JSON only.`
    : `${input.system}\n\nReturn only the requested text. No JSON, labels, or markdown fences.`;
}

/** `generateText` for a provider that has only a chat call. */
export async function generateTextWithChat(
  runChat: (input: GenerateChatInput) => Promise<ChatCompletionResult>,
  input: GenerateTextInput,
  label: string
): Promise<GenerateTextResult> {
  const result = await runChat({
    messages: [{ content: input.prompt, role: "user" }],
    system: generateTextSystemPrompt(input),
  });

  const content = result.content.trim();

  if (!content) {
    throw new Error(`${label} returned an empty response.`);
  }

  const textResult: GenerateTextResult = { content };

  if (result.usage) {
    textResult.usage = result.usage;
  }

  return textResult;
}
