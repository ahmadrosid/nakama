import { createHash, randomUUID } from "node:crypto";
import {
  type CustomModelEntry,
  type GenerateChatInput,
  type GenerateTextInput,
  NakamaApiError,
  normalizeBaseUrl,
  type ProviderClient,
  readBoundedBody,
  type StreamChatHandlers,
} from "@nakama/core";
import { defaultDiscoveryBaseUrl } from "@nakama/core/discovery-providers";
import { fetchNotLinkLocal } from "../../services/mcp-fetch";
import { createAnthropicProvider } from "../anthropic";
import { createOpenAIProvider } from "../openai";
import { generateOpenAIResponsesChat } from "../openai/responses";
import {
  parseJsonRecord,
  readProviderNumber,
  readProviderString,
  readRecord,
} from "../shared";

const MODEL_LIST_TIMEOUT_MS = 10_000;

const MODEL_LIST_BODY_MAX_BYTES = 1_000_000;

const OPENCODE_GO_CHAT_BASE_URL = "https://opencode.ai/inference/go/openai/v1";

const OPENCODE_GO_MESSAGES_BASE_URL =
  "https://opencode.ai/inference/go/anthropic";

type OpenCodeGoApi = "chat-completions" | "messages" | "responses";

/** The provider routes by this value, so it must stay a safe header size. */
const MAX_SESSION_ID_LENGTH = 64;

const SESSION_HASH_LENGTH = 12;

const UNSAFE_SESSION_CHARS = /[^a-zA-Z0-9_-]/g;

const MESSAGES_MODELS = new Set([
  "opencode-go/claude-haiku-5-5",
  "opencode-go/minimax-m3",
  "opencode-go/minimax-m2.7",
  "opencode-go/minimax-m2.5",
  "opencode-go/qwen3.7-max",
  "opencode-go/qwen3.7-plus",
  "opencode-go/qwen3.6-plus",
  "opencode-go/qwen3.5-plus",
  "opencode-go/qwen3.8-max",
  "opencode-go/qwen3.8-flash",
  "opencode-go/qwen4-max",
]);

const RESPONSES_MODELS = new Set([
  "opencode-go/grok-4.7",
  "opencode-go/gpt-5.6-luna",
  "opencode-go/gpt-6-luna",
  "opencode-go/muse-ember-1.1",
  "opencode-go/subq-savant-1.4",
  "opencode-go/subq-savant-1.5",
]);

// Bounded in-memory map populated by live /models discovery (bare model id -> API).
const MODEL_API_CACHE_MAX = 500;

const discoveredModelApis = new Map<string, OpenCodeGoApi>();

function resolveOpenCodeGoApi(
  record: ReturnType<typeof readRecord>
): OpenCodeGoApi | null {
  const api = readRecord(record.api);
  const hasApiMap = Object.keys(api).length > 0;

  const recommendedApi = readProviderString(record.recommended_api)
    ?.trim()
    .toLowerCase();

  if (
    recommendedApi === "chat-completions" ||
    recommendedApi === "messages" ||
    recommendedApi === "responses"
  ) {
    return recommendedApi;
  }

  if (hasApiMap) {
    if ("messages" in api) {
      return "messages";
    }

    if ("responses" in api) {
      return "responses";
    }

    if ("chat-completions" in api) {
      return "chat-completions";
    }

    return null;
  }

  if (recommendedApi) {
    return null;
  }

  return "chat-completions";
}

function rememberModelApi(bareId: string, api: OpenCodeGoApi): void {
  if (
    !discoveredModelApis.has(bareId) &&
    discoveredModelApis.size >= MODEL_API_CACHE_MAX
  ) {
    const oldest = discoveredModelApis.keys().next().value;

    if (oldest !== undefined) {
      discoveredModelApis.delete(oldest);
    }
  }

  discoveredModelApis.set(bareId, api);
}

function resolveUpstreamApi(
  model: string,
  upstreamModel: string,
  savedEntry?: CustomModelEntry
): OpenCodeGoApi {
  if (savedEntry?.recommendedApi) {
    return savedEntry.recommendedApi;
  }

  const cached = discoveredModelApis.get(upstreamModel);

  if (cached) {
    return cached;
  }

  const prefixed = `opencode-go/${upstreamModel}`;

  if (MESSAGES_MODELS.has(model) || MESSAGES_MODELS.has(prefixed)) {
    return "messages";
  }

  if (RESPONSES_MODELS.has(model) || RESPONSES_MODELS.has(prefixed)) {
    return "responses";
  }

  return "chat-completions";
}

