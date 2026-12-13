import { createHash } from "node:crypto";
import type Anthropic from "@anthropic-ai/sdk";
import type {
  ContentBlock,
  ContentBlockParam,
  MessageCreateParams,
  MessageParam,
  RawMessageStreamEvent,
  ToolResultBlockParam,
  ToolUnion,
} from "@anthropic-ai/sdk/resources/messages/messages";
import type {
  ChatCompletionResult,
  ChatMessage,
  GenerateChatInput,
  LlmToolDefinition,
  ProviderName,
  StreamChatHandlers,
  ToolCall,
} from "@nakama/core";
import { toAnthropicUserContent, WEB_SEARCH_TOOL_NAME } from "@nakama/core";
import { z } from "zod";
import { resolveModelLimits } from "../models";
import {
  buildTokenUsage,
  normalizeThinkingEffort,
  notifyToolInputDelta,
  parseJsonRecord,
  readRecord,
} from "../shared";

const MAX_PAUSE_CONTINUATIONS = 5;

const WEB_SEARCH_MAX_USES = 5;

const COMPACTED_SUMMARY_USER_ANCHOR = "Summarize the conversation so far.";

type AnthropicReplay = {
  model: string;
  system: string;
  thinking: Pick<MessageCreateParams, "thinking" | "output_config">;
  tools?: ToolUnion[];
};

function buildAnthropicTools(
  tools: LlmToolDefinition[] | undefined,
  webSearch: boolean
): ToolUnion[] | undefined {
  const customTools = tools?.length ? tools.map(toAnthropicCustomTool) : [];

  const hostedTools: ToolUnion[] = webSearch
    ? [
        {
          max_uses: WEB_SEARCH_MAX_USES,
          name: WEB_SEARCH_TOOL_NAME,
          type: "web_search_20250305",
        },
      ]
    : [];

  const combined = [...hostedTools, ...customTools];

  return combined.length > 0 ? combined : undefined;
}

export async function toAnthropicMessages(
  messages: ChatMessage[],
  provider: ProviderName = "anthropic",
  replay?: {
    model: string;
    system: string;
    thinking: Pick<MessageCreateParams, "thinking" | "output_config">;
    tools?: ToolUnion[];
  }
): Promise<MessageParam[]> {
  const result: MessageParam[] = [];

  for (const message of messages) {
    if (message.role === "user") {
      result.push({
        // SAFETY: The core converter maps each user part to the Anthropic wire shape.
        content: (await toAnthropicUserContent(
          message.content,
          provider
        )) as MessageParam["content"],
        role: "user",
      });
      continue;
    }

    if (message.role === "assistant") {
      let mappedAssistant: MessageParam | null = null;

      if (
        message.providerContent?.length &&
        message.providerContent.every(
          (part) => z.string().safeParse(readRecord(part).type).success
        )
      ) {
        const content: ContentBlockParam[] = [];

        for (const part of message.providerContent) {
          const block = readRecord(part);
          const { _nakamaPrefixHash, ...wireBlock } = block;

          if (
            replay?.model === "claude-sonnet-5-5" &&
            readRecord(replay.thinking.thinking).type === "between_tools" &&
            (block.type === "thinking" || block.type === "redacted_thinking") &&
            _nakamaPrefixHash !==
              anthropicPrefixHash(result, [...content, wireBlock], replay)
          ) {
            continue;
          }

          const storedBlock: unknown = wireBlock;
          // SAFETY: Stored provider blocks came from Anthropic responses; only internal metadata was removed.
          content.push(storedBlock as ContentBlockParam);
        }

        if (content.length) {
          mappedAssistant = { content, role: "assistant" };
        }
      } else {
        const blocks: ContentBlockParam[] = [];

        if (message.content.trim()) {
          blocks.push({ text: message.content, type: "text" });
        }

        for (const call of message.toolCalls ?? []) {
          blocks.push({
            id: call.id,
            input: call.arguments,
            name: call.name,
            type: "tool_use",
          });
        }

        mappedAssistant = {
          content: blocks.length > 0 ? blocks : message.content,
          role: "assistant",
        };
      }

      if (mappedAssistant) {
        // Anthropic requires messages[0] to use the "user" role; anchor a
        // leading compacted summary without mutating stored history.
        if (message.summary && result.length === 0) {
          result.push({ content: COMPACTED_SUMMARY_USER_ANCHOR, role: "user" });
        }

        result.push(mappedAssistant);
      }

      continue;
    }

    const last = result[result.length - 1];

    const toolResult: ToolResultBlockParam = {
      content: message.content,
      tool_use_id: message.toolCallId,
      type: "tool_result",
    };

    if (last?.role === "user" && Array.isArray(last.content)) {
      last.content.push(toolResult);
      continue;
    }

    result.push({
      content: [toolResult],
      role: "user",
    });
  }

  return result;
}

