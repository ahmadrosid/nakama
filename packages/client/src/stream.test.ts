import { describe, expect, test } from "bun:test";
import { readAgentBrowserInstallStream, readStreamEvents } from "./stream";

function streamFromChunks(chunks: string[]): ReadableStream<Uint8Array> {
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

describe("readStreamEvents", () => {
  test("ignores SSE comment keepalive lines", async () => {
    await expect(
      readStreamEvents(
        streamFromChunks([
          ": ping\n\n",
          ": ping\n\n",
          'data: {"type":"done","reply":"ok"}\n\n',
        ]),
        { onChunk: () => {} }
      )
    ).resolves.toBe("ok");
  });

  test("an error event with a code keeps its code and status", async () => {
    const failure = readStreamEvents(
      streamFromChunks([
        'data: {"type":"error","error":"Busy","code":"some_code","status":503}\n\n',
      ]),
      { onChunk: () => {} }
    );

    await expect(failure).rejects.toMatchObject({
      code: "some_code",
      status: 503,
    });
  });

  test("an error event is reported before the stream rejects", async () => {
    const errors: string[] = [];

    const failure = readStreamEvents(
      streamFromChunks(['data: {"type":"error","error":"Chat timed out"}\n\n']),
      { onChunk: () => {}, onError: (error) => errors.push(error) }
    );

    await expect(failure).rejects.toThrow("Chat timed out");
    expect(errors).toEqual(["Chat timed out"]);
  });

  test("reads CRLF events when the delimiter spans chunks", async () => {
    const deltas: string[] = [];

    const reply = await readStreamEvents(
      streamFromChunks([
        'data: {"type":"chunk","delta":"hello"}\r',
        "\n\r",
        '\ndata: {"type":"done","reply":"hello world"}\r\n\r\n',
      ]),
      { onChunk: (delta) => deltas.push(delta) }
    );

    expect(deltas).toEqual(["hello"]);
    expect(reply).toBe("hello world");
  });

  test("passes the done event's reply to onDone", async () => {
    const replies: string[] = [];

    await readStreamEvents(
      streamFromChunks([
        'data: {"type":"chunk","delta":"Let me check."}\n\n',
        'data: {"type":"done","reply":"It is sunny."}\n\n',
      ]),
      { onChunk: () => {}, onDone: (reply) => replies.push(reply) }
    );

    expect(replies).toEqual(["It is sunny."]);
  });

  test("accepts an empty terminal done reply", async () => {
    await expect(
      readStreamEvents(
        streamFromChunks(['data: {"type":"done","reply":""}\n\n']),
        { onChunk: () => {} }
      )
    ).resolves.toBe("");
  });

  test("throws a helpful error when only keepalive comments arrive", async () => {
    await expect(
      readStreamEvents(streamFromChunks([": ping\n\n", ": ping\n\n"]), {
        onChunk: () => {},
      })
    ).rejects.toThrow("Only server keepalive events were received");
  });

  test("times out while a reader is waiting for the first chunk", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start() {},
    });

    await expect(
      readStreamEvents(stream, { onChunk: () => {} }, undefined, 10)
    ).rejects.toThrow("Chat stream timed out after 0s waiting for the model.");
  });

  test("dispatches tool_input_delta events", async () => {
    const deltas: Array<{
      toolCallId: string;
      delta: string;
      accumulatedArguments?: string;
    }> = [];

    await readStreamEvents(
      streamFromChunks([
        'data: {"type":"tool_input_delta","toolCallId":"call_1","tool":"write_file","delta":"{\\"path\\"","accumulatedArguments":"{\\"path\\""}\n\n',
        'data: {"type":"done","reply":"ok"}\n\n',
      ]),
      {
        onChunk: () => {},
        onToolInputDelta: (event) => {
          deltas.push({
            accumulatedArguments: event.accumulatedArguments,
            delta: event.delta,
            toolCallId: event.toolCallId,
          });
        },
      }
    );

    expect(deltas).toEqual([
      {
        accumulatedArguments: '{"path"',
        delta: '{"path"',
        toolCallId: "call_1",
      },
    ]);
  });

  test("dispatches provider_retry events", async () => {
    let retries = 0;

    await readStreamEvents(
      streamFromChunks([
        'data: {"type":"provider_retry"}\n\n',
        'data: {"type":"done","reply":"ok"}\n\n',
      ]),
      {
        onChunk: () => {},
        onProviderRetry: () => {
          retries += 1;
        },
      }
    );

    expect(retries).toBe(1);
  });

  test("dispatches sub_agent_activity events", async () => {
    const events: Array<{ parentToolCallId: string; label: string }> = [];

    await readStreamEvents(
      streamFromChunks([
        'data: {"type":"sub_agent_activity","parentToolCallId":"call_sa","label":"Reading SOUL.md"}\n\n',
        'data: {"type":"done","reply":"ok"}\n\n',
      ]),
      {
        onChunk: () => {},
        onSubAgentActivity: (event) => {
          events.push(event);
        },
      }
    );

    expect(events).toEqual([
      { label: "Reading SOUL.md", parentToolCallId: "call_sa" },
    ]);
  });

  test("dispatches contextUsage from done events", async () => {
    const usages: Array<{ usedTokens: number; source: string }> = [];

    await readStreamEvents(
      streamFromChunks([
        'data: {"type":"done","reply":"ok","contextUsage":{"usedTokens":1200,"usableContextTokens":180000,"contextWindow":200000,"source":"provider"}}\n\n',
      ]),
      {
        onChunk: () => {},
        onContextUsage: (usage) => {
          usages.push({ source: usage.source, usedTokens: usage.usedTokens });
        },
      }
    );

    expect(usages).toEqual([{ source: "provider", usedTokens: 1200 }]);
  });

  test("aborts an open stream without reporting a missing reply", async () => {
    const controller = new AbortController();
    const encoder = new TextEncoder();

    const stream = new ReadableStream<Uint8Array>({
      start(streamController) {
        streamController.enqueue(
          encoder.encode('data: {"type":"thinking","delta":"hmm"}\n\n')
        );
      },
    });

    const pending = readStreamEvents(
      stream,
      { onChunk: () => {} },
      controller.signal
    );

    await Promise.resolve();
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  test("leaves no unhandled rejection when the abort also errors the body", async () => {
    const controller = new AbortController();
    let unhandled = 0;

    const onUnhandled = () => {
      unhandled += 1;
    };

    // As fetch does: the abort errors the body, so cancel() rejects.
    const stream = new ReadableStream<Uint8Array>({
      start(streamController) {
        controller.signal.addEventListener("abort", () => {
          streamController.error(controller.signal.reason);
        });
      },
    });

    process.on("unhandledRejection", onUnhandled);

    try {
      const pending = readStreamEvents(
        stream,
        { onChunk: () => {} },
        controller.signal
      );

      controller.abort();

      await expect(pending).rejects.toMatchObject({ name: "AbortError" });
      await Bun.sleep(0);
      expect(unhandled).toBe(0);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  test("stops buffered events when a chunk callback aborts", async () => {
    const controller = new AbortController();
    const callbacks: string[] = [];

    const stream = streamFromChunks([
      [
        { delta: "first", type: "chunk" },
        { delta: "late", type: "chunk" },
        { input: {}, tool: "search", toolCallId: "call_1", type: "tool_start" },
        { type: "usage", usage: { inputTokens: 1, outputTokens: 1 } },
        { reply: "firstlate", type: "done" },
      ]
        .map((event) => `data: ${JSON.stringify(event)}\n\n`)
        .join(""),
    ]);

    await expect(
      readStreamEvents(
        stream,
        {
          onChunk: (delta) => {
            callbacks.push(delta);
            controller.abort();
          },
          onDone: () => callbacks.push("done"),
          onToolStart: () => callbacks.push("tool"),
          onUsage: () => callbacks.push("usage"),
        },
        controller.signal
      )
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(callbacks).toEqual(["first"]);
  });

  test("rejects when the done callback aborts before context usage", async () => {
    const controller = new AbortController();
    const callbacks: string[] = [];

    await expect(
      readStreamEvents(
        streamFromChunks([
          'data: {"type":"done","reply":"ok","contextUsage":{"usedTokens":1,"usableContextTokens":10,"contextWindow":20,"source":"provider"}}\n\n',
        ]),
        {
          onChunk: () => {},
          onContextUsage: () => callbacks.push("context usage"),
          onDone: () => {
            callbacks.push("done");
            controller.abort();
          },
        },
        controller.signal
      )
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(callbacks).toEqual(["done"]);
  });
});

test("agent-browser install stops buffered events after cancellation", async () => {
  const controller = new AbortController();
  const callbacks: string[] = [];

  await expect(
    readAgentBrowserInstallStream(
      streamFromChunks([
        'data: {"type":"progress","message":"first"}\n\ndata: {"type":"progress","message":"late"}\n\ndata: {"type":"done","status":{}}\n\n',
      ]),
      {
        onDone: () => callbacks.push("done"),
        onProgress: (message) => {
          callbacks.push(message);
          controller.abort();
        },
      },
      controller.signal
    )
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(callbacks).toEqual(["first"]);
});

test("terminal done callback does not authorize partial EOF, abort, or error streams", async () => {
  let done = 0;

  const handlers = {
    onChunk: () => {},
    onDone: () => {
      done += 1;
    },
  };

  expect(
    await readStreamEvents(
      streamFromChunks(['data: {"type":"chunk","delta":"partial"}\n\n']),
      handlers
    )
  ).toBe("partial");
  expect(done).toBe(0);
  await expect(
    readStreamEvents(
      streamFromChunks(['data: {"type":"error","error":"failed"}\n\n']),
      handlers
    )
  ).rejects.toThrow();
  expect(done).toBe(0);
  const controller = new AbortController();
  controller.abort();
  await expect(
    readStreamEvents(streamFromChunks([]), handlers, controller.signal)
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(done).toBe(0);
  await readStreamEvents(
    streamFromChunks(['data: {"type":"done","reply":"ok"}\n\n']),
    handlers
  );
  expect(done).toBe(1);
});

test("stopping a real response reports one abort and leaves no stray error", async () => {
  let stray = 0;

  const onStray = () => {
    stray += 1;
  };

  process.on("unhandledRejection", onStray);

  using server = Bun.serve({
    fetch: () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue('data: {"type":"chunk","delta":"hi"}\n\n');
          },
        })
      ),
    port: 0,
  });

  const controller = new AbortController();

  try {
    const response = await fetch(server.url, { signal: controller.signal });

    if (!response.body) {
      throw new Error("no body");
    }

    const reply = readStreamEvents(
      response.body,
      { onChunk: () => controller.abort() },
      controller.signal
    );

    await expect(reply).rejects.toMatchObject({ name: "AbortError" });
    await Bun.sleep(50);
    expect(stray).toBe(0);
  } finally {
    process.off("unhandledRejection", onStray);
  }
});
