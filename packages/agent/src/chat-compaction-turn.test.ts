import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type {
  ChatCompletionResult,
  ChatMessage,
  GenerateChatInput,
  ProviderClient,
  ToolDefinition,
} from "@nakama/core";
import { z } from "zod";
import type { AgentChatSessionOptions } from "./chat";
import { createAgentChatSession } from "./index";

// 40,000 tokens with 8,000 reserved: compaction starts at 32,000.
const compaction = { contextWindow: 40_000, maxOutputTokens: 8000 };

const readInput = z.object({ id: z.string(), round: z.number() });

/** Text of about this many tokens, at the estimate of 4 characters each. */
const textOf = (tokens: number) => "x".repeat(tokens * 4);

function reply(
  content: string,
  toolCalls: ChatCompletionResult["toolCalls"] = []
): ChatCompletionResult {
  return {
    assistantMessage: toolCalls.length
      ? { content, role: "assistant", toolCalls }
      : { content, role: "assistant" },
    content,
    toolCalls,
  };
}

/**
 * Asks for one batch of tool calls per round, then answers. `resultTokens[i]`
 * is the size of each result in round i. The summary call is the only one that
 * uses generateChat in a stream turn.
 */
function createToolTurn(options: {
  callsPerRound?: number;
  failAtRequest?: number;
  options?: AgentChatSessionOptions;
  resultTokens: number[];
  summarize?: (input: GenerateChatInput) => ChatCompletionResult;
  /** This round asks for a tool, but its long reply is cut off. */
  truncatedRound?: { round: number; tokens: number };
}) {
  const { callsPerRound = 1, resultTokens } = options;
  const requests: ChatMessage[][] = [];
  const summaryInputs: GenerateChatInput[] = [];
  const ranCalls: string[] = [];

  const provider: ProviderClient = {
    async generateChat(input) {
      summaryInputs.push(input);

      return options.summarize?.(input) ?? reply("SUMMARY");
    },
    async generateText() {
      return { content: "unused" };
    },
    name: "openai",
    async streamChat(input) {
      const round = requests.length;

      if (round === options.failAtRequest) {
        throw new Error("provider failed");
      }

      requests.push([...input.messages]);

      if (round === options.truncatedRound?.round) {
        return {
          ...reply(textOf(options.truncatedRound.tokens), [
            { arguments: {}, id: `${round}-cut`, name: "read" },
          ]),
          truncated: true,
        };
      }

      return round < resultTokens.length
        ? reply(
            `step ${round}`,
            Array.from({ length: callsPerRound }, (_, index) => ({
              arguments: { id: `${round}-${index}`, round },
              id: `${round}-${index}`,
              name: "read",
            }))
          )
        : reply("done");
    },
  };

  const tool: ToolDefinition = {
    description: "Reads",
    name: "read",
    parallelSafe: true,
    parameters: { properties: {}, type: "object" },
    run(input) {
      const { id, round } = readInput.parse(input);
      ranCalls.push(id);

      return Promise.resolve(`${id}:${textOf(resultTokens[round] ?? 0)}`);
    },
  };

  const session = createAgentChatSession(
    { provider },
    { compaction, tools: [tool], ...options.options }
  );

  return { ranCalls, requests, session, summaryInputs };
}

const stream = { onChunk: () => undefined };

/** Each tool call is followed by exactly its own results. */
function expectPairedToolCalls(messages: readonly ChatMessage[]): void {
  for (const [index, message] of messages.entries()) {
    const calls =
      message.role === "assistant"
        ? (message.toolCalls ?? []).map((call) => call.id)
        : [];

    const results: string[] = [];

    for (const next of messages.slice(index + 1)) {
      if (next.role !== "tool") {
        break;
      }

      results.push(next.toolCallId);
    }

    if (message.role !== "tool") {
      expect(results).toEqual(calls);
    }
  }
}