export function parseAnthropicContent(
  content: ContentBlock[] | undefined
): ChatCompletionResult {
  const textParts: string[] = [];
  const thinkingParts: string[] = [];
  const toolCalls: ToolCall[] = [];

  for (const block of content ?? []) {
    if (block.type === "thinking") {
      thinkingParts.push(block.thinking);
      continue;
    }

    if (block.type === "text") {
      textParts.push(block.text);
      continue;
    }

    if (block.type === "tool_use") {
      toolCalls.push({
        arguments: readRecord(block.input),
        id: block.id,
        name: block.name,
      });
    }
  }

  const contentText = textParts.join("").trim();
  const thinkingText = thinkingParts.join("").trim();
  const providerContent = content?.length ? content : undefined;

  const assistantMessage: Extract<ChatMessage, { role: "assistant" }> = {
    content: contentText,
    role: "assistant",
  };

  if (thinkingText) {
    assistantMessage.thinking = thinkingText;
  }

  if (toolCalls.length > 0) {
    assistantMessage.toolCalls = toolCalls;
  }

  if (providerContent) {
    assistantMessage.providerContent = providerContent;
  }

  return {
    assistantMessage,
    content: contentText,
    toolCalls,
  };
}

export interface ContinueAnthropicUntilDoneOptions {
  client: Anthropic;
  handlers?: StreamChatHandlers;
  messages: ChatMessage[];
  model: string;
  provider?: ProviderName;
  signal?: AbortSignal;
  stream: boolean;
  system: string;
  thinking?: GenerateChatInput["providerOptions"];
  tools?: LlmToolDefinition[];
  webSearch: boolean;
}

export async function continueAnthropicUntilDone(
  options: ContinueAnthropicUntilDoneOptions
): Promise<ChatCompletionResult> {
  const combinedContent: ContentBlock[] = [];
  let totalCachedInputTokens = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  const tools = buildAnthropicTools(options.tools, options.webSearch);

  const thinkingRequest = buildAnthropicThinkingRequest(
    options.thinking,
    options.model,
    options.provider
  );

  const replay: AnthropicReplay = {
    model: options.model,
    system: options.system,
    thinking: thinkingRequest,
  };

  if (tools) {
    replay.tools = tools;
  }

  const initialMessages = await toAnthropicMessages(
    options.messages,
    options.provider,
    replay
  );

  let apiMessages = initialMessages;

  const thinkingReplay =
    options.model === "claude-sonnet-5-5"
      ? { messages: initialMessages, replay }
      : undefined;

  const requestOptions: NonNullable<
    Parameters<Anthropic["messages"]["create"]>[1]
  > = {
    signal: options.signal,
  };

  if (
    options.model === "claude-opus-5-5" ||
    (options.model === "claude-sonnet-5-5" &&
      options.thinking?.thinking?.enabled)
  ) {
    requestOptions.headers = {
      "anthropic-beta": "thinking-binding-controls-2026-08-01",
    };
  }

  const requestBase: Omit<MessageCreateParams, "stream"> = {
    max_tokens: maxTokensForEffort(
      thinkingRequest.output_config?.effort,
      options
    ),
    messages: apiMessages,
    model: options.model,
    system: options.system,
  };

  if (tools) {
    requestBase.tools = tools;
  }

  if (thinkingRequest.thinking) {
    requestBase.thinking = thinkingRequest.thinking;
  }

  if (thinkingRequest.output_config) {
    requestBase.output_config = thinkingRequest.output_config;
  }

  for (let attempt = 0; attempt < MAX_PAUSE_CONTINUATIONS; attempt += 1) {
    if (options.stream) {
      const stream = await options.client.messages.create(
        {
          ...requestBase,
          messages: apiMessages,
          stream: true,
        },
        requestOptions
      );

      const streamed = await readAnthropicStream(stream, options.handlers);
      totalInputTokens += streamed.usage?.inputTokens ?? 0;
      totalOutputTokens += streamed.usage?.outputTokens ?? 0;
      totalCachedInputTokens += streamed.usage?.cachedInputTokens ?? 0;
      combinedContent.push(...streamed.contentBlocks);

      if (streamed.stopReason !== "pause_turn") {
        return finalizeAnthropicResult({
          content: streamed.content,
          parsed: parseAnthropicContent(combinedContent),
          thinkingReplay,
          toolCalls: streamed.toolCalls,
          usage: buildTokenUsage({
            cachedInputTokens: totalCachedInputTokens,
            inputTokens: totalInputTokens,
            outputTokens: totalOutputTokens,
          }),
        });
      }

      apiMessages = appendAnthropicAssistantMessage(
        initialMessages,
        combinedContent
      );
      continue;
    }

    const payload = await options.client.messages.create(
      {
        ...requestBase,
        messages: apiMessages,
      },
      requestOptions
    );

    totalInputTokens +=
      (payload.usage?.input_tokens ?? 0) +
      (payload.usage?.cache_read_input_tokens ?? 0) +
      (payload.usage?.cache_creation_input_tokens ?? 0);
    totalOutputTokens += payload.usage?.output_tokens ?? 0;
    totalCachedInputTokens += payload.usage?.cache_read_input_tokens ?? 0;

    const content = payload.content;
    emitHostedToolEvents(content, options.handlers);
    combinedContent.push(...content);

    if (payload.stop_reason !== "pause_turn") {
      return finalizeAnthropicResult({
        parsed: parseAnthropicContent(combinedContent),
        thinkingReplay,
        usage: buildTokenUsage({
          cachedInputTokens: totalCachedInputTokens,
          inputTokens: totalInputTokens,
          outputTokens: totalOutputTokens,
        }),
      });
    }

    apiMessages = appendAnthropicAssistantMessage(
      initialMessages,
      combinedContent
    );
  }

  return finalizeAnthropicResult({
    parsed: parseAnthropicContent(combinedContent),
    thinkingReplay,
    usage: buildTokenUsage({
      cachedInputTokens: totalCachedInputTokens,
      inputTokens: totalInputTokens,
      outputTokens: totalOutputTokens,
    }),
  });
}