function endpointHost(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

function positiveInteger<Value>(value: Value): number | undefined {
  const number = readProviderNumber(value);

  return number !== undefined && number > 0 ? Math.floor(number) : undefined;
}

function nonNegativeNumber<Value>(value: Value): number | undefined {
  const number = readProviderNumber(value);

  return number !== undefined && number >= 0 ? number : undefined;
}

function customModelEntryFromOpenCodeGoRecord<Value>(
  value: Value
): CustomModelEntry | null {
  const record = readRecord(value);
  const rawId = readProviderString(record.id)?.trim();

  if (!rawId) {
    return null;
  }

  const type = readProviderString(record.type)?.trim().toLowerCase();

  if (type && type !== "chat") {
    return null;
  }

  const api = resolveOpenCodeGoApi(record);

  if (!api) {
    return null;
  }

  const bareId = rawId.replace(/^opencode-go\//, "");
  rememberModelApi(bareId, api);

  const id = rawId.startsWith("opencode-go/") ? rawId : `opencode-go/${rawId}`;

  const entry: CustomModelEntry = {
    id,
    name: readProviderString(record.name)?.trim() || rawId,
    recommendedApi: api,
  };

  const limit = readRecord(record.limit);
  const rawContextWindow = positiveInteger(limit.context);
  const inputLimit = positiveInteger(limit.input);

  const contextWindow =
    rawContextWindow !== undefined && inputLimit !== undefined
      ? Math.min(rawContextWindow, inputLimit)
      : (inputLimit ?? rawContextWindow);

  const maxOutputTokens = positiveInteger(limit.output);

  if (contextWindow !== undefined) {
    entry.contextWindow = contextWindow;
  }

  if (maxOutputTokens !== undefined) {
    entry.maxOutputTokens = maxOutputTokens;
  }

  const modalities = readRecord(record.modalities);
  const inputModalities = modalities.input;

  if (Array.isArray(inputModalities)) {
    entry.supportsVision = inputModalities.some((modality) => {
      const input = readProviderString(modality);

      return input === "image" || input?.startsWith("image/") === true;
    });
  }

  const capabilities = readRecord(record.capabilities);
  const reasoning = readRecord(capabilities.reasoning);

  if (reasoning.supported === true || reasoning.supported === false) {
    entry.supportsThinking = reasoning.supported;
  }

  const cost = readRecord(record.cost);
  const text = readRecord(cost.text);
  const input = readRecord(text.input);
  const output = readRecord(text.output);
  const inputPrice = nonNegativeNumber(input.price);
  const outputPrice = nonNegativeNumber(output.price);

  if (inputPrice !== undefined && outputPrice !== undefined) {
    entry.inputPerMillionUsd = inputPrice;
    entry.outputPerMillionUsd = outputPrice;
  }

  const cachedInputPrice = nonNegativeNumber(readRecord(input.cache).read);

  if (cachedInputPrice !== undefined) {
    entry.cachedInputPerMillionUsd = cachedInputPrice;
  }

  return entry;
}

export async function fetchOpenCodeGoModels(
  apiKey: string
): Promise<CustomModelEntry[]> {
  const base =
    normalizeBaseUrl(defaultDiscoveryBaseUrl("opencode_go") ?? "") ||
    "https://opencode.ai/inference/go/v1";

  const headers = new Headers({ Accept: "application/json" });

  if (apiKey.trim()) {
    headers.set("Authorization", `Bearer ${apiKey.trim()}`);
  }

  let response: Response;

  try {
    response = await fetchNotLinkLocal(`${base}/models`, {
      headers,
      signal: AbortSignal.timeout(MODEL_LIST_TIMEOUT_MS),
    });
  } catch (error) {
    if (error instanceof NakamaApiError) {
      throw error;
    }

    throw new NakamaApiError(
      `Cannot reach ${endpointHost(base)}. Check the base URL and that the server is running.`,
      502
    );
  }

  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new NakamaApiError(
        "The model endpoint rejected this API key. Check the key and try again.",
        400
      );
    }

    throw new NakamaApiError(
      `Could not load models from OpenCode Go (${response.status}). Try again.`,
      502
    );
  }

  const body = await readBoundedBody(response, MODEL_LIST_BODY_MAX_BYTES);
  const payload = parseJsonRecord(body.toString("utf8"));
  const data = Array.isArray(payload.data) ? payload.data : [];
  const entries = new Map<string, CustomModelEntry>();

  for (const value of data) {
    const entry = customModelEntryFromOpenCodeGoRecord(value);

    if (entry && !entries.has(entry.id)) {
      entries.set(entry.id, entry);
    }
  }

  if (entries.size === 0) {
    throw new NakamaApiError("OpenCode Go returned no chat models.", 502);
  }

  return [...entries.values()];
}

