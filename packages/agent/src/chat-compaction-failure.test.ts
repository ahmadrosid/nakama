import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type {
  ChatCompletionResult,
  ChatMessage,
  GenerateChatInput,
  ProviderClient,
} from "@nakama/core";
import { createAgentChatSession } from "./index";

// 40,000 tokens with 8,000 reserved: compaction starts at 32,000.
const compaction = { contextWindow: 40_000, maxOutputTokens: 8000 };

const TOKENS_PER_TURN = 8000;

function historyOf(turns: number): ChatMessage[] {
  return Array.from({ length: turns }, (_, index): ChatMessage[] => [
    {
      content: `${index}${"x".repeat(TOKENS_PER_TURN * 4)}`,
      role: "user",
    },
    { content: `answer ${index}`, role: "assistant" },
  ]).flat();
}

function reply(content: string): ChatCompletionResult {
  return {
    assistantMessage: { content, role: "assistant" },
    content,
    toolCalls: [],
  };
}

/** The summary call is the only one that uses generateChat in a stream turn. */
function createProvider(summarize: () => ChatCompletionResult) {
  const turnInputs: GenerateChatInput[] = [];
  let summaryCalls = 0;

  const provider: ProviderClient = {
    async generateChat() {
      summaryCalls += 1;

      return summarize();
    },
    async generateText() {
      return { content: "unused" };
    },
    name: "openai",
    async streamChat(input, handlers) {
      turnInputs.push({ ...input, messages: [...input.messages] });
      handlers.onChunk("reply");

      return reply("reply");
    },
  };

  return { getSummaryCalls: () => summaryCalls, provider, turnInputs };
}

function createSession(provider: ProviderClient, turns: number) {
  const initialHistory = historyOf(turns);

  const session = createAgentChatSession(
    { provider },
    { compaction, enableToolLoop: false, initialHistory }
  );

  return { initialHistory, session };
}

const summaryFailures = [
  {
    name: "failed",
    summarize: (): ChatCompletionResult => {
      throw new Error("summary call failed");
    },
  },
  { name: "empty", summarize: () => reply(" \n ") },
];

