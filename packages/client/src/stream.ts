import { NakamaApiError } from "@nakama/core/api-error";
import { DEFAULT_CHAT_STREAM_TIMEOUT_MS } from "@nakama/core/chat-stream-timeout";
import type {
  AgentBrowserInstallEvent,
  AgentBrowserStatusResponse,
  SendMessageInput,
  StreamEvent,
} from "@nakama/core/contract";
import { readBrowserOrigin } from "./browser";
import type {
  JsonValue,
  SendMessageArg,
  StreamHandler,
  StreamHandlers,
} from "./types";

const DEFAULT_STREAM_IDLE_MS = DEFAULT_CHAT_STREAM_TIMEOUT_MS;

const SSE_EVENT_BOUNDARY = /\r?\n\r?\n/;

const SSE_LINE_ENDING = /\r?\n/;

/** How long a 409 is treated as a turn that is still stopping rather than a real conflict. */
const TURN_CONFLICT_RETRY_MS = 3000;

const TURN_CONFLICT_POLL_MS = 150;

function isActiveTurnConflict(error: Error | string): boolean {
  return (
    error instanceof Error && error.message.includes("already in progress")
  );
}

function abortError(): DOMException {
  return new DOMException("The operation was aborted.", "AbortError");
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw abortError();
  }
}

/**
 * Cancelling a turn aborts the fetch, but the server only learns the client is
 * gone once the socket closes, measured at 30 to 45ms on loopback. A message
 * sent inside that window collides with a turn that is already dying and gets a
 * 409 the caller can do nothing about, so retry until the turn clears.
 *
 * Every channel hits this: Discord /stop then a follow-up, the web Stop button,
 * a closed tab followed by a resend.
 */
export async function retryWhileTurnIsStopping<T>(
  send: () => Promise<T>,
  options: {
    signal?: AbortSignal;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
  } = {}
): Promise<T> {
  const now = options.now ?? (() => Date.now());

  const sleep =
    options.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  const deadline = now() + TURN_CONFLICT_RETRY_MS;

  for (;;) {
    try {
      return await send();
    } catch (error) {
      if (
        options.signal?.aborted ||
        !(error instanceof Error && isActiveTurnConflict(error)) ||
        now() >= deadline
      ) {
        throw error;
      }

      await sleep(TURN_CONFLICT_POLL_MS);
    }
  }
}

export async function readStreamEvents(
  body: ReadableStream<Uint8Array>,
  handlers: StreamHandlers,
  signal?: AbortSignal,
  idleMs = DEFAULT_STREAM_IDLE_MS
): Promise<string> {
  let reply = "";
  let sawDataEvent = false;
  let sawDoneEvent = false;

  const doneReply = await consumeSseEvents<StreamEvent, string>(
    body,
    (payload) => {
      if (payload.type === "chunk") {
        handlers.onChunk(payload.delta);
        reply += payload.delta;
      }

      if (payload.type === "thinking") {
        handlers.onThinking?.(payload.delta);
      }

      if (payload.type === "tool_input_delta") {
        handlers.onToolInputDelta?.({
          accumulatedArguments: payload.accumulatedArguments,
          delta: payload.delta,
          tool: payload.tool,
          toolCallId: payload.toolCallId,
          toolGroupId: payload.toolGroupId,
        });
      }

      if (payload.type === "tool_start") {
        handlers.onToolStart?.({
          // SAFETY: JSON.parse created this object and guarantees JSON-compatible nested values.
          input: payload.input as Record<string, JsonValue>,
          tool: payload.tool,
          toolCallId: payload.toolCallId,
          toolGroupId: payload.toolGroupId,
        });
      }

      if (payload.type === "tool_end") {
        handlers.onToolEnd?.({
          images: payload.images,
          result: payload.result,
          tool: payload.tool,
          toolCallId: payload.toolCallId,
          toolGroupId: payload.toolGroupId,
        });
      }

      if (payload.type === "sub_agent_activity") {
        handlers.onSubAgentActivity?.({
          label: payload.label,
          parentToolCallId: payload.parentToolCallId,
          sessionId: payload.sessionId,
        });
      }

      if (payload.type === "todos_updated") {
        handlers.onTodosUpdated?.(payload.todos);
      }

      if (payload.type === "permission_updated") {
        handlers.onPermissionUpdated?.(payload.request);
      }

      if (payload.type === "plan_updated") {
        handlers.onPlanUpdated?.(payload.plan);
      }

      if (payload.type === "questionnaire_updated") {
        handlers.onQuestionnaireUpdated?.(payload.questionnaire);
      }

      if (payload.type === "provider_retry") {
        handlers.onProviderRetry?.();
      }

      if (payload.type === "usage") {
        handlers.onUsage?.(payload.usage);
      }

      if (payload.type === "done") {
        sawDoneEvent = true;
        handlers.onDone?.(payload.reply);
        throwIfAborted(signal);

        if (payload.contextUsage) {
          handlers.onContextUsage?.(payload.contextUsage);
        }

        return payload.reply;
      }

      if (payload.type === "error") {
        handlers.onError?.(payload.error);

        // The code lets the page offer a fix. Only a coded error keeps its
        // status: other stream errors can carry an upstream provider's status.
        throw payload.code
          ? new NakamaApiError(
              payload.error,
              payload.status ?? 400,
              undefined,
              undefined,
              { code: payload.code }
            )
          : new Error(payload.error);
      }
    },
    signal,
    idleMs,
    () => {
      sawDataEvent = true;
    }
  );

  throwIfAborted(signal);

  if (sawDoneEvent) {
    return doneReply ?? "";
  }

  if (!reply) {
    throw new Error(
      sawDataEvent
        ? "Stream ended before the model returned a reply."
        : "Stream ended without a response. Only server keepalive events were received — the LLM call likely failed or hung before producing output."
    );
  }

  return reply;
}

