import { afterEach, describe, expect, mock, test } from "bun:test";
import { createAgentChatSession } from "@nakama/agent";
import { NakamaApiError } from "@nakama/core";
import { asTestFetch, streamFromChunks } from "../test-helpers";
import { createAnthropicProvider } from "./index";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("Anthropic provider streaming", () => {
  test("streams Sonnet 5.5 with adaptive binding controls", async () => {
    const provider = createAnthropicProvider({
      apiKey: "sk-ant-test",
      fetch: asTestFetch(
        async (_input: RequestInfo | URL, init?: RequestInit) => {
          expect(new Headers(init?.headers).get("anthropic-beta")).toBe(
            "thinking-binding-controls-2026-08-01"
          );
          expect(JSON.parse(String(init?.body))).toMatchObject({
            output_config: { effort: "high" },
            thinking: {
              block_binding: { prefix_mismatch_behavior: "drop_block" },
              display: "summarized",
              type: "adaptive",
            },
          });

          return new Response(
            streamFromChunks([
              'event: message_start\r\ndata:{"type":"message_start","message":{"usage":{"input_tokens":4}}}\r\n\r\n',
              'event: content_block_start\r\ndata:{"type":"content_block_start","index":0,"content_block":{"type":"text","text":"OK"}}\r\n\r\n',
              'event: message_delta\r\ndata:{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}}\r\n\r\n',
            ]),
            { headers: { "Content-Type": "text/event-stream" } }
          );
        }
      ),
      model: "claude-sonnet-5-5",
    });

    await provider.streamChat(
      {
        messages: [{ content: "Hello", role: "user" }],
        providerOptions: { thinking: { effort: "high", enabled: true } },
        system: "Be helpful.",
      },
      { onChunk: () => undefined }
    );
  });

  test("streams xhigh with the model's own output limit", async () => {
    let maxTokens: unknown;

    const provider = createAnthropicProvider({
      apiKey: "sk-ant-test",
      fetch: asTestFetch(
        async (_input: RequestInfo | URL, init?: RequestInit) => {
          maxTokens = JSON.parse(String(init?.body)).max_tokens;

          return new Response(
            streamFromChunks([
              'event: message_start\r\ndata:{"type":"message_start","message":{"usage":{"input_tokens":4}}}\r\n\r\n',
              'event: content_block_start\r\ndata:{"type":"content_block_start","index":0,"content_block":{"type":"text","text":"OK"}}\r\n\r\n',
              'event: message_delta\r\ndata:{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}}\r\n\r\n',
            ]),
            { headers: { "Content-Type": "text/event-stream" } }
          );
        }
      ),
      model: "claude-opus-5-5",
    });

    await provider.streamChat(
      {
        messages: [{ content: "Hello", role: "user" }],
        providerOptions: { thinking: { effort: "xhigh", enabled: true } },
        system: "Be helpful.",
      },
      { onChunk: () => undefined }
    );

    expect(maxTokens).toBe(128_000);
  });

  test("sends Opus 5.5 binding controls on streamed requests", async () => {
    const provider = createAnthropicProvider({
      apiKey: "sk-ant-test",
      fetch: asTestFetch(
        async (_input: RequestInfo | URL, init?: RequestInit) => {
          expect(new Headers(init?.headers).get("anthropic-beta")).toBe(
            "thinking-binding-controls-2026-08-01"
          );
          expect(JSON.parse(String(init?.body)).thinking).toEqual({
            block_binding: { prefix_mismatch_behavior: "drop_block" },
            type: "adaptive",
          });

          return new Response(
            streamFromChunks([
              'event: message_start\r\ndata:{"type":"message_start","message":{"usage":{"input_tokens":4}}}\r\n\r\n',
              'event: content_block_start\r\ndata:{"type":"content_block_start","index":0,"content_block":{"type":"text","text":"OK"}}\r\n\r\n',
              'event: message_delta\r\ndata:{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}}\r\n\r\n',
            ]),
            { headers: { "Content-Type": "text/event-stream" } }
          );
        }
      ),
      model: "claude-opus-5-5",
    });

    const result = await provider.streamChat(
      { messages: [{ content: "Hello", role: "user" }], system: "Be helpful." },
      { onChunk: () => undefined }
    );

    expect(result.content).toBe("OK");
  });

  test("streams text deltas", async () => {
    const fetchMock = mock(async (input: RequestInfo | URL) => {
      expect(String(input)).toBe("https://api.anthropic.com/v1/messages");

      return new Response(
        streamFromChunks([
          'event: message_start\r\ndata:{"type":"message_start","message":{"usage":{"input_tokens":55}}}\r\n\r\n',
          'event: content_block_start\r\ndata:{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\r\n\r\n',
          'event: content_block_delta\r\ndata:{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hel"}}\r\n\r\n',
          'event: content_block_delta\r\ndata:{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"lo"}}\r\n\r\n',
          'event: message_delta\r\ndata:{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":11}}\r\n\r\n',
        ]),
        { headers: { "Content-Type": "text/event-stream" }, status: 200 }
      );
    });

    globalThis.fetch = asTestFetch(fetchMock);

    const provider = createAnthropicProvider({
      apiKey: "sk-ant-test",
      model: "claude-sonnet-4-6",
    });

    const chunks: string[] = [];

    const result = await provider.streamChat(
      {
        messages: [{ content: "Say hello", role: "user" }],
        system: "You are helpful.",
      },
      {
        onChunk: (delta) => chunks.push(delta),
      }
    );

    expect(result.content).toBe("Hello");
    expect(result.usage).toEqual({
      inputTokens: 55,
      outputTokens: 11,
      totalTokens: 66,
    });
    expect(chunks).toEqual(["Hel", "lo"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("a refused request is an API error with a client status for account errors", async () => {
    const refuse = (status: number, message = "refused") =>
      createAnthropicProvider({
        apiKey: "sk-ant-test",
        fetch: asTestFetch(
          async () =>
            new Response(
              JSON.stringify({
                error: { message, type: "invalid_request_error" },
                type: "error",
              }),
              { headers: { "Content-Type": "application/json" }, status }
            )
        ),
        model: "claude-sonnet-4-6",
      }).streamChat(
        { messages: [{ content: "Hi", role: "user" }], system: "s" },
        { onChunk: () => undefined }
      );

    const billing = refuse(402);

    await expect(billing).rejects.toBeInstanceOf(NakamaApiError);
    await expect(billing).rejects.toMatchObject({ status: 400 });

    // Anthropic sends an empty balance as a 400, not a 402.
    const lowCredit = refuse(
      400,
      "Your credit balance is too low to access the Anthropic API."
    );

    await expect(lowCredit).rejects.toMatchObject({ status: 400 });

    const invalid = refuse(400);

    await expect(invalid).rejects.toBeInstanceOf(NakamaApiError);
    await expect(invalid).rejects.toMatchObject({ status: 502 });
  });
});

describe("Anthropic cache buckets", () => {
  test("adds the cache buckets into input and keeps the read hit separate", async () => {
    const fetchMock = mock(
      async () =>
        new Response(
          streamFromChunks([
            'event: message_start\r\ndata:{"type":"message_start","message":{"usage":{"input_tokens":12,"cache_read_input_tokens":6144,"cache_creation_input_tokens":204}}}\r\n\r\n',
            'event: content_block_start\r\ndata:{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\r\n\r\n',
            'event: content_block_delta\r\ndata:{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}\r\n\r\n',
            'event: message_delta\r\ndata:{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":7}}\r\n\r\n',
          ]),
          { headers: { "Content-Type": "text/event-stream" }, status: 200 }
        )
    );

    globalThis.fetch = asTestFetch(fetchMock);

    const provider = createAnthropicProvider({
      apiKey: "sk-ant-test",
      model: "claude-sonnet-4-6",
    });

    const result = await provider.streamChat(
      { messages: [{ content: "hi", role: "user" }], system: "s" },
      { onChunk: () => undefined }
    );

    // Anthropic excludes both cache buckets from input_tokens, so a reader that
    // takes input_tokens alone reports 12 instead of 6360.
    expect(result.usage).toEqual({
      cachedInputTokens: 6144,
      inputTokens: 6360,
      outputTokens: 7,
      totalTokens: 6367,
    });
  });

  test("turns and re-compaction succeed on Anthropic after summarization compaction", async () => {
    const firstRoles: Array<string | undefined> = [];

    const provider = createAnthropicProvider({
      apiKey: "sk-ant-test",
      fetch: asTestFetch(
        async (_input: RequestInfo | URL, init?: RequestInit) => {
          const body: {
            messages?: Array<{ role?: string }>;
            stream?: boolean;
          } = JSON.parse(String(init?.body));

          firstRoles.push(body.messages?.[0]?.role);

          if (body.messages?.[0]?.role !== "user") {
            return Response.json(
              {
                error: {
                  message: 'messages: first message must use the "user" role',
                  type: "invalid_request_error",
                },
                type: "error",
              },
              { status: 400 }
            );
          }

          if (body.stream) {
            return new Response(
              streamFromChunks([
                'event: message_start\r\ndata:{"type":"message_start","message":{"usage":{"input_tokens":10}}}\r\n\r\n',
                'event: content_block_start\r\ndata:{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\r\n\r\n',
                'event: content_block_delta\r\ndata:{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Streamed reply"}}\r\n\r\n',
                'event: message_delta\r\ndata:{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":5}}\r\n\r\n',
              ]),
              { headers: { "Content-Type": "text/event-stream" }, status: 200 }
            );
          }

          return Response.json({
            content: [{ text: "Summary or reply", type: "text" }],
            stop_reason: "end_turn",
            usage: { input_tokens: 10, output_tokens: 5 },
          });
        }
      ),
      model: "claude-sonnet-4-6",
    });

    const session = createAgentChatSession(
      { provider },
      { compaction: { contextWindow: 128_000, maxOutputTokens: 4096 } }
    );

    await session.send("Turn one");
    await session.send("Turn two");
    await session.send("Turn three");

    const compacted = await session.compact({ force: true });
    expect(compacted.action).toBe("summarized");
    expect(session.getHistory()[0]).toMatchObject({
      role: "assistant",
      summary: true,
    });

    const streamedChunks: string[] = [];

    const reply = await session.sendStream("Turn four", {
      onChunk: (delta) => streamedChunks.push(delta),
    });

    expect(reply).toBe("Streamed reply");
    expect(streamedChunks.join("")).toBe("Streamed reply");

    await session.send("Turn five");
    const recompacted = await session.compact({ force: true });
    expect(recompacted.action).toBe("summarized");
    expect(firstRoles.every((role) => role === "user")).toBe(true);
  });
});