describe("chat compaction failure", () => {
  let warn: ReturnType<typeof spyOn>;

  beforeEach(() => {
    warn = spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    warn.mockRestore();
  });

  for (const { name, summarize } of summaryFailures) {
    test(`a ${name} summary keeps the history and the turn continues`, async () => {
      const { getSummaryCalls, provider, turnInputs } =
        createProvider(summarize);

      const { initialHistory, session } = createSession(provider, 4);

      const answer = await session.sendStream("next", {
        onChunk: () => undefined,
      });

      const sent: ChatMessage[] = [
        ...initialHistory,
        { content: "next", role: "user" },
      ];

      expect(answer).toBe("reply");
      expect(getSummaryCalls()).toBe(1);
      expect(turnInputs).toHaveLength(1);
      expect(turnInputs[0]?.messages).toEqual(sent);
      expect(session.getHistory()).toEqual([
        ...sent,
        { content: "reply", role: "assistant" },
      ]);
      expect(session.getHistoryRevision()).toBe(0);
      expect(warn).toHaveBeenCalledTimes(1);
    });

    test(`a ${name} summary stops a turn that does not fit, and keeps the chat`, async () => {
      const { provider, turnInputs } = createProvider(summarize);
      const { initialHistory, session } = createSession(provider, 6);

      await expect(
        session.sendStream("next", { onChunk: () => undefined })
      ).rejects.toMatchObject({ name: "NakamaApiError", status: 502 });

      expect(turnInputs).toHaveLength(0);
      expect(session.getHistory()).toEqual([
        ...initialHistory,
        { content: "next", role: "user" },
      ]);
    });

    test(`a manual compact with a ${name} summary reports the error`, async () => {
      const { provider } = createProvider(summarize);
      const { initialHistory, session } = createSession(provider, 4);

      await expect(session.compact({ force: true })).rejects.toThrow();
      expect(session.getHistory()).toEqual(initialHistory);
    });
  }

  for (const { compactAtPercent, summaries } of [
    { compactAtPercent: undefined, summaries: 0 },
    { compactAtPercent: 100, summaries: 0 },
    { compactAtPercent: 50, summaries: 1 },
  ]) {
    test(`a chat at 60% of the window with the limit at ${compactAtPercent ?? "default"}`, async () => {
      const { getSummaryCalls, provider } = createProvider(() =>
        reply("summary")
      );

      const session = createAgentChatSession(
        { provider },
        {
          compaction: { ...compaction, compactAtPercent },
          enableToolLoop: false,
          initialHistory: historyOf(3),
        }
      );

      await session.sendStream("next", { onChunk: () => undefined });
      expect(getSummaryCalls()).toBe(summaries);
    });
  }

  test("a limit of 100% still leaves room for the reply", async () => {
    const { getSummaryCalls, provider } = createProvider(() =>
      reply("summary")
    );

    const session = createAgentChatSession(
      { provider },
      {
        compaction: { ...compaction, compactAtPercent: 100 },
        enableToolLoop: false,
        initialHistory: historyOf(4),
      }
    );

    await session.sendStream("next", { onChunk: () => undefined });
    expect(getSummaryCalls()).toBe(1);
  });

  test("a system prompt over an early limit does not cause a summary on each message", async () => {
    const { getSummaryCalls, provider } = createProvider(() =>
      reply("summary")
    );

    const session = createAgentChatSession(
      { provider },
      {
        compaction: { ...compaction, compactAtPercent: 50 },
        enableToolLoop: false,
        systemPrompt: "x".repeat(21_000 * 4),
      }
    );

    for (const message of ["one", "two", "three", "four"]) {
      await session.sendStream(message, { onChunk: () => undefined });
    }

    expect(getSummaryCalls()).toBe(0);
  });

  test("an early limit does not remove tool outputs before the chat reaches it", async () => {
    const { provider, turnInputs } = createProvider(() => reply("summary"));

    // 13 outputs of 5,000 tokens: 65,000 of the 100,000 token limit.
    const initialHistory: ChatMessage[] = [
      { content: "read the files", role: "user" },
      ...Array.from({ length: 13 }, (_, index): ChatMessage[] => [
        {
          content: "",
          role: "assistant",
          toolCalls: [{ arguments: {}, id: `call-${index}`, name: "read" }],
        },
        {
          content: "x".repeat(5000 * 4),
          name: "read",
          role: "tool",
          toolCallId: `call-${index}`,
        },
      ]).flat(),
      { content: "done", role: "assistant" },
      { content: "thanks", role: "user" },
      { content: "welcome", role: "assistant" },
    ];

    const session = createAgentChatSession(
      { provider },
      {
        compaction: {
          compactAtPercent: 50,
          contextWindow: 200_000,
          maxOutputTokens: 20_000,
        },
        enableToolLoop: false,
        initialHistory,
      }
    );

    await session.sendStream("next", { onChunk: () => undefined });

    expect(turnInputs[0]?.messages).toEqual([
      ...initialHistory,
      { content: "next", role: "user" },
    ]);
  });

  test("a failed archive keeps the history and the turn continues", async () => {
    const { provider, turnInputs } = createProvider(() => reply("summary"));
    const initialHistory = historyOf(4);

    const session = createAgentChatSession(
      { provider },
      {
        archiveHistory: () => Promise.reject(new Error("disk full")),
        compaction,
        enableToolLoop: false,
        initialHistory,
      }
    );

    await session.sendStream("next", { onChunk: () => undefined });

    expect(turnInputs[0]?.messages).toEqual([
      ...initialHistory,
      { content: "next", role: "user" },
    ]);
  });

  test("Stop during a failing summary cancels the turn", async () => {
    const controller = new AbortController();

    const { provider, turnInputs } = createProvider(() => {
      controller.abort();
      throw new Error("summary call failed");
    });

    const { session } = createSession(provider, 4);

    await expect(
      session.sendStream(
        "next",
        { onChunk: () => undefined },
        { signal: controller.signal }
      )
    ).rejects.toMatchObject({ name: "AbortError" });

    expect(turnInputs).toHaveLength(0);
  });

  test("clearing the chat during a failing summary does not send the turn", async () => {
    const failure = new Error("summary call failed");

    const { provider, turnInputs } = createProvider(() => {
      session.clear();
      throw failure;
    });

    const { session } = createSession(provider, 4);

    await expect(
      session.sendStream("next", { onChunk: () => undefined })
    ).rejects.toBe(failure);

    expect(turnInputs).toHaveLength(0);
    expect(session.getHistory()).toEqual([]);
  });
});
