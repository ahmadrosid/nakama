import { describe, expect, mock, test } from "bun:test";
import type {
  ChatCompletionResult,
  GenerateChatInput,
  ProviderClient,
} from "@nakama/core";
import {
  MODEL_CONNECTION_CLOSED_MESSAGE,
  NakamaApiError,
  ProviderStreamInterruptedError,
} from "@nakama/core";
import { createAgentChatSession } from "./index";

function createFlakyProvider(failures: Error[], replies: string[]) {
  let callIndex = 0;
  let replyIndex = 0;

  const respond = (): ChatCompletionResult => {
    const failure = failures[callIndex];

    if (failure) {
      callIndex += 1;
      throw failure;
    }

    const content = replies[replyIndex] ?? "Unexpected extra reply";
    replyIndex += 1;
    callIndex += 1;

    return {
      assistantMessage: { content, role: "assistant" },
      content,
      toolCalls: [],
    };
  };

  return {
    getCallCount: () => callIndex,
    provider: {
      generateChat(_input: GenerateChatInput) {
        return Promise.resolve(respond());
      },
      generateText() {
        return Promise.resolve({ content: "{}" });
      },
      name: "openai",
      streamChat(_input: GenerateChatInput, handlers) {
        const result = respond();

        if (result.content) {
          handlers.onChunk(result.content);
        }

        return Promise.resolve(result);
      },
    } satisfies ProviderClient,
  };
}