interface StreamedAnthropicResult extends ChatCompletionResult {
  contentBlocks: ContentBlock[];
  stopReason?: string;
}

async function readAnthropicStream(
  stream: AsyncIterable<RawMessageStreamEvent>,
  handlers?: StreamChatHandlers
): Promise<StreamedAnthropicResult> {
  let content = "";
  let stopReason: string | undefined;
  let inputTokens: number | undefined;
  let outputTokens: number | undefined;
  let cachedInputTokens: number | undefined;

  const pending = new Map<
    number,
    { id: string; name: string; inputJson: string }
  >();

  const providerContent: ContentBlock[] = [];
  const contentBlocks = new Map<number, ContentBlock>();

  for await (const event of stream) {
    if (event.type === "message_start") {
      // Anthropic reports cache buckets separately from input_tokens, so the
      // total input is the sum. cachedInputTokens stays the read-hit subset.
      const usage = event.message.usage;
      cachedInputTokens = usage.cache_read_input_tokens ?? undefined;
      inputTokens =
        usage.input_tokens +
        (usage.cache_read_input_tokens ?? 0) +
        (usage.cache_creation_input_tokens ?? 0);
      outputTokens = usage.output_tokens;
    }

    if (event.type === "message_delta") {
      stopReason = event.delta.stop_reason ?? stopReason;

      if (event.usage.input_tokens != null) {
        cachedInputTokens =
          event.usage.cache_read_input_tokens ?? cachedInputTokens;
        inputTokens =
          event.usage.input_tokens +
          (event.usage.cache_read_input_tokens ?? 0) +
          (event.usage.cache_creation_input_tokens ?? 0);
      }

      if (event.usage.output_tokens != null) {
        outputTokens = event.usage.output_tokens;
      }
    }

    if (event.type === "content_block_start") {
      const index = event.index;
      const block = event.content_block;

      contentBlocks.set(index, block);
      providerContent[index] = block;

      if (block.type === "tool_use") {
        pending.set(index, {
          id: block.id,
          inputJson: "",
          name: block.name,
        });
      }

      if (block.type === "server_tool_use") {
        handlers?.onToolStart?.({
          input: readRecord(block.input),
          tool: block.name,
          toolCallId: block.id,
        });
      }
    }

    if (event.type === "content_block_delta") {
      const index = event.index;
      const delta = event.delta;

      if (delta.type === "thinking_delta") {
        handlers?.onThinking?.(delta.thinking);

        const prev = contentBlocks.get(index);

        const block: ContentBlock =
          prev?.type === "thinking"
            ? { ...prev, thinking: `${prev.thinking}${delta.thinking}` }
            : { signature: "", thinking: delta.thinking, type: "thinking" };

        contentBlocks.set(index, block);
        providerContent[index] = block;
      }

      if (delta.type === "signature_delta") {
        const prev = contentBlocks.get(index);

        if (prev?.type === "thinking") {
          const block: ContentBlock = { ...prev, signature: delta.signature };
          contentBlocks.set(index, block);
          providerContent[index] = block;
        }
      }

      if (delta.type === "text_delta") {
        content += delta.text;
        handlers?.onChunk(delta.text);

        const prev = contentBlocks.get(index);

        const block: ContentBlock =
          prev?.type === "text"
            ? { ...prev, text: `${prev.text}${delta.text}` }
            : { citations: null, text: delta.text, type: "text" };

        contentBlocks.set(index, block);
        providerContent[index] = block;
      }

      if (delta.type === "input_json_delta") {
        const current = pending.get(index) ?? {
          id: "",
          inputJson: "",
          name: "",
        };

        const partial = delta.partial_json;
        current.inputJson += partial;
        pending.set(index, current);
        notifyToolInputDelta(
          handlers,
          {
            arguments: current.inputJson,
            id: current.id,
            name: current.name,
          },
          partial
        );
      }
    }

    if (event.type === "content_block_stop") {
      const index = event.index;
      const block = providerContent[index];

      const streamedInput = pending.get(index)?.inputJson;

      if (
        streamedInput &&
        (block?.type === "tool_use" || block?.type === "server_tool_use")
      ) {
        providerContent[index] = {
          ...block,
          input: parseJsonRecord(streamedInput),
        };
      }

      if (block?.type === "web_search_tool_result") {
        handlers?.onToolEnd?.({
          result: block.content ?? block,
          tool: WEB_SEARCH_TOOL_NAME,
          toolCallId: block.tool_use_id,
        });
      }
    }
  }

  const toolCalls = finalizeAnthropicToolCalls(pending);
  const normalizedContent = providerContent.filter(Boolean);
  const parsed = parseAnthropicContent(normalizedContent);

  return {
    ...finalizeAnthropicResult({
      content,
      parsed,
      toolCalls,
      usage: buildTokenUsage({ cachedInputTokens, inputTokens, outputTokens }),
    }),
    contentBlocks: normalizedContent,
    stopReason,
  };
}