export interface AgentBrowserInstallStreamHandlers {
  onDone?: (status: AgentBrowserStatusResponse) => void;
  onProgress?: (message: string) => void;
}

export async function readAgentBrowserInstallStream(
  body: ReadableStream<Uint8Array>,
  handlers: AgentBrowserInstallStreamHandlers = {},
  signal?: AbortSignal
): Promise<AgentBrowserStatusResponse> {
  let status: AgentBrowserStatusResponse | null = null;

  const doneStatus = await consumeSseEvents<
    AgentBrowserInstallEvent,
    AgentBrowserStatusResponse
  >(
    body,
    (payload) => {
      if (payload.type === "progress") {
        handlers.onProgress?.(payload.message);
      }

      if (payload.type === "done") {
        status = payload.status;
        handlers.onDone?.(payload.status);

        return payload.status;
      }

      if (payload.type === "error") {
        throw new Error(payload.error);
      }
    },
    signal
  );

  throwIfAborted(signal);

  if (doneStatus) {
    return doneStatus;
  }

  if (status) {
    return status;
  }

  throw new Error("Install stream ended without a completion event.");
}

async function consumeSseEvents<TEvent extends { type: string }, TResult>(
  body: ReadableStream<Uint8Array>,
  onEvent: (
    event: TEvent
  ) => TResult | undefined | Promise<TResult | undefined>,
  signal?: AbortSignal,
  idleMs = DEFAULT_STREAM_IDLE_MS,
  onDataEvent?: () => void
): Promise<TResult | undefined> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let lastDataAt = Date.now();

  // cancel() rejects with the error read() already reports.
  const abortReader = () => {
    void reader.cancel().catch(() => {});
  };

  signal?.addEventListener("abort", abortReader, { once: true });

  if (signal?.aborted) {
    abortReader();
  }

  try {
    throwIfAborted(signal);

    while (true) {
      if (Date.now() - lastDataAt >= idleMs) {
        throw new Error(
          `Chat stream timed out after ${Math.round(idleMs / 1000)}s waiting for the model. The provider may be rate-limited, misconfigured, or unavailable — try another model or check Settings.`
        );
      }

      const readResult = await new Promise<
        Awaited<ReturnType<typeof reader.read>>
      >((resolve, reject) => {
        const remainingIdleMs = Math.max(0, idleMs - (Date.now() - lastDataAt));

        const idleTimeout = setTimeout(() => {
          void reader.cancel().catch(() => {});
          reject(
            new Error(
              `Chat stream timed out after ${Math.round(idleMs / 1000)}s waiting for the model. The provider may be rate-limited, misconfigured, or unavailable — try another model or check Settings.`
            )
          );
        }, remainingIdleMs);

        void reader
          .read()
          .then(resolve, reject)
          .finally(() => {
            clearTimeout(idleTimeout);
          });
      });

      throwIfAborted(signal);
      const { done, value } = readResult;

      if (done) {
        break;
      }

      buffer += decoder.decode(value, { stream: true });

      while (true) {
        const boundary = SSE_EVENT_BOUNDARY.exec(buffer);

        if (!boundary) {
          break;
        }

        const eventBlock = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary[0].length);

        for (const line of eventBlock.split(SSE_LINE_ENDING)) {
          throwIfAborted(signal);

          if (line.startsWith(":") || !line.startsWith("data: ")) {
            continue;
          }

          onDataEvent?.();
          lastDataAt = Date.now();

          // SAFETY: The caller provides the event type for this SSE endpoint.
          const payload = JSON.parse(line.slice(6)) as TEvent;
          const result = await onEvent(payload);
          throwIfAborted(signal);

          if (result !== undefined) {
            return result;
          }
        }
      }
    }

    throwIfAborted(signal);
  } catch (error) {
    throwIfAborted(signal);
    throw error;
  } finally {
    signal?.removeEventListener("abort", abortReader);
  }
}

export function normalizeStreamHandlers(
  handler: StreamHandler | StreamHandlers
): StreamHandlers {
  if ("onChunk" in handler) {
    return handler;
  }

  return { onChunk: handler };
}

export function resolveSendMessageBody(
  input: SendMessageArg,
  defaultClientOrigin?: string
): SendMessageInput {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- This parameter is already the declared string-or-message input union.
  const body = typeof input === "string" ? { message: input } : input;

  if (body.clientOrigin?.trim()) {
    return body;
  }

  const origin = readBrowserOrigin();

  if (origin) {
    return { ...body, clientOrigin: origin };
  }

  if (defaultClientOrigin?.trim()) {
    return { ...body, clientOrigin: defaultClientOrigin.replace(/\/$/, "") };
  }

  return body;
}
