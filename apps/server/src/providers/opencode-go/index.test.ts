import { afterEach, describe, expect, test } from "bun:test";
import { readProviderString, readRecord } from "../shared";
import { asTestFetch, stubDnsLookup } from "../test-helpers";
import {
  createOpenCodeGoProvider,
  fetchOpenCodeGoModels,
  formatOpenCodeSessionId,
} from "./index";

const ORIGINAL_FETCH = globalThis.fetch;

interface CapturedRequest {
  model: string | null;
  session: string | null;
  url: string;
}

function createCapturedRequest(): CapturedRequest {
  return { model: null, session: null, url: "" };
}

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
    const captured = createCapturedRequest();

    mockFetch(async (request) => {
      captured.url = request.url;
      captured.session = request.headers.get("x-opencode-session");
      const body = readRecord(await request.json());
      captured.model = readProviderString(body.model) ?? null;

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

    expect(captured.url).toBe(
      "https://opencode.ai/inference/go/anthropic/v1/messages"
    );
    expect(captured.model).toBe("qwen3.7-max");
    expect(captured.session).toBe("ses_existing_123");
    expect(result.content).toBe("Hello from messages");
  });

  test("routes responses models to the Responses API endpoint with x-opencode-session", async () => {
    const captured = createCapturedRequest();

    mockFetch(async (request) => {
      captured.url = request.url;
      captured.session = request.headers.get("x-opencode-session");
      const body = readRecord(await request.json());
      captured.model = readProviderString(body.model) ?? null;

      return Response.json({
        output: [
          {
            content: [{ text: "Hello from responses", type: "output_text" }],
            type: "message",
          },
        ],
        status: "completed",
      });
    });

    const provider = createOpenCodeGoProvider({
      apiKey: "test",
      model: "opencode-go/subq-savant-1.5",
      sessionId: "ses_resp_123",
    });

    const result = await provider.generateChat({
      messages: [{ content: "Hi", role: "user" }],
      system: "You are a helpful assistant.",
    });

    expect(captured.url).toBe(
      "https://opencode.ai/inference/go/openai/v1/responses"
    );
    expect(captured.model).toBe("subq-savant-1.5");
    expect(captured.session).toBe("ses_resp_123");
    expect(result.content).toBe("Hello from responses");
  });

  test("routes a brand-new model using saved recommendedApi without discovery cache", async () => {
    const captured = createCapturedRequest();

    mockFetch(() =>
      Response.json({
        output: [
          {
            content: [{ text: "From persisted api", type: "output_text" }],
            type: "message",
          },
        ],
        status: "completed",
      })
    );

    const originalFetch = globalThis.fetch;
    globalThis.fetch = asTestFetch((input, init?) => {
      const request = new Request(input, init);
      captured.url = request.url;

      return originalFetch(request);
    });

    const provider = createOpenCodeGoProvider({
      apiKey: "test",
      customModels: [
        {
          id: "opencode-go/future-responses-model",
          recommendedApi: "responses",
          supportsThinking: true,
        },
      ],
      model: "opencode-go/future-responses-model",
    });

    const result = await provider.generateChat({
      messages: [{ content: "Hi", role: "user" }],
      system: "You are a helpful assistant.",
    });

    expect(captured.url).toBe(
      "https://opencode.ai/inference/go/openai/v1/responses"
    );
    expect(result.content).toBe("From persisted api");
  });

  test("strips the opencode-go/ prefix on chat-completions requests", async () => {
    const captured = createCapturedRequest();

    mockFetch(async (request) => {
      const body = readRecord(await request.json());
      captured.model = readProviderString(body.model) ?? null;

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

    expect(captured.model).toBe("hy4");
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
            api: { "chat-completions": {} },
            id: "hy4",
            limit: { context: 1_048_576, input: 983_040, output: 65_536 },
            name: "Hy4",
            recommended_api: "chat-completions",
            type: "chat",
          },
          {
            api: { responses: {} },
            id: "gpt-6-luna",
            name: "GPT-6 Luna",
            recommended_api: "responses",
            type: "chat",
          },
          {
            api: { interactions: {} },
            id: "gemini-4-argon",
            name: "Gemini 4 Argon",
            recommended_api: "interactions",
            type: "chat",
          },
          {
            api: { messages: {} },
            id: "claude-haiku-5-5",
            name: "Claude Haiku 5.5",
            recommended_api: "messages",
            type: "chat",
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
        recommendedApi: "chat-completions",
        supportsThinking: true,
        supportsVision: true,
      },
      {
        contextWindow: 983_040,
        id: "opencode-go/hy4",
        maxOutputTokens: 65_536,
        name: "Hy4",
        recommendedApi: "chat-completions",
      },
      {
        id: "opencode-go/gpt-6-luna",
        name: "GPT-6 Luna",
        recommendedApi: "responses",
      },
      {
        id: "opencode-go/claude-haiku-5-5",
        name: "Claude Haiku 5.5",
        recommendedApi: "messages",
      },
      {
        id: "opencode-go/grok-4.7",
        name: "Grok 4.7",
        recommendedApi: "chat-completions",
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
