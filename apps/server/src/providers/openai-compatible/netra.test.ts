import { afterEach, describe, expect, mock, test } from "bun:test";
import { ProviderStreamInterruptedError } from "@nakama/core";
import {
  type ProviderJsonRecord,
  parseJsonRecord,
  readRecord,
} from "../shared";
import { asTestFetch, streamFromChunks } from "../test-helpers";
import { createOpenAICompatibleProvider } from "./index";
import { silenceLimit } from "./silent-request";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

const netraProvider = (model = "deepseek/deepseek-v4-flash-0731") =>
  createOpenAICompatibleProvider({
    apiKey: "test-key",
    baseUrl: "https://api.netraruntime.com/v1",
    displayName: "Netra Runtime",
    model,
    providerName: "netra",
    supportsThinking: true,
  });

const netraStream = (chunks: string[]) =>
  new Response(streamFromChunks(chunks), {
    headers: { "Content-Type": "text/event-stream" },
    status: 200,
  });

describe("Netra Runtime provider", () => {
  test("Netra text generation asks for JSON without an unsupported response format", async () => {
    globalThis.fetch = asTestFetch(
      mock(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = parseJsonRecord(String(init?.body));
        expect(body.response_format).toBeUndefined();

        return Response.json({
          choices: [{ message: { content: '{"ok":true}' } }],
        });
      })
    );

    const result = await netraProvider().generateText({
      format: "json",
      prompt: "Return JSON",
      system: "Return JSON",
    });

    expect(result.content).toBe('{"ok":true}');
  });

  test("Netra sends one reasoning control and preserves tool continuation", async () => {
    const calls: ProviderJsonRecord[] = [];
    globalThis.fetch = asTestFetch(
      mock(async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(String(input)).toBe(
          "https://api.netraruntime.com/v1/chat/completions"
        );
        expect(new Headers(init?.headers).get("Authorization")).toBe(
          "Bearer test-key"
        );
        const body = parseJsonRecord(String(init?.body));
        calls.push(body);

        if (calls.length === 1) {
          return Response.json({
            choices: [
              {
                message: {
                  content: null,
                  reasoning_content: "I need data",
                  reasoning_details: [
                    {
                      data: "opaque",
                      signature: "real",
                      type: "reasoning.encrypted",
                    },
                  ],
                  tool_calls: [
                    {
                      function: { arguments: "{}", name: "lookup" },
                      id: "call_1",
                      type: "function",
                    },
                  ],
                },
              },
            ],
          });
        }

        return Response.json({ choices: [{ message: { content: "Done" } }] });
      })
    );

    const provider = netraProvider();

    const tool = {
      description: "Look up data",
      name: "lookup",
      parameters: { properties: {}, type: "object" },
    };

    const first = await provider.generateChat({
      messages: [{ content: "Find data", role: "user" }],
      providerOptions: { thinking: { effort: "medium", enabled: true } },
      system: "Help",
      tools: [tool],
    });

    expect(calls[0]?.reasoning).toEqual({ effort: "high" });
    expect(calls[0]?.reasoning_effort).toBeUndefined();
    expect(first.assistantMessage.providerContent).toEqual([
      { data: "opaque", signature: "real", type: "reasoning.encrypted" },
    ]);
    expect(first.toolCalls[0]?.id).toBe("call_1");

    await provider.generateChat({
      messages: [
        { content: "Find data", role: "user" },
        first.assistantMessage,
        { content: "42", name: "lookup", role: "tool", toolCallId: "call_1" },
      ],
      providerOptions: { thinking: { enabled: false } },
      system: "Help",
      tools: [tool],
    });
    expect(calls[1]?.reasoning).toEqual({ enabled: false });
    const messages = Array.isArray(calls[1]?.messages) ? calls[1].messages : [];
    expect(readRecord(messages[2]).reasoning_details).toEqual([
      { data: "opaque", signature: "real", type: "reasoning.encrypted" },
    ]);
    expect(readRecord(messages[3]).tool_call_id).toBe("call_1");
  });

  test("Netra rejects a terminal stream error after partial text", async () => {
    globalThis.fetch = asTestFetch(
      mock(async () =>
        netraStream([
          'data: {"choices":[{"delta":{"content":"Part"}}]}\n\n',
          'event: error\ndata: {"error":{"message":"balance exhausted"}}\n\n',
          "data: [DONE]\n\n",
        ])
      )
    );
    const provider = netraProvider();
    const chunks: string[] = [];
    await expect(
      provider.streamChat(
        { messages: [{ content: "Hi", role: "user" }], system: "Help" },
        { onChunk: (chunk) => chunks.push(chunk) }
      )
    ).rejects.toThrow("balance exhausted");
    expect(chunks).toEqual(["Part"]);
  });

  test.each([
    [
      '{"tool_calls":[{"index":0,"id":"c1","function":{"name":"a","arguments":"{"}}]}',
      1,
    ],
    ["{}", 0],
  ])(
    "Netra marks a reply cut off at the output limit",
    async (delta, calls) => {
      globalThis.fetch = asTestFetch(
        mock(async () =>
          netraStream([
            `data: {"choices":[{"delta":${delta},"finish_reason":"length"}]}\n\n`,
            "data: [DONE]\n\n",
          ])
        )
      );

      const result = await netraProvider().streamChat(
        { messages: [{ content: "Hi", role: "user" }], system: "Help" },
        { onChunk: () => {} }
      );

      expect(result.truncated).toBe(true);
      expect(result.toolCalls).toHaveLength(calls);
    }
  );

  test("Netra rejects a stream that closes before DONE", async () => {
    globalThis.fetch = asTestFetch(
      mock(async () =>
        netraStream(['data: {"choices":[{"delta":{"content":"Part"}}]}\n\n'])
      )
    );
    const provider = netraProvider();
    await expect(
      provider.streamChat(
        { messages: [{ content: "Hi", role: "user" }], system: "Help" },
        { onChunk: () => {} }
      )
    ).rejects.toThrow("before [DONE]");
  });

  describe("a silent request", () => {
    const askWith = (
      responses: Array<(signal?: AbortSignal | null) => Response>,
      options: { onRetry?: () => void; signal?: AbortSignal } = {},
      providerName: "netra" | "openai_compatible" = "netra"
    ) => {
      const sent = mock(
        async (_input: RequestInfo | URL, init?: RequestInit) => {
          const respond = responses[sent.mock.calls.length - 1];

          if (!respond) {
            throw new Error("Unexpected request.");
          }

          return respond(init?.signal);
        }
      );

      globalThis.fetch = asTestFetch(sent);
      const chunks: string[] = [];

      const reply = createOpenAICompatibleProvider({
        apiKey: "test-key",
        baseUrl: "https://api.netraruntime.com/v1",
        displayName: "Netra Runtime",
        model: "deepseek/deepseek-v4.1-flash",
        providerName,
        silenceLimitMs: 20,
        supportsThinking: true,
      }).streamChat(
        {
          messages: [{ content: "Hi", role: "user" }],
          signal: options.signal,
          system: "Help",
        },
        { onChunk: (text) => chunks.push(text), onRetry: options.onRetry }
      );

      return { chunks, reply, sent };
    };

    /** Accepts the request, then sends only what `first` holds. */
    const silent =
      (first = "") =>
      (signal?: AbortSignal | null) =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              if (first) {
                controller.enqueue(new TextEncoder().encode(first));
              }

              signal?.addEventListener("abort", () =>
                controller.error(signal.reason)
              );
            },
          }),
          { headers: { "Content-Type": "text/event-stream" } }
        );

    const answer = () =>
      netraStream([
        'data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n',
        "data: [DONE]\n\n",
      ]);

    test("is sent again and the reply arrives", async () => {
      const onRetry = mock(() => undefined);
      // A comment keeps the connection open but proves nothing.
      const run = askWith([silent(": keep-alive\n\n"), answer], { onRetry });

      expect((await run.reply).content).toBe("Hello");
      expect(run.chunks).toEqual(["Hello"]);
      expect(run.sent).toHaveBeenCalledTimes(2);
      expect(onRetry).toHaveBeenCalledTimes(1);
    });

    test("leaves a slow second one to the deadlines of the turn", async () => {
      const run = askWith([silent(), silent()], {
        signal: AbortSignal.timeout(100),
      });

      await expect(run.reply).rejects.toMatchObject({ name: "TimeoutError" });
      expect(run.sent).toHaveBeenCalledTimes(2);
    });

    test("is sent again before the turn deadline, also a short one", () => {
      expect(silenceLimit(120_000)).toBe(45_000);
      expect(silenceLimit(45_000)).toBeLessThan(45_000);
      expect(silenceLimit(5000)).toBeLessThan(5000);
      expect(silenceLimit(0)).toBeUndefined();
    });

    test("is not sent again after data without text", async () => {
      const run = askWith(
        [silent('data: {"choices":[{"delta":{"role":"assistant"}}]}\n\n')],
        { signal: AbortSignal.timeout(60) }
      );

      await expect(run.reply).rejects.toThrow();
      expect(run.sent).toHaveBeenCalledTimes(1);
    });

    test("is not sent again after a cancel", async () => {
      const run = askWith([silent()], { signal: AbortSignal.timeout(5) });

      await expect(run.reply).rejects.toThrow();
      expect(run.sent).toHaveBeenCalledTimes(1);
    });

    test("keeps waiting on another endpoint, such as a local model", async () => {
      const run = askWith(
        [silent()],
        { signal: AbortSignal.timeout(60) },
        "openai_compatible"
      );

      await expect(run.reply).rejects.toThrow();
      expect(run.sent).toHaveBeenCalledTimes(1);
    });
  });

  test("Netra passes max through and lowers xhigh to high", async () => {
    const efforts: unknown[] = [];
    globalThis.fetch = asTestFetch(
      mock(async (_input: RequestInfo | URL, init?: RequestInit) => {
        efforts.push(parseJsonRecord(String(init?.body)).reasoning);

        return Response.json({ choices: [{ message: { content: "Hi" } }] });
      })
    );

    const provider = netraProvider("deepseek/deepseek-v4.1-flash");

    for (const effort of ["max", "xhigh", "medium", "low"] as const) {
      await provider.generateChat({
        messages: [{ content: "Hi", role: "user" }],
        providerOptions: { thinking: { effort, enabled: true } },
        system: "Help",
      });
    }

    expect(efforts).toEqual([
      { effort: "max" },
      { effort: "high" },
      { effort: "high" },
      { effort: "low" },
    ]);
  });

  describe("a reply that is only the end of a tool call", () => {
    const broken =
      "js</｜DSML｜ parameter>\n</｜DSML｜ invoke>\n</｜DSML｜ calls>";

    const event = (delta: ProviderJsonRecord) =>
      `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`;

    const done = "data: [DONE]\n\n";

    const call = {
      function: { arguments: "{}", name: "lookup" },
      id: "call_1",
      index: 0,
    };

    const input = {
      messages: [{ content: "Hi", role: "user" as const }],
      system: "Help",
      tools: [
        {
          description: "Look up data",
          name: "lookup",
          parameters: { properties: {}, type: "object" },
        },
      ],
    };

    const text = (value: string) =>
      [...value].map((content) => event({ content }));

    /** Answers with each reply in turn, then repeats the last one. */
    const answerWith = (...replies: Array<() => Response>) => {
      const fetchMock = mock(async () => {
        const index = Math.min(fetchMock.mock.calls.length, replies.length) - 1;
        const reply = replies[index];

        if (!reply) {
          throw new Error("No reply for this request");
        }

        return reply();
      });

      globalThis.fetch = asTestFetch(fetchMock);

      return fetchMock;
    };

    const stream = async (tools = input.tools) => {
      let shown = "";

      const result = await netraProvider()
        .streamChat(
          { ...input, tools },
          {
            onChunk: (chunk) => {
              shown += chunk;
            },
          }
        )
        .catch((error: Error) => error);

      return { result, shown };
    };

    test("is asked for again, and its text is never shown", async () => {
      const fetchMock = answerWith(
        () => netraStream([...text(broken), done]),
        () =>
          netraStream([
            ...text("{\nsrc｜DSML｜ parameter>\n</｜DSML｜ calls>"),
            done,
          ]),
        () => netraStream([event({ tool_calls: [call] }), done])
      );

      const { result, shown } = await stream();

      expect(result).toMatchObject({ toolCalls: [{ name: "lookup" }] });
      expect(shown).toBe("");
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    test.each(["｜DSML｜ calls>", "/｜DSML｜ calls>\n"])(
      "is asked for again when it starts inside a tag: %j",
      async (rest) => {
        const fetchMock = answerWith(
          () => netraStream([...text(rest), done]),
          () => netraStream([event({ tool_calls: [call] }), done])
        );

        const { result, shown } = await stream();

        expect(result).toMatchObject({ toolCalls: [{ name: "lookup" }] });
        expect(shown).toBe("");
        expect(fetchMock).toHaveBeenCalledTimes(2);
      }
    );

    test("is asked for again without streaming", async () => {
      const fetchMock = answerWith(
        () => Response.json({ choices: [{ message: { content: broken } }] }),
        () => Response.json({ choices: [{ message: { content: "Done" } }] })
      );

      const result = await netraProvider().generateChat(input);

      expect(result.content).toBe("Done");
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    test("becomes an interrupted stream after three tries", async () => {
      const fetchMock = answerWith(() => netraStream([...text(broken), done]));
      const { result, shown } = await stream();

      expect(result).toBeInstanceOf(ProviderStreamInterruptedError);
      expect(shown).toBe("");
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    test("is not asked for again unseen when text was already shown", async () => {
      const fetchMock = answerWith(() =>
        netraStream([...text("x".repeat(100) + broken), done])
      );

      const { result } = await stream();

      expect(result).toBeInstanceOf(ProviderStreamInterruptedError);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    test.each([
      ["a short reply", "Done."],
      ["a reply about the markup", "The ｜DSML｜ tag is markup."],
      ["a long reply", "word ".repeat(100).trim()],
    ])("leaves %s whole", async (_name, reply) => {
      const fetchMock = answerWith(() => netraStream([...text(reply), done]));
      const { result, shown } = await stream();

      expect(result).toMatchObject({ content: reply });
      expect(shown).toBe(reply);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    test("shows text before the tool call that follows it", async () => {
      answerWith(() =>
        netraStream([...text("Looking."), event({ tool_calls: [call] }), done])
      );
      const { result, shown } = await stream();

      expect(shown).toBe("Looking.");
      expect(result).toMatchObject({ toolCalls: [{ name: "lookup" }] });
    });
  });
});