// Adaptive thinking at xhigh/max would spend a 4096 cap on reasoning. A stream
// can use the model's own output limit; a plain request stays under the SDK's
// non-streaming limit (~21333 tokens).
function maxTokensForEffort(
  effort: string | null | undefined,
  options: Pick<
    ContinueAnthropicUntilDoneOptions,
    "model" | "provider" | "stream"
  >
): number {
  if (effort !== "xhigh" && effort !== "max") {
    return 4096;
  }

  if (!options.stream) {
    return 16_000;
  }

  const limits = resolveModelLimits(
    options.provider ?? "anthropic",
    options.model
  );

  return Math.max(16_000, limits.maxOutputTokens);
}

export function buildAnthropicThinkingRequest(
  providerOptions: GenerateChatInput["providerOptions"],
  model: string,
  provider: ProviderName = "anthropic"
): Pick<MessageCreateParams, "thinking" | "output_config"> {
  if (model === "claude-sonnet-5-5") {
    if (!providerOptions?.thinking?.enabled) {
      // Keep the API's fixed high effort in this mode, regardless of the UI
      // effort setting. between_tools forbids per-turn effort changes and
      // accepts no display/binding/budget fields.
      return {
        // @ts-expect-error Anthropic documents between_tools, but this SDK version omits it.
        thinking: { type: "between_tools" },
      };
    }

    return {
      output_config: {
        effort: normalizeThinkingEffort(
          providerOptions.thinking.effort,
          model,
          provider
        ),
      },
      // SAFETY: The SDK type omits documented adaptive binding fields for these models.
      thinking: {
        block_binding: { prefix_mismatch_behavior: "drop_block" },
        display: "summarized",
        type: "adaptive",
      } as MessageCreateParams["thinking"],
    };
  }

  if (model === "claude-opus-5-5") {
    // SAFETY: The SDK type omits documented adaptive binding fields for this model.
    const thinking = {
      block_binding: { prefix_mismatch_behavior: "drop_block" },
      type: "adaptive",
    } as MessageCreateParams["thinking"];

    return providerOptions?.thinking?.enabled
      ? {
          output_config: {
            effort: normalizeThinkingEffort(
              providerOptions.thinking.effort,
              model,
              provider
            ),
          },
          thinking,
        }
      : { thinking };
  }

  const thinkingByDefault =
    model === "claude-sonnet-5" || model === "claude-opus-5";

  if (!providerOptions?.thinking?.enabled) {
    return thinkingByDefault ? { thinking: { type: "disabled" } } : {};
  }

  if (model === "claude-haiku-4-5" || model === "claude-haiku-4-5-20251001") {
    // Haiku has no effort/adaptive support. Keep the minimum thinking budget
    // below the 4096-token response limit, leaving room for the answer.
    return { thinking: { budget_tokens: 1024, type: "enabled" } };
  }

  const effort = normalizeThinkingEffort(
    providerOptions.thinking.effort,
    model,
    provider
  );

  return {
    output_config: { effort },
    thinking: thinkingByDefault
      ? { display: "summarized", type: "adaptive" }
      : { type: "adaptive" },
  };
}