describe("chat compaction during a turn", () => {
  let info: ReturnType<typeof spyOn>;
  let warn: ReturnType<typeof spyOn>;

  beforeEach(() => {
    info = spyOn(console, "info").mockImplementation(() => undefined);
    warn = spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    info.mockRestore();
    warn.mockRestore();
  });

  test("compacts between tool rounds and finishes the same turn", async () => {
    const archived: ChatMessage[][] = [];

    const { ranCalls, requests, session, summaryInputs } = createToolTurn({
      callsPerRound: 2,
      options: {
        archiveHistory: (history) => {
          archived.push([...history]);

          return Promise.resolve("archived");
        },
      },
      resultTokens: [4000, 3500, 9000, 100],
    });

    expect(await session.sendStream("THE GOAL", stream)).toBe("done");

    expect(summaryInputs).toHaveLength(1);
    expect(ranCalls).toEqual([
      "0-0",
      "0-1",
      "1-0",
      "1-1",
      "2-0",
      "2-1",
      "3-0",
      "3-1",
    ]);

    // The summary reads the whole finished work, not shortened copies of it.
    expect(
      summaryInputs[0]?.messages
        .filter((message) => message.role === "tool")
        .map((message) => message.content.length)
    ).toEqual([4000, 4000, 3500, 3500].map((tokens) => tokens * 4 + 6));

    const [summary, goal, step, ...results] = requests[3] ?? [];
    expect(summary).toMatchObject({ role: "assistant", summary: true });
    expect(summary?.content).toContain("SUMMARY");
    expect(goal).toEqual({ content: "THE GOAL", role: "user" });
    expect(step).toMatchObject({ content: "step 2", role: "assistant" });
    expect(results.map((message) => message.content.length)).toEqual(
      Array(2).fill(9000 * 4 + 6)
    );

    for (const request of requests) {
      expectPairedToolCalls(request);
    }

    expect(archived).toHaveLength(1);
    expect(archived[0]).toHaveLength(1 + 3 * 3);
    expect(session.getHistory().at(-1)?.content).toBe("done");
  });

  test("keeps the finished steps until the next message", async () => {
    const { requests, session } = createToolTurn({
      resultTokens: [15_000, 18_000, 100],
    });

    await session.sendStream("goal", stream);

    const turn = session.getHistory();
    expect(turn.filter(({ role }) => role === "tool")).toHaveLength(3);
    expect(turn.filter((message) => "summary" in message)).toHaveLength(1);
    expectPairedToolCalls(turn);

    await session.sendStream("next", stream);

    expect(requests.at(-1)?.map(({ role }) => role)).toEqual([
      "assistant",
      "user",
      "assistant",
      "tool",
      "assistant",
      "tool",
      "assistant",
      "user",
    ]);
    expect(session.getHistory().slice(0, -1)).toEqual(requests.at(-1) ?? []);
  });

  test("a provider failure after compaction leaves the message ready to retry", async () => {
    const { requests, session } = createToolTurn({
      failAtRequest: 2,
      resultTokens: [15_000, 18_000, 100],
    });

    await expect(session.sendStream("goal", stream)).rejects.toThrow();
    expect(requests).toHaveLength(2);
    expect(session.getHistory()).toEqual([{ content: "goal", role: "user" }]);
  });

  test("never shortens a result the model has not read yet", async () => {
    const { requests, session } = createToolTurn({
      resultTokens: [100, 35_000],
    });

    await session.sendStream("goal", stream);

    expect(requests[2]?.at(-1)?.content).toHaveLength(35_000 * 4 + 6);
  });

  test("can compact more than once in one turn", async () => {
    const { ranCalls, requests, session, summaryInputs } = createToolTurn({
      resultTokens: [15_000, 18_000, 15_000, 18_000, 100],
    });

    expect(await session.sendStream("goal", stream)).toBe("done");
    expect(summaryInputs).toHaveLength(3);
    expect(ranCalls).toEqual(["0-0", "1-0", "2-0", "3-0", "4-0"]);

    for (const request of requests) {
      expectPairedToolCalls(request);
      expect(
        request.filter(
          ({ role, content }) => role === "user" && content === "goal"
        )
      ).toHaveLength(1);
      expect(
        request.filter((message) => "summary" in message).length
      ).toBeLessThanOrEqual(1);
    }
  });

  test("a failed summary does not stop the turn or run again on each round", async () => {
    const { requests, session, summaryInputs } = createToolTurn({
      resultTokens: [15_000, 18_000, 100, 100, 100],
      summarize: () => {
        throw new Error("summary call failed");
      },
    });

    expect(await session.sendStream("goal", stream)).toBe("done");
    expect(summaryInputs).toHaveLength(1);
    expect(requests.at(-1)).toHaveLength(1 + 5 * 2);
  });

  test("a failed summary stops the turn when the next request cannot fit", async () => {
    const { requests, session, summaryInputs } = createToolTurn({
      resultTokens: [15_000, 18_000, 8000, 100],
      summarize: () => reply(""),
    });

    await expect(session.sendStream("goal", stream)).rejects.toMatchObject({
      name: "NakamaApiError",
      status: 502,
    });
    expect(summaryInputs).toHaveLength(2);
    expect(requests).toHaveLength(3);
    expect(session.getHistory()).toEqual([{ content: "goal", role: "user" }]);
  });

  test("a large user message does not pay for a summary on each round", async () => {
    const { requests, session, summaryInputs } = createToolTurn({
      resultTokens: Array(20).fill(100),
    });

    const goal = textOf(31_500);

    expect(await session.sendStream(goal, stream)).toBe("done");
    expect(requests).toHaveLength(21);
    expect(summaryInputs).toHaveLength(0);
  });

  test("a large user message still gets a summary when the steps are large", async () => {
    const { session, summaryInputs } = createToolTurn({
      resultTokens: [4000, 1000, 100],
    });

    expect(await session.sendStream(textOf(28_000), stream)).toBe("done");
    expect(summaryInputs).toHaveLength(1);
  });

  for (const { name, resultTokens, summaries } of [
    { name: "after a summary", resultTokens: [1000, 45_000], summaries: 1 },
    { name: "with nothing to summarize", resultTokens: [45_000], summaries: 0 },
  ]) {
    test(`does not send a request that cannot fit ${name}`, async () => {
      const { requests, session, summaryInputs } = createToolTurn({
        resultTokens,
      });

      await expect(session.sendStream("goal", stream)).rejects.toMatchObject({
        name: "NakamaApiError",
        status: 502,
      });
      expect(requests).toHaveLength(resultTokens.length);
      expect(summaryInputs).toHaveLength(summaries);
      expect(session.getHistory()).toEqual([{ content: "goal", role: "user" }]);
    });
  }

  test("a limit that the model already passed does not stop the turn", async () => {
    const { requests, session, summaryInputs } = createToolTurn({
      resultTokens: [100, 100, 100],
    });

    expect(await session.sendStream(textOf(41_000), stream)).toBe("done");
    expect(requests).toHaveLength(4);
    expect(summaryInputs).toHaveLength(0);
  });

  test("compacts after a round whose reply was cut off", async () => {
    const { requests, session, summaryInputs } = createToolTurn({
      resultTokens: [15_000, 0, 100],
      truncatedRound: { round: 1, tokens: 18_000 },
    });

    expect(await session.sendStream("goal", stream)).toBe("done");
    expect(summaryInputs).toHaveLength(1);
    expect(requests[2]?.map(({ role }) => role)).toEqual([
      "assistant",
      "user",
      "assistant",
      "tool",
    ]);

    for (const request of requests) {
      expectPairedToolCalls(request);
    }
  });

  test("Stop cancels the summary call and keeps the finished work", async () => {
    const controller = new AbortController();

    const { requests, session, summaryInputs } = createToolTurn({
      resultTokens: [15_000, 18_000, 100],
      summarize: (input) => {
        controller.abort();
        input.signal?.throwIfAborted();

        return reply("SUMMARY");
      },
    });

    await expect(
      session.sendStream("goal", stream, { signal: controller.signal })
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(summaryInputs).toHaveLength(1);
    expect(requests).toHaveLength(2);
    expect(session.getHistory()).toHaveLength(1 + 2 * 2);
    expectPairedToolCalls(session.getHistory());
  });

  test("the next message compacts one long finished turn", async () => {
    const { requests, session, summaryInputs } = createToolTurn({
      options: {
        initialHistory: [
          { content: `first ${textOf(33_000)}`, role: "user" },
          { content: "answer", role: "assistant" },
        ],
      },
      resultTokens: [],
    });

    await session.sendStream("next", stream);

    expect(summaryInputs).toHaveLength(1);
    expect(requests[0]).toEqual([
      expect.objectContaining({ role: "assistant", summary: true }),
      { content: "next", role: "user" },
    ]);
  });

  test("reports the size of the prompt before and after", async () => {
    const { session } = createToolTurn({
      options: {
        archiveHistory: () => Promise.resolve(textOf(500)),
        initialHistory: [
          { content: textOf(20_000), role: "user" },
          { content: "answer", role: "assistant" },
          { content: "next", role: "user" },
          { content: "answer", role: "assistant" },
        ],
      },
      resultTokens: [],
    });

    const before = session.getContextUsage()?.usedTokens;
    const result = await session.compact({ force: true });

    expect(result.tokensBefore).toBe(before);
    expect(result.tokensAfter).toBe(session.getContextUsage()?.usedTokens);
    // The archive note stays in the prompt, so it counts.
    expect(result.tokensAfter).toBeGreaterThan(500);
    expect(result.tokensAfter).toBeLessThan(20_000);
  });

  test("logs each automatic compaction once, and no turn without one", async () => {
    const { session, summaryInputs } = createToolTurn({
      options: { toolContext: { sessionId: "chat_1" } },
      resultTokens: [15_000, 18_000, 100],
    });

    await session.sendStream("goal", stream);

    expect(summaryInputs).toHaveLength(1);
    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0]?.[1]).toEqual({ sessionId: "chat_1" });

    const short = createToolTurn({ resultTokens: [100] });
    await short.session.sendStream("goal", stream);
    expect(info).toHaveBeenCalledTimes(1);
  });

  test("manual compact works on a chat with one long turn, once", async () => {
    const { session, summaryInputs } = createToolTurn({
      resultTokens: [100, 100],
    });

    await session.sendStream("goal", stream);

    expect((await session.compact({ force: true })).action).toBe("summarized");

    // Only the old summary is left to shrink.
    const again = await session.compact({ force: true });
    expect(again.action).toBe("none");
    expect(again.tokensAfter).toBe(again.tokensBefore);
    expect(summaryInputs).toHaveLength(1);
  });
});