export interface OpenCodeGoProviderOptions {
  apiKey: string;
  customModels?: CustomModelEntry[];
  model?: string;
  sessionId?: string;
}

/**
 * OpenCode Go routes each conversation by `x-opencode-session`, so every
 * branch goes through the sanitizer: an unsanitized value with a CR/LF or a
 * non-ASCII character makes `fetch` throw before the request is sent, and an
 * unbounded value has no size cap.
 *
 * A changed or cut ID gets a hash of the original, so two different IDs
 * (`a:b` and `a_b`) do not share one route.
 */
export function formatOpenCodeSessionId(sessionId?: string): string {
  const raw = (sessionId ?? "").trim().replace(/^ses_/, "");

  if (!raw) {
    return `ses_${randomUUID().replace(/-/g, "")}`;
  }

  const sanitized = raw.replace(UNSAFE_SESSION_CHARS, "_");

  if (sanitized === raw && raw.length <= MAX_SESSION_ID_LENGTH) {
    return `ses_${raw}`;
  }

  const hash = createHash("sha256")
    .update(raw)
    .digest("hex")
    .slice(0, SESSION_HASH_LENGTH);

  const head = sanitized.slice(
    0,
    MAX_SESSION_ID_LENGTH - SESSION_HASH_LENGTH - 1
  );

  return `ses_${head}_${hash}`;
}

export function createOpenCodeGoProvider(
  options: OpenCodeGoProviderOptions
): ProviderClient {
  const model = options.model ?? "opencode-go/kimi-k2.7-code";
  const upstreamModel = model.replace(/^opencode-go\//, "");

  const savedEntry = options.customModels?.find(
    (entry) => entry.id === model || entry.id === `opencode-go/${upstreamModel}`
  );

  const upstreamApi = resolveUpstreamApi(model, upstreamModel, savedEntry);

  const extraHeaders = {
    "x-opencode-session": formatOpenCodeSessionId(options.sessionId),
  };

  if (upstreamApi === "messages") {
    const anthropic = createAnthropicProvider({
      apiKey: options.apiKey,
      baseUrl: OPENCODE_GO_MESSAGES_BASE_URL,
      extraHeaders,
      model: upstreamModel,
      providerLabel: "OpenCode Go",
      providerName: "opencode_go",
    });

    return {
      generateChat: (input: GenerateChatInput) =>
        anthropic.generateChat({ ...input, providerOptions: undefined }),
      generateText: (input: GenerateTextInput) => anthropic.generateText(input),
      name: "opencode_go",
      streamChat: (input: GenerateChatInput, handlers: StreamChatHandlers) =>
        anthropic.streamChat(
          { ...input, providerOptions: undefined },
          handlers
        ),
    };
  }

  if (upstreamApi === "responses") {
    return {
      generateChat: (input: GenerateChatInput) =>
        generateOpenAIResponsesChat({
          apiKey: options.apiKey,
          baseUrl: OPENCODE_GO_CHAT_BASE_URL,
          customModels: options.customModels,
          extraHeaders,
          input,
          label: "OpenCode Go",
          model: upstreamModel,
          provider: "opencode_go",
          stream: false,
          supportsThinking: savedEntry?.supportsThinking,
        }),
      generateText: async (input: GenerateTextInput) => {
        const result = await generateOpenAIResponsesChat({
          apiKey: options.apiKey,
          baseUrl: OPENCODE_GO_CHAT_BASE_URL,
          customModels: options.customModels,
          extraHeaders,
          input: {
            messages: [{ content: input.prompt, role: "user" }],
            system: input.system ?? "",
          },
          label: "OpenCode Go",
          model: upstreamModel,
          provider: "opencode_go",
          stream: false,
          supportsThinking: savedEntry?.supportsThinking,
        });

        return result.usage
          ? { content: result.content, usage: result.usage }
          : { content: result.content };
      },
      name: "opencode_go",
      streamChat: (input: GenerateChatInput, handlers: StreamChatHandlers) =>
        generateOpenAIResponsesChat({
          apiKey: options.apiKey,
          baseUrl: OPENCODE_GO_CHAT_BASE_URL,
          customModels: options.customModels,
          extraHeaders,
          handlers,
          input,
          label: "OpenCode Go",
          model: upstreamModel,
          provider: "opencode_go",
          stream: true,
          supportsThinking: savedEntry?.supportsThinking,
        }),
    };
  }

  return createOpenAIProvider({
    apiKey: options.apiKey,
    baseUrl: OPENCODE_GO_CHAT_BASE_URL,
    extraHeaders,
    model: upstreamModel,
    providerName: "opencode_go",
  });
}