function emitHostedToolEvents(
  content: ContentBlock[] | undefined,
  handlers?: StreamChatHandlers
): void {
  if (!(content?.length && handlers)) {
    return;
  }

  for (const block of content) {
    if (block.type === "server_tool_use") {
      handlers.onToolStart?.({
        input: readRecord(block.input),
        tool: block.name,
        toolCallId: block.id,
      });
    }

    if (block.type === "web_search_tool_result") {
      handlers.onToolEnd?.({
        result: block.content ?? block,
        tool: WEB_SEARCH_TOOL_NAME,
        toolCallId: block.tool_use_id,
      });
    }
  }
}

function toAnthropicCustomTool(tool: LlmToolDefinition): ToolUnion {
  return {
    description: tool.description,
    // SAFETY: Core tool definitions use JSON Schema; the SDK input_schema type is narrower.
    input_schema: tool.parameters as never,
    name: tool.name,
  };
}

function appendAnthropicAssistantMessage(
  messages: MessageParam[],
  content: ContentBlock[]
): MessageParam[] {
  // SAFETY: Anthropic requires prior response blocks unchanged on pause_turn continuations.
  return [
    ...messages,
    { content: content as ContentBlockParam[], role: "assistant" },
  ];
}

function finalizeAnthropicToolCalls(
  pending: Map<number, { id: string; name: string; inputJson: string }>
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
          arguments: parseJsonRecord(call.inputJson),
          id: call.id,
          name: call.name,
        },
      ];
    });
}

function finalizeAnthropicResult(options: {
  parsed: ChatCompletionResult;
  content?: string;
  toolCalls?: ToolCall[];
  usage?: ChatCompletionResult["usage"];
  thinkingReplay?: {
    messages: MessageParam[];
    replay: NonNullable<Parameters<typeof toAnthropicMessages>[2]>;
  };
}): ChatCompletionResult {
  const content = options.content?.trim() || options.parsed.content;
  const toolCalls = options.toolCalls ?? options.parsed.toolCalls;
  const blocks = options.parsed.assistantMessage.providerContent;
  const replay = options.thinkingReplay;

  const providerContent = replay
    ? blocks?.map((block, index) =>
        readRecord(block).type === "thinking" ||
        readRecord(block).type === "redacted_thinking"
          ? {
              ...readRecord(block),
              // Local persistence metadata, removed before every API request.
              // Hash the wire prefix (including this block), not UI/DB fields.
              _nakamaPrefixHash: anthropicPrefixHash(
                replay.messages,
                blocks.slice(0, index + 1),
                replay.replay
              ),
            }
          : block
      )
    : blocks;

  if (!content && toolCalls.length === 0 && !providerContent?.length) {
    throw new Error("Anthropic returned an empty response.");
  }

  const result: ChatCompletionResult = {
    ...options.parsed,
    assistantMessage: {
      ...options.parsed.assistantMessage,
      content,
    },
    content,
    toolCalls,
  };

  if (options.usage) {
    result.usage = options.usage;
  }

  if (toolCalls.length > 0) {
    result.assistantMessage.toolCalls = toolCalls;
  }

  if (providerContent?.length) {
    result.assistantMessage.providerContent = providerContent;
  }

  return result;
}

function anthropicPrefixHash(
  messages: MessageParam[],
  content: unknown[],
  replay: NonNullable<Parameters<typeof toAnthropicMessages>[2]>
): string {
  return createHash("sha256")
    .update(
      JSON.stringify({ ...replay, content, messages }, (_key, value) => {
        // JSON object key order is not part of Anthropic's prefix binding.
        // Keep array order and primitive values unchanged.
        if (!(value instanceof Object) || Array.isArray(value)) {
          return value;
        }

        const record = readRecord(value);

        return Object.fromEntries(
          Object.keys(record)
            .sort()
            .map((key) => [key, record[key]])
        );
      })
    )
    .digest("hex");
}
