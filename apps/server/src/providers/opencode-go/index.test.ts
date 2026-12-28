import { afterEach, describe, expect, test } from "bun:test";
import { readProviderString, readRecord } from "../shared";
import { asTestFetch, stubDnsLookup } from "../test-helpers";
import {
  createOpenCodeGoProvider,
  fetchOpenCodeGoModels,
  formatOpenCodeSessionId,
} from "./index";

const ORIGINAL_FETCH = globalThis.fetch;

function mockFetch(
  handler: (request: Request) => Promise<Response> | Response
): void {
  const mockFn: typeof fetch = asTestFetch((input, init?) => {
    const request = new Request(input, init);

    return Promise.resolve(handler(request));
  });

  globalThis.fetch = mockFn;
}

afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
});

describe("formatOpenCodeSessionId", () => {
  test("preserves existing ses_ prefix", () => {
    expect(formatOpenCodeSessionId("ses_abc123")).toBe("ses_abc123");
  });

  test("makes an id that already starts with ses_ safe for a header", () => {
    for (const id of ["ses_a\r\nb", "ses_é", "org_1:session_123"]) {
      const formatted = formatOpenCodeSessionId(id);

      expect(formatted).toMatch(/^ses_[a-zA-Z0-9_-]+$/);
      expect(
        () => new Headers({ "x-opencode-session": formatted })
      ).not.toThrow();
    }

    expect(formatOpenCodeSessionId("ses_")).toMatch(/^ses_[a-f0-9]{32}$/);
  });

  test("bounds the id length", () => {
    expect(formatOpenCodeSessionId("a".repeat(200)).length).toBe(68);
    expect(formatOpenCodeSessionId(`ses_${"b".repeat(200)}`).length).toBe(68);
    expect(formatOpenCodeSessionId("c".repeat(64))).toBe(
      `ses_${"c".repeat(64)}`
    );
  });

  test("keeps a safe id unchanged and stable", () => {
    expect(formatOpenCodeSessionId("dc7784c29b4f9b69")).toBe(
      "ses_dc7784c29b4f9b69"
    );
    expect(formatOpenCodeSessionId("org_1:session_123")).toBe(
      formatOpenCodeSessionId("org_1:session_123")
    );
  });

  test("gives different ids different values after cleaning", () => {
    expect(formatOpenCodeSessionId("a:b")).not.toBe(
      formatOpenCodeSessionId("a_b")
    );
    expect(formatOpenCodeSessionId("a:b")).not.toBe(
      formatOpenCodeSessionId("a;b")
    );
    expect(formatOpenCodeSessionId(`${"a".repeat(100)}1`)).not.toBe(
      formatOpenCodeSessionId(`${"a".repeat(100)}2`)
    );
  });
});

