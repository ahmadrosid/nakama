import { spyOn } from "bun:test";
import type { LookupAddress, LookupAllOptions } from "node:dns";
import * as dnsModule from "node:dns/promises";
import { type ProviderJsonRecord, parseJsonRecord } from "./shared";

export { asTestFetch } from "@nakama/core/channel-test-helpers";

const dns: {
  lookup(hostname: string, options: LookupAllOptions): Promise<LookupAddress[]>;
} = dnsModule;

/**
 * Gives each host name a public address. A test that mocks `fetch` for a
 * public host then passes on a machine with no DNS.
 */
export function stubDnsLookup() {
  return spyOn(dns, "lookup").mockResolvedValue([
    { address: "203.0.113.10", family: 4 },
  ]);
}

export function streamFromChunks(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();

  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }

      controller.close();
    },
  });
}

interface SeenChatRequest {
  auth: string;
  body: ProviderJsonRecord;
  path: string;
}

/**
 * A local chat completions server that answers "ok" and keeps the path, auth
 * header and body of the last request in `seen`.
 */
export function serveChatCompletions() {
  const seen: SeenChatRequest = {
    auth: "",
    body: {},
    path: "",
  };

  const mock = Bun.serve({
    fetch: async (request) => {
      seen.path = new URL(request.url).pathname;
      seen.auth = request.headers.get("authorization") ?? "";
      seen.body = parseJsonRecord(await request.text());

      return Response.json({
        choices: [
          {
            finish_reason: "stop",
            index: 0,
            message: { content: "ok", role: "assistant" },
          },
        ],
        created: 1,
        id: "mock",
        model: seen.body.model ?? "",
        object: "chat.completion",
        usage: {
          completion_tokens: 1,
          prompt_tokens: 1,
          total_tokens: 2,
        },
      });
    },
    port: 0,
  });

  return { mock, seen };
}

/** An OpenRouter chat completion body that answers with `content`. */
export function chatCompletionResponse(
  content: string | ProviderJsonRecord[],
  options: { toolCalls?: unknown[]; reasoning?: string } = {}
) {
  const message = { content, role: "assistant" };

  if (options.reasoning) {
    Object.assign(message, { reasoning: options.reasoning });
  }

  if (options.toolCalls) {
    Object.assign(message, { tool_calls: options.toolCalls });
  }

  return JSON.stringify({
    choices: [
      {
        finish_reason: "stop",
        index: 0,
        message,
      },
    ],
    created: 1_700_000_000,
    id: "gen-test",
    model: "anthropic/claude-sonnet-4-6",
    object: "chat.completion",
    system_fingerprint: null,
  });
}

/** One OpenRouter stream event carrying `delta`. */
export function streamChunk<ErrorValue>(
  delta: ProviderJsonRecord,
  error?: ErrorValue
): string {
  return `data:${JSON.stringify({
    choices: [{ delta, finish_reason: null, index: 0 }],
    created: 1_700_000_000,
    error,
    id: "chunk-1",
    model: "anthropic/claude-sonnet-4-6",
    object: "chat.completion.chunk",
  })}\r\n\r\n`;
}

/** One OpenRouter stream event carrying only `error`. */
export function streamError<ErrorValue>(error: ErrorValue): string {
  return `data:${JSON.stringify({
    choices: [],
    created: 1_700_000_000,
    error,
    id: "chunk-error",
    model: "anthropic/claude-sonnet-4-6",
    object: "chat.completion.chunk",
  })}\r\n\r\n`;
}
