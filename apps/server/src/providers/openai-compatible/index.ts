import type {
  ChatCompletionResult,
  ChatMessage,
  GenerateChatInput,
  GenerateTextInput,
  GenerateTextResult,
  LlmToolDefinition,
  ProviderChatOptions,
  ProviderClient,
  StreamChatHandlers,
  ThinkingEffort,
  WireApi,
} from "@nakama/core";
import {
  fetchWithoutIdleTimeout,
  normalizeBaseUrl,
  ProviderStreamInterruptedError,
  resolveChatFirstTokenTimeoutMs,
} from "@nakama/core";
import OpenAI from "openai";
import {
  parseOpenAIToolCalls,
  toOpenAIMessages,
  toOpenAITools,
} from "../openai";
import { generateOpenAIResponsesChat } from "../openai/responses";
import { openAIModelRejectsChatToolsWithReasoning } from "../openai/thinking";
import {
  buildChatCompletionResult,
  buildProviderHttpError,
  buildProviderResponseError,
  dropEmptyToolEnumMembers,
  extractOpenAITokenUsage,
  finalizePendingToolCalls,
  mergePendingToolCall,
  normalizeThinkingEffort,
  notifyToolInputDelta,
  type PendingToolCall,
  type ProviderJsonRecord,
  readProviderString,
  readRecord,
} from "../shared";
import { readSseEvents } from "../sse";
import {
  BrokenToolCallError,
  canBreakToolCalls,
  isBrokenToolCall,
  mustHoldText,
  retryBrokenToolCalls,
} from "./broken-tool-call";
import { retrySilentRequest, silenceLimits } from "./silent-request";

/** The upstream reason inside a stream `error` payload, when it names one. */
function readStreamErrorMessage(error: ProviderJsonRecord | string): string {
  const reason =
    readProviderString(error) ?? readProviderString(readRecord(error).message);

  return reason?.trim() ?? "";
}

export interface OpenAICompatibleProviderOptions {
  apiKey: string;
  baseUrl: string;
  displayName: string;
  model: string;
  providerName?: ProviderClient["name"];
  /** Gives the `max_tokens` sent on each chat request. Unset, or a result of
   * undefined, leaves the provider default. */
  resolveMaxOutputTokens?: () => Promise<number | undefined>;
  /** Netra only: the silence allowed on each try, in milliseconds. */
  silenceLimitsMs?: number[];
  supportsThinking: boolean;
  /** `responses` targets `/responses`; anything else stays on `/chat/completions`. */
  wireApi?: WireApi;
}

export function createOpenAICompatibleProvider(
  options: OpenAICompatibleProviderOptions
): ProviderClient {
  const label = options.displayName.trim() || "Custom provider";
  const model = options.model;
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const apiKey = options.apiKey || "not-needed";

  const client = new OpenAI({
    apiKey,
    baseURL: baseUrl,
    fetch: fetchWithoutIdleTimeout,
    maxRetries: 0,
    timeout: 600_000,
  });

  const useResponsesApi = options.wireApi === "responses";

  return {
    generateChat(chatInput: GenerateChatInput) {
      const input = {
        ...chatInput,
        tools: dropEmptyToolEnumMembers(chatInput.tools, label),
      };

      if (useResponsesApi) {
        return generateOpenAIResponsesChat({
          apiKey,
          baseUrl,
          input,
          label,
          model,
          provider: options.providerName ?? "openai_compatible",
          stream: false,
          supportsThinking: options.supportsThinking,
        });
      }

      return retryBrokenToolCalls(() =>
        requestChatCompletion(client, label, {
          messages: input.messages,
          model,
          netra: options.providerName === "netra",
          provider: options.providerName ?? "openai_compatible",
          resolveMaxOutputTokens: options.resolveMaxOutputTokens,
          signal: input.signal,
          system: input.system,
          thinking: options.supportsThinking
            ? input.providerOptions?.thinking
            : undefined,
          tools: input.tools,
        })
      );
    },
    async generateText(input: GenerateTextInput) {
      const useJson = (input.format ?? "json") === "json";

      const system = useJson
        ? input.system
        : `${input.system}\n\nReturn only the requested text. No JSON, keys, labels, markdown fences, or surrounding quotes.`;

      if (useResponsesApi) {
        const result = await generateOpenAIResponsesChat({
          apiKey,
          baseUrl,
          input: {
            messages: [{ content: input.prompt, role: "user" }],
            system,
          },
          jsonOutput: useJson,
          label,
          model,
          stream: false,
        });

        const content = result.content.trim();

        if (!content) {
          throw buildProviderResponseError(
            `${label} returned an empty response.`
          );
        }

        const textResult: GenerateTextResult = { content };

        if (result.usage) {
          textResult.usage = result.usage;
        }

        return textResult;
      }

      return requestCompletion(client, label, {
        messages: [
          { content: system, role: "system" },
          { content: input.prompt, role: "user" },
        ],
        model,
        responseFormat:
          useJson && options.providerName !== "netra"
            ? { type: "json_object" }
            : undefined,
      });
    },
    name: options.providerName ?? "openai_compatible",
    streamChat(chatInput: GenerateChatInput, handlers: StreamChatHandlers) {
      const input = {
        ...chatInput,
        tools: dropEmptyToolEnumMembers(chatInput.tools, label),
      };

      if (useResponsesApi) {
        return generateOpenAIResponsesChat({
          apiKey,
          baseUrl,
          handlers,
          input,
          label,
          model,
          provider: options.providerName ?? "openai_compatible",
          stream: true,
          supportsThinking: options.supportsThinking,
        });
      }

      const isNetra = options.providerName === "netra";

      return retryBrokenToolCalls(() =>
        retrySilentRequest(
          (signal, onData) =>
            streamChatCompletion({
              apiKey,
              baseUrl,
              handlers,
              label,
              messages: input.messages,
              model,
              netra: isNetra,
              onData,
              provider: options.providerName ?? "openai_compatible",
              resolveMaxOutputTokens: options.resolveMaxOutputTokens,
              signal,
              system: input.system,
              thinking: options.supportsThinking
                ? input.providerOptions?.thinking
                : undefined,
              tools: input.tools,
            }),
          {
            label,
            // Other endpoints can be a local model, which reads a long prompt
            // for minutes before it sends anything.
            limitsMs: isNetra
              ? (options.silenceLimitsMs ??
                silenceLimits(resolveChatFirstTokenTimeoutMs()))
              : [],
            onRetry: handlers.onRetry,
            signal: input.signal,
          }
        )
      );
    },
  };
}