describe("createOpenCodeGoProvider", () => {
  test("generates a default x-opencode-session header when sessionId is not provided", async () => {
    let capturedSessionHeader: string | null = null;
    const sessions: (string | null)[] = [];

    mockFetch((request) => {
      capturedSessionHeader = request.headers.get("x-opencode-session");
      sessions.push(capturedSessionHeader);

      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "OK" } }],
        }),
        { headers: { "Content-Type": "application/json" }, status: 200 }
      );
    });

    const provider = createOpenCodeGoProvider({
      apiKey: "test",
      model: "opencode-go/kimi-k2.7-code",
    });

    await provider.generateChat({
      messages: [{ content: "Hi", role: "user" }],
      system: "You are a helpful assistant.",
    });

    expect(capturedSessionHeader).toMatch(/^ses_[a-f0-9]{32}$/);
    await provider.generateChat({
      messages: [{ content: "Again", role: "user" }],
      system: "You are a helpful assistant.",
    });
    expect(sessions).toEqual([capturedSessionHeader, capturedSessionHeader]);
  });

  test("routes messages models to the Anthropic-style endpoint with x-opencode-session", async () => {
    let capturedUrl = "";
    let capturedSessionHeader: string | null = null;
    let capturedBodyModel: string | null = null;

    mockFetch(async (request) => {
      capturedUrl = request.url;
      capturedSessionHeader = request.headers.get("x-opencode-session");
      const body = readRecord(await request.json());
      capturedBodyModel = readProviderString(body.model) ?? null;

      return new Response(
        JSON.stringify({
          content: [{ text: "Hello from messages", type: "text" }],
          id: "msg_test",
          model: "qwen3.7-max",
          role: "assistant",
          stop_reason: "end_turn",
          type: "message",
        }),
        { headers: { "Content-Type": "application/json" }, status: 200 }
      );
    });

    const provider = createOpenCodeGoProvider({
      apiKey: "test",
      model: "opencode-go/qwen3.7-max",
      sessionId: "ses_existing_123",
    });

    const result = await provider.generateChat({
      messages: [{ content: "Hi", role: "user" }],
      system: "You are a helpful assistant.",
    });

    expect(capturedUrl).toBe(
      "https://opencode.ai/inference/go/anthropic/v1/messages"
    );
    expect(capturedBodyModel).toBe("qwen3.7-max");
    expect(capturedSessionHeader).toBe("ses_existing_123");
    expect(result.content).toBe("Hello from messages");
  });

  test("strips the opencode-go/ prefix on chat-completions requests", async () => {
    let capturedBodyModel: string | null = null;

    mockFetch(async (request) => {
      const body = readRecord(await request.json());
      capturedBodyModel = readProviderString(body.model) ?? null;

      return Response.json({
        choices: [{ message: { content: "OK" } }],
      });
    });

    const provider = createOpenCodeGoProvider({
      apiKey: "test",
      model: "opencode-go/hy4",
    });

    await provider.generateChat({
      messages: [{ content: "Hi", role: "user" }],
      system: "You are a helpful assistant.",
    });

    expect(capturedBodyModel).toBe("hy4");
  });

  test.each([
    [
      "opencode-go/kimi-k2.7-code",
      'data: {"choices":[{"delta":{"content":"Hi"}}]}\n\ndata: [DONE]\n\n',
    ],
    [
      "opencode-go/qwen3.7-max",
      [
        'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":4}}}\n\n',
        'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hi"}}\n\n',
        'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ].join(""),
    ],
  ])("streamChat sends the session header for %s", async (model, events) => {
    let capturedSessionHeader: string | null = null;

    mockFetch((request) => {
      capturedSessionHeader = request.headers.get("x-opencode-session");

      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(events));
          controller.close();
        },
      });

      return new Response(stream, {
        headers: { "Content-Type": "text/event-stream" },
        status: 200,
      });
    });

    const provider = createOpenCodeGoProvider({
      apiKey: "test",
      model,
      sessionId: "stream_test_sess",
    });

    let streamed = "";
    await provider.streamChat(
      {
        messages: [{ content: "Hi", role: "user" }],
        system: "You are a helpful assistant.",
      },
      {
        onChunk: (delta) => {
          streamed += delta;
        },
      }
    );

    expect(capturedSessionHeader).toBe("ses_stream_test_sess");
    expect(streamed).toBe("Hi");
  });
});

describe("fetchOpenCodeGoModels", () => {
  test("prefixes chat models and keeps the endpoint's metadata", async () => {
    using _dns = stubDnsLookup();
    let seenUrl = "";
    let seenAuth = "";

    mockFetch((request) => {
      seenUrl = request.url;
      seenAuth = request.headers.get("authorization") ?? "";

      return Response.json({
        data: [
          {
            capabilities: { reasoning: { supported: true } },
            cost: {
              text: {
                input: { cache: { read: 0.003 }, price: 0.15 },
                output: { price: 0.6 },
              },
            },
            id: "deepseek-v4.1-flash",
            limit: { context: 1_000_000, output: 384_000 },
            modalities: { input: ["text", "image/jpeg"] },
            name: "DeepSeek V4.1 Flash",
            type: "chat",
          },
          {
            id: "text-embedding-3-small",
            name: "Embedding",
            type: "embedding",
          },
          {
            id: "safety-judge",
            name: "Judge",
            type: "decision",
          },
          {
            id: "grok-4.7",
            name: "Grok 4.7",
            type: "chat",
          },
        ],
      });
    });

    const entries = await fetchOpenCodeGoModels("oc-test");

    expect(seenUrl).toBe("https://opencode.ai/inference/go/v1/models");
    expect(seenAuth).toBe("Bearer oc-test");
    expect(entries).toEqual([
      {
        cachedInputPerMillionUsd: 0.003,
        contextWindow: 1_000_000,
        id: "opencode-go/deepseek-v4.1-flash",
        inputPerMillionUsd: 0.15,
        maxOutputTokens: 384_000,
        name: "DeepSeek V4.1 Flash",
        outputPerMillionUsd: 0.6,
        supportsThinking: true,
        supportsVision: true,
      },
      {
        id: "opencode-go/grok-4.7",
        name: "Grok 4.7",
      },
    ]);
  });

  test("reports a rejected API key and an empty chat list", async () => {
    using _dns = stubDnsLookup();

    mockFetch(() => new Response("denied", { status: 401 }));

    await expect(fetchOpenCodeGoModels("bad-key")).rejects.toMatchObject({
      status: 400,
    });

    mockFetch(() =>
      Response.json({
        data: [{ id: "embedding-only", type: "embedding" }],
      })
    );

    await expect(fetchOpenCodeGoModels("oc-test")).rejects.toMatchObject({
      status: 502,
    });
  });
});