describe("agent chat provider retry", () => {
  test("retries a transient provider HTTP failure once and the turn succeeds", async () => {
    const { provider, getCallCount } = createFlakyProvider(
      [
        new NakamaApiError(
          "OpenAI request failed (429): rate limit exceeded",
          502
        ),
      ],
      ["Recovered"]
    );

    const session = createAgentChatSession({ provider });
    let reply = "";

    await session.sendStream("Hello", {
      onChunk(chunk) {
        reply += chunk;
      },
    });

    expect(reply).toBe("Recovered");
    expect(getCallCount()).toBe(2);
    expect(session.getHistory()).toEqual([
      { content: "Hello", role: "user" },
      { content: "Recovered", role: "assistant" },
    ]);
  });

  test("fails the turn when the provider fails again after the retry", async () => {
    const { provider, getCallCount } = createFlakyProvider(
      [
        new NakamaApiError("OpenAI request failed (503): unavailable", 502),
        new NakamaApiError("OpenAI request failed (503): unavailable", 502),
      ],
      []
    );

    const session = createAgentChatSession({ provider });

    await expect(
      session.sendStream("Hello", { onChunk() {} })
    ).rejects.toBeInstanceOf(NakamaApiError);
    expect(getCallCount()).toBe(2);
  });

  test("does not retry client-status provider errors", async () => {
    const { provider, getCallCount } = createFlakyProvider(
      [new NakamaApiError("OpenAI request failed (401): invalid api key", 400)],
      []
    );

    const session = createAgentChatSession({ provider });

    await expect(
      session.sendStream("Hello", { onChunk() {} })
    ).rejects.toBeInstanceOf(NakamaApiError);
    expect(getCallCount()).toBe(1);
  });

  test("retries a connection failure once and the turn succeeds", async () => {
    const { provider, getCallCount } = createFlakyProvider(
      [
        new TypeError(
          "Unable to connect. Is the computer able to access the url?"
        ),
      ],
      ["Recovered"]
    );

    const session = createAgentChatSession({ provider });
    let reply = "";

    await session.sendStream("Hello", {
      onChunk(chunk) {
        reply += chunk;
      },
    });

    expect(reply).toBe("Recovered");
    expect(getCallCount()).toBe(2);
  });

  test("fails the turn after a second connection failure", async () => {
    const { provider, getCallCount } = createFlakyProvider(
      [
        new TypeError(
          "Unable to connect. Is the computer able to access the url?"
        ),
        new TypeError(
          "Unable to connect. Is the computer able to access the url?"
        ),
      ],
      []
    );

    const session = createAgentChatSession({ provider });

    const failure = session.sendStream("Hello", { onChunk() {} });

    await expect(failure).rejects.toBeInstanceOf(
      ProviderStreamInterruptedError
    );
    await expect(failure).rejects.toMatchObject({
      message: MODEL_CONNECTION_CLOSED_MESSAGE,
    });
    expect(getCallCount()).toBe(2);
  });

  test("does not retry a second mid-stream interruption", async () => {
    const { provider, getCallCount } = createFlakyProvider(
      [
        new ProviderStreamInterruptedError("stream closed mid-reply"),
        new ProviderStreamInterruptedError("stream closed mid-reply"),
      ],
      []
    );

    const session = createAgentChatSession({ provider });

    await expect(
      session.sendStream("Hello", { onChunk() {} })
    ).rejects.toMatchObject({ message: MODEL_CONNECTION_CLOSED_MESSAGE });
    expect(getCallCount()).toBe(2);
  });

  test("a second dropped socket fails with plain words, not the fetch text", async () => {
    const dropped = () =>
      Object.assign(
        new TypeError(
          "The socket connection was closed unexpectedly. For more information, pass `verbose: true` in the second argument to fetch()"
        ),
        { code: "ECONNRESET" }
      );

    const { provider } = createFlakyProvider([dropped(), dropped()], []);
    const session = createAgentChatSession({ provider });
    const failure = session.sendStream("Hello", { onChunk() {} });

    await expect(failure).rejects.toMatchObject({
      message: MODEL_CONNECTION_CLOSED_MESSAGE,
    });
  });

  test("keeps the raw socket error on the cause chain after a mid-stream drop", async () => {
    const provider: ProviderClient = {
      generateChat() {
        throw new Error("streamChat only in this test");
      },
      generateText() {
        return Promise.resolve({ content: "{}" });
      },
      name: "openai",
      streamChat(_input: GenerateChatInput, handlers) {
        handlers.onChunk("partial ");
        throw Object.assign(
          new TypeError("The socket connection was closed unexpectedly. RAW"),
          { code: "ECONNRESET" }
        );
      },
    };

    const session = createAgentChatSession({ provider });
    let caught: Error | null = null;

    try {
      await session.sendStream("Hello", { onChunk() {} });
    } catch (error) {
      caught = error instanceof Error ? error : null;
    }

    expect(caught).toMatchObject({ message: MODEL_CONNECTION_CLOSED_MESSAGE });

    const messages: string[] = [];
    let current: unknown = caught;

    while (current instanceof Error) {
      messages.push(current.message);
      current = current.cause;
    }

    expect(messages.at(-1)).toBe(
      "The socket connection was closed unexpectedly. RAW"
    );
  });

  test("retries a connection reset named by code once and succeeds", async () => {
    const reset = () =>
      Object.assign(new TypeError("socket hang up"), {
        code: "ECONNRESET",
      });

    const { provider, getCallCount } = createFlakyProvider(
      [reset()],
      ["Recovered"]
    );

    const session = createAgentChatSession({ provider });
    let reply = "";

    await session.sendStream("Hello", {
      onChunk(chunk) {
        reply += chunk;
      },
    });

    expect(reply).toBe("Recovered");
    expect(getCallCount()).toBe(2);
  });

  test("keeps the partial reply when a reset lands mid-stream", async () => {
    let callIndex = 0;

    const provider: ProviderClient = {
      generateChat() {
        throw new Error("streamChat only in this test");
      },
      generateText() {
        return Promise.resolve({ content: "{}" });
      },
      name: "openai",
      streamChat(_input: GenerateChatInput, handlers) {
        callIndex += 1;

        if (callIndex === 1) {
          handlers.onChunk("Partial");
          throw Object.assign(new TypeError("socket hang up"), {
            code: "ECONNRESET",
          });
        }

        handlers.onChunk(" world");

        return Promise.resolve({
          assistantMessage: { content: " world", role: "assistant" },
          content: " world",
          toolCalls: [],
        });
      },
    };

    const session = createAgentChatSession({ provider });
    let reply = "";

    await session.sendStream("Hello", {
      onChunk(chunk) {
        reply += chunk;
      },
    });

    expect(reply).toBe("Partial world");
    expect(callIndex).toBe(2);
    expect(session.getHistory()).toEqual([
      { content: "Hello", role: "user" },
      { content: "Partial", role: "assistant" },
      { content: " world", role: "assistant" },
    ]);
  });

  test("closes the open tool step when a reset lands after its input", async () => {
    let callIndex = 0;

    const toolCall = {
      arguments: { message: "hi" },
      id: "call_1",
      name: "slow",
    };

    const ended: Array<{ result: { error?: string }; toolCallId: string }> = [];

    const provider: ProviderClient = {
      generateChat() {
        throw new Error("streamChat only in this test");
      },
      generateText() {
        return Promise.resolve({ content: "{}" });
      },
      name: "openai",
      streamChat(_input: GenerateChatInput, handlers) {
        callIndex += 1;

        if (callIndex === 1) {
          handlers.onToolInputDelta({ tool: toolCall, toolCallId: "call_1" });
          throw Object.assign(new TypeError("socket hang up"), {
            code: "ECONNRESET",
          });
        }

        handlers.onChunk("Done");

        return Promise.resolve({
          assistantMessage: { content: "Done", role: "assistant" },
          content: "Done",
          toolCalls: [],
        });
      },
    };

    const session = createAgentChatSession({ provider });
    let reply = "";

    await session.sendStream("Hello", {
      onChunk(chunk) {
        reply += chunk;
      },
      onToolEnd(event) {
        ended.push({ result: event.result, toolCallId: event.toolCallId });
      },
    });

    expect(reply).toBe("Done");
    expect(callIndex).toBe(2);
    expect(ended).toHaveLength(1);
    expect(ended[0]?.toolCallId).toBe("call_1");
    expect(ended[0]?.result).toMatchObject({ error: expect.any(String) });
    expect(session.getHistory()).toEqual([
      { content: "Hello", role: "user" },
      { content: "Done", role: "assistant" },
    ]);
  });

  async function failThenResend(resend: string) {
    const rateLimited = new NakamaApiError(
      "OpenRouter request failed (429): Provider returned error",
      502
    );

    const { provider } = createFlakyProvider(
      [rateLimited, rateLimited],
      ["Recovered"]
    );

    const session = createAgentChatSession({ provider });

    await expect(
      session.sendStream("Hello", { onChunk() {} })
    ).rejects.toBeInstanceOf(NakamaApiError);
    await session.sendStream(resend, { onChunk() {} });

    return session.getHistory();
  }

  test("a resend of the same failed prompt reuses it instead of adding a copy", async () => {
    expect(await failThenResend("Hello")).toEqual([
      { content: "Hello", role: "user" },
      { content: "Recovered", role: "assistant" },
    ]);
  });

  test("a text resend of a failed prompt with a file reuses the prompt and its file", async () => {
    const rateLimited = new NakamaApiError(
      "OpenRouter request failed (429): Provider returned error",
      502
    );

    const { provider } = createFlakyProvider(
      [rateLimited, rateLimited],
      ["Recovered"]
    );

    const session = createAgentChatSession({ provider });

    const documents = [
      {
        data: Buffer.from("notes").toString("base64"),
        filename: "notes.txt",
        mediaType: "text/plain",
      },
    ];

    await expect(
      session.sendStream({ documents, message: "Read this" }, { onChunk() {} })
    ).rejects.toBeInstanceOf(NakamaApiError);
    await session.sendStream("Read this", { onChunk() {} });

    expect(session.getHistory()).toEqual([
      {
        content: [
          { text: "Read this", type: "text" },
          { ...documents[0]!, type: "document" },
        ],
        role: "user",
      },
      { content: "Recovered", role: "assistant" },
    ]);
  });

  test("attachment-only Retry only reuses the requested unanswered prompt", async () => {
    const rateLimited = new NakamaApiError(
      "OpenRouter request failed (429): Provider returned error",
      502
    );

    const { provider } = createFlakyProvider(
      [rateLimited, rateLimited],
      ["Recovered"]
    );

    const session = createAgentChatSession({ provider });

    const documents = [
      {
        data: Buffer.from("notes").toString("base64"),
        filename: "notes.txt",
        mediaType: "text/plain",
      },
    ];

    await expect(
      session.sendStream(
        { documents, message: "", promptId: "saved-prompt" },
        { onChunk() {} }
      )
    ).rejects.toBeInstanceOf(NakamaApiError);

    await expect(
      session.sendStream(
        { message: "", retryPromptId: "other-prompt" },
        { onChunk() {} }
      )
    ).rejects.toMatchObject({ status: 409 });
    await session.sendStream(
      { message: "", retryPromptId: "saved-prompt" },
      { onChunk() {} }
    );
    await expect(
      session.sendStream(
        { message: "", retryPromptId: "saved-prompt" },
        { onChunk() {} }
      )
    ).rejects.toMatchObject({ status: 409 });

    expect(session.getHistory()).toEqual([
      {
        content: [{ ...documents[0]!, type: "document" }],
        promptId: "saved-prompt",
        role: "user",
      },
      { content: "Recovered", role: "assistant" },
    ]);
  });

  test("an aborted prompt cannot start a turn after preprocessing finishes", async () => {
    const { provider } = createFlakyProvider([], ["New reply"]);
    const preprocessed = Promise.withResolvers<string>();
    const controller = new AbortController();
    const onUserMessage = mock(async () => undefined);

    const session = createAgentChatSession(
      { provider },
      {
        preprocessUserContent: (content) =>
          content === "Old prompt"
            ? preprocessed.promise
            : Promise.resolve(content),
      }
    );

    const aborted = session.sendStream(
      "Old prompt",
      { onChunk() {} },
      {
        onUserMessage,
        signal: controller.signal,
      }
    );

    controller.abort();

    await session.sendStream("New prompt", { onChunk() {} });
    preprocessed.resolve("Old prompt");

    await expect(aborted).rejects.toMatchObject({ name: "AbortError" });
    expect(onUserMessage).not.toHaveBeenCalled();
    expect(session.getHistory()).toEqual([
      { content: "New prompt", role: "user" },
      { content: "New reply", role: "assistant" },
    ]);
  });

  test("a resend checks for the unanswered prompt after preprocessing", async () => {
    const rateLimited = new NakamaApiError(
      "OpenRouter request failed (429): Provider returned error",
      502
    );

    const { provider } = createFlakyProvider(
      [rateLimited, rateLimited],
      ["First", "Second"]
    );

    const gates: PromiseWithResolvers<void>[] = [];

    const session = createAgentChatSession(
      { provider },
      {
        preprocessUserContent: async (content) => {
          const gate = Promise.withResolvers<void>();
          gates.push(gate);
          await gate.promise;

          return content;
        },
      }
    );

    const failed = session.sendStream("Hello", { onChunk() {} });
    gates[0]!.resolve();
    await expect(failed).rejects.toBeInstanceOf(NakamaApiError);

    const first = session.sendStream("Hello", { onChunk() {} });
    const second = session.sendStream("Hello", { onChunk() {} });
    gates[1]!.resolve();
    await first;
    gates[2]!.resolve();
    await second;

    expect(session.getHistory()).toEqual([
      { content: "Hello", role: "user" },
      { content: "First", role: "assistant" },
      { content: "Hello", role: "user" },
      { content: "Second", role: "assistant" },
    ]);
  });

  test("a different prompt after a failed turn still adds a new message", async () => {
    expect(await failThenResend("Hi again")).toEqual([
      { content: "Hello", role: "user" },
      { content: "Hi again", role: "user" },
      { content: "Recovered", role: "assistant" },
    ]);
  });
});