function formatSdkError<ProviderError>(
  label: string,
  error: ProviderError
): Error {
  if (error instanceof OpenAI.APIError) {
    const providerError = readProviderString(error.error);
    const body = providerError ?? JSON.stringify(error.error ?? error.message);

    return buildProviderHttpError(label, error.status ?? 0, body);
  }

  if (error instanceof Error) {
    return new Error(`${label} request failed: ${error.message}`);
  }

  return new Error(`${label} request failed.`);
}

async function buildMessages(
  system: string,
  messages: ChatMessage[],
  netra = false
): Promise<OpenAI.Chat.ChatCompletionMessageParam[]> {
  // SAFETY: The upstream payload is validated or constructed by the provider adapter before this conversion.
  return (await toOpenAIMessages(
    system,
    messages,
    netra ? "netra" : "openai_compatible"
  )) as OpenAI.Chat.ChatCompletionMessageParam[];
}

function readReasoningText<ProviderPayload>(
  value: ProviderPayload,
  options?: { preserveWhitespace?: boolean }
): string | undefined {
  const record = readRecord(value);
  const details = readReasoningDetails(value);

  const detailText = details
    .map((item) => {
      const detail = readRecord(item);

      return (
        readProviderString(detail.text) ??
        readProviderString(detail.summary) ??
        ""
      );
    })
    .join("");

  const direct =
    detailText ||
    readProviderString(record.reasoning) ||
    readProviderString(record.reasoning_content);

  if (direct === undefined) {
    return;
  }

  if (options?.preserveWhitespace) {
    return direct.length > 0 ? direct : undefined;
  }

  const trimmed = direct.trim();

  return trimmed ? trimmed : undefined;
}

function readReasoningDetails<ProviderPayload>(
  value: ProviderPayload
): unknown[] {
  const details = readRecord(value).reasoning_details;

  return Array.isArray(details) ? details : [];
}

function buildThinkingBody(
  thinking: ProviderChatOptions["thinking"] | undefined,
  options: {
    model: string;
    hasTools: boolean;
    netra?: boolean;
    provider: string;
  }
): Pick<
  OpenAI.Chat.ChatCompletionCreateParamsNonStreaming,
  "reasoning_effort"
> & {
  reasoning?: { effort?: ThinkingEffort; enabled?: boolean };
} {
  if (options.netra) {
    if (!thinking?.enabled) {
      return { reasoning: { enabled: false } };
    }

    // Netra's V4.1 Flash has low/high/max tiers, so medium and xhigh go to high.
    const effort = normalizeThinkingEffort(
      thinking.effort,
      options.model,
      options.provider
    );

    return {
      reasoning: {
        effort: effort === "low" || effort === "max" ? effort : "high",
      },
    };
  }

  if (
    options.hasTools &&
    options.model.trim().toLowerCase().startsWith("gpt-6-astra")
  ) {
    throw new Error("GPT-6 Astra requires the Responses API for tools.");
  }

  // OpenAI gpt-5.4+ chat/completions rejects tools + non-none reasoning_effort
  // (including when the API would default effort). Force none whenever tools are present.
  if (
    options.hasTools &&
    openAIModelRejectsChatToolsWithReasoning(options.model)
  ) {
    return { reasoning_effort: "none" };
  }

  if (!thinking?.enabled) {
    return {};
  }

  const effort = normalizeThinkingEffort(
    thinking.effort,
    options.model,
    options.provider
  );

  return {
    reasoning: { effort },
    // Rapid MLX and other local OpenAI-compatible servers use top-level reasoning_effort.
    reasoning_effort: effort,
  };
}

async function requestChatCompletion(
  client: OpenAI,
  label: string,
  options: {
    resolveMaxOutputTokens?: OpenAICompatibleProviderOptions["resolveMaxOutputTokens"];
    model: string;
    system: string;
    messages: ChatMessage[];
    signal?: AbortSignal;
    tools?: LlmToolDefinition[];
    thinking?: ProviderChatOptions["thinking"];
    netra?: boolean;
    provider: string;
  }
): Promise<ChatCompletionResult> {
  try {
    const request: OpenAI.Chat.ChatCompletionCreateParamsNonStreaming = {
      messages: await buildMessages(
        options.system,
        options.messages,
        options.netra
      ),
      model: options.model,
      ...buildThinkingBody(options.thinking, {
        hasTools: Boolean(options.tools?.length),
        model: options.model,
        netra: options.netra,
        provider: options.provider,
      }),
    };

    if (options.tools?.length) {
      request.tool_choice = "auto";
      request.tools = toOpenAITools(options.tools);
    }

    const maxTokens = await options.resolveMaxOutputTokens?.();

    if (maxTokens) {
      request.max_tokens = maxTokens;
    }

    const completion = await client.chat.completions.create(request, {
      signal: options.signal,
    });

    const message = completion.choices[0]?.message;
    const truncated = completion.choices[0]?.finish_reason === "length";

    const toolCalls = parseOpenAIToolCalls(
      // SAFETY: The upstream payload is validated or constructed by the provider adapter before this conversion.
      message?.tool_calls as
        | Array<{
            id?: string;
            function?: { name?: string; arguments?: string };
          }>
        | undefined
    );

    const content = message?.content ?? "";

    if (
      canBreakToolCalls(options.model, options.tools) &&
      toolCalls.length === 0 &&
      isBrokenToolCall(content)
    ) {
      throw new BrokenToolCallError(label);
    }

    const thinking = readReasoningText(message);
    const reasoningDetails = options.netra ? readReasoningDetails(message) : [];

    if (
      !(truncated || content.trim()) &&
      toolCalls.length === 0 &&
      !thinking?.trim()
    ) {
      throw buildProviderResponseError(`${label} returned an empty response.`);
    }

    return buildChatCompletionResult({
      content,
      providerContent: reasoningDetails,
      thinking,
      toolCalls,
      truncated,
      usage: extractOpenAITokenUsage(completion.usage),
    });
  } catch (error) {
    if (error instanceof BrokenToolCallError) {
      throw error;
    }

    throw formatSdkError(label, error);
  }
}

async function streamChatCompletion(options: {
  label: string;
  resolveMaxOutputTokens?: OpenAICompatibleProviderOptions["resolveMaxOutputTokens"];
  baseUrl: string;
  apiKey: string;
  model: string;
  system: string;
  messages: ChatMessage[];
  tools?: LlmToolDefinition[];
  thinking?: ProviderChatOptions["thinking"];
  netra?: boolean;
  provider: string;
  handlers: StreamChatHandlers;
  /** Called on each stream event, also one that shows nothing. */
  onData: () => void;
  signal?: AbortSignal;
}): Promise<ChatCompletionResult> {
  const requestBody: OpenAI.Chat.ChatCompletionCreateParamsStreaming = {
    messages: await buildMessages(
      options.system,
      options.messages,
      options.netra
    ),
    model: options.model,
    stream: true,
    stream_options: { include_usage: true },
    ...buildThinkingBody(options.thinking, {
      hasTools: Boolean(options.tools?.length),
      model: options.model,
      netra: options.netra,
      provider: options.provider,
    }),
  };

  if (options.tools?.length) {
    requestBody.tool_choice = "auto";
    requestBody.tools = toOpenAITools(options.tools);
  }

  const maxTokens = await options.resolveMaxOutputTokens?.();

  if (maxTokens) {
    requestBody.max_tokens = maxTokens;
  }

  const response = await fetchWithoutIdleTimeout(
    `${options.baseUrl}/chat/completions`,
    {
      body: JSON.stringify(requestBody),
      headers: {
        Authorization: `Bearer ${options.apiKey}`,
        "Content-Type": "application/json",
      },
      method: "POST",
      signal: options.signal,
    }
  );

  const bodyText = response.ok ? null : await response.text();

  if (!response.ok) {
    throw buildProviderHttpError(
      options.label,
      response.status,
      bodyText ?? ""
    );
  }

  const contentType = response.headers.get("content-type") ?? "";

  if (contentType.includes("application/json")) {
    throw buildProviderHttpError(
      options.label,
      response.status,
      await response.text()
    );
  }

  if (!response.body) {
    throw buildProviderResponseError(
      `${options.label} returned an empty stream.`
    );
  }

  let content = "";
  let thinking = "";
  let usage: ChatCompletionResult["usage"];
  let truncated = false;
  const reasoningDetails: unknown[] = [];
  const pending = new Map<number, PendingToolCall>();
  const mayBreak = canBreakToolCalls(options.model, options.tools);
  /** Text of `content` already given to onChunk; the rest is held. */
  let shownChars = 0;

  const showText = () => {
    if (content.length > shownChars) {
      options.handlers.onChunk(content.slice(shownChars));
      shownChars = content.length;
    }
  };

  const ended = await readSseEvents(response.body, ({ data, event }) => {
    options.onData();

    // SAFETY: The upstream payload is validated or constructed by the provider adapter before this conversion.
    const payload = JSON.parse(data) as {
      error?: ProviderJsonRecord | string;
      usage?: ProviderJsonRecord;
      choices?: Array<{
        finish_reason?: string | null;
        delta?: {
          content?: string | null;
          tool_calls?: Array<{
            index?: number;
            id?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
      }>;
    };

    if (options.netra && (event === "error" || payload.error)) {
      const detail = payload.error ? readStreamErrorMessage(payload.error) : "";

      throw new ProviderStreamInterruptedError(
        `${options.label} stream failed after it started${detail ? `: ${detail}` : "."}`
      );
    }

    usage = extractOpenAITokenUsage(payload.usage) ?? usage;

    if (payload.choices?.[0]?.finish_reason === "length") {
      truncated = true;
    }

    const delta = payload.choices?.[0]?.delta;

    if (options.netra) {
      reasoningDetails.push(...readReasoningDetails(delta));
    }

    if (delta?.content) {
      content += delta.content;

      if (!mayBreak || pending.size > 0 || !mustHoldText(content)) {
        showText();
      }
    }

    const reasoningDelta = readReasoningText(delta, {
      preserveWhitespace: true,
    });

    if (reasoningDelta) {
      thinking += reasoningDelta;
      options.handlers.onThinking?.(reasoningDelta);
    }

    if (delta?.tool_calls?.length) {
      showText();

      for (const toolDelta of delta.tool_calls) {
        const argDelta = toolDelta.function?.arguments ?? "";
        mergePendingToolCall(pending, toolDelta);

        if (argDelta) {
          const current = pending.get(toolDelta.index ?? 0);

          if (current) {
            notifyToolInputDelta(options.handlers, current, argDelta);
          }
        }
      }
    }
  });

  if (options.netra && !ended) {
    throw new ProviderStreamInterruptedError(
      `${options.label} stream ended before [DONE].`
    );
  }

  if (mayBreak && pending.size === 0 && isBrokenToolCall(content)) {
    throw shownChars > 0
      ? new ProviderStreamInterruptedError(
          `${options.label} sent a broken tool call.`
        )
      : new BrokenToolCallError(options.label);
  }

  showText();

  const toolCalls = finalizePendingToolCalls(pending);

  if (
    !(truncated || content.trim()) &&
    toolCalls.length === 0 &&
    !thinking.trim()
  ) {
    throw buildProviderResponseError(
      `${options.label} returned an empty response.`
    );
  }

  return buildChatCompletionResult({
    content,
    providerContent: reasoningDetails,
    thinking,
    toolCalls,
    truncated,
    usage,
  });
}

async function requestCompletion(
  client: OpenAI,
  label: string,
  options: {
    model: string;
    messages: Array<{ role: "system" | "user"; content: string }>;
    responseFormat?: { type: "json_object" };
  }
): Promise<GenerateTextResult> {
  try {
    const request: OpenAI.Chat.ChatCompletionCreateParamsNonStreaming = {
      messages: options.messages,
      model: options.model,
    };

    if (options.responseFormat) {
      request.response_format = options.responseFormat;
    }

    const completion = await client.chat.completions.create(request);

    const content = completion.choices[0]?.message?.content?.trim();

    if (!content) {
      throw buildProviderResponseError(`${label} returned an empty response.`);
    }

    const usage = extractOpenAITokenUsage(completion.usage);

    const result: GenerateTextResult = { content };

    if (usage) {
      result.usage = usage;
    }

    return result;
  } catch (error) {
    throw formatSdkError(label, error);
  }
}
