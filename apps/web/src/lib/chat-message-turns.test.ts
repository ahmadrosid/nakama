import { describe, expect, test } from "bun:test";
import {
  formatLocalCitations,
  mergeFinishedWork,
  segmentAssistantTurn,
  toolGroupElapsedSeconds,
} from "@/components/chat/assistant-tool-group.shared";
import type { ChatListItem } from "./chat-history";
import { groupMessagesIntoTurns } from "./chat-message-turns";

test("numbers local file citations without changing web links or images", () => {
  expect(
    formatLocalCitations(
      "See [Paid Ads](wiki/paid-ads.md), [site](https://example.com), and ![logo](wiki/logo.png)."
    ).markdown
  ).toBe(
    "See Paid Ads (`wiki/paid-ads.md`), [site](https://example.com), and ![logo](wiki/logo.png)."
  );
  expect(
    formatLocalCitations(
      "[Paid Ads](wiki/paid-ads.md) and [Paid Ads](wiki/paid-ads.md)",
      "bob"
    )
  ).toEqual({
    citations: [
      {
        href: "#file-citation?citation=1&file=wiki%2Fpaid-ads.md&profile=bob",
        label: "Paid Ads",
        number: 1,
        path: "wiki/paid-ads.md",
      },
    ],
    markdown:
      "[1](#file-citation?citation=1&file=wiki%2Fpaid-ads.md&profile=bob) and [1](#file-citation?citation=1&file=wiki%2Fpaid-ads.md&profile=bob)",
  });
  expect(formatLocalCitations("[site](https://example.com)", "bob")).toEqual({
    citations: [],
    markdown: "[site](https://example.com)",
  });
});

function item(
  partial: Pick<ChatListItem, "id" | "role"> & Partial<ChatListItem>
): ChatListItem {
  return {
    content: "",
    ...partial,
  };
}

test("a finished turn shows its work as one group above the reply", () => {
  const segments = segmentAssistantTurn([
    item({ id: "t1", role: "tool", toolStatus: "done" }),
    item({ content: "Progress", id: "a1", role: "assistant" }),
    item({ id: "t2", role: "tool", toolStatus: "done" }),
    item({ content: "Final reply", id: "a2", role: "assistant" }),
  ]);

  const merged = mergeFinishedWork(segments);

  expect(
    merged.map((segment) =>
      segment.kind === "text"
        ? segment.message.id
        : segment.tools.map((tool) => tool.id)
    )
  ).toEqual([["t1", "t2"], "a1", "a2"]);

  // A running turn keeps the order of events.
  const running = segmentAssistantTurn(
    [
      item({ id: "t1", role: "tool", toolStatus: "done" }),
      item({ content: "Reply", id: "a1", role: "assistant", streaming: true }),
    ],
    true
  );

  expect(mergeFinishedWork(running)).toBe(running);

  // No reply to merge around, so the order stays.
  const workOnly = segmentAssistantTurn([
    item({ id: "t1", role: "tool", toolStatus: "done" }),
  ]);

  expect(mergeFinishedWork(workOnly)).toBe(workOnly);
});

describe("groupMessagesIntoTurns", () => {
  test("keeps the latest work active between batches until the response ends", () => {
    const messages = [
      item({ id: "t1", role: "tool", toolStatus: "done" }),
      item({ content: "Progress", id: "a1", role: "assistant" }),
      item({ id: "t2", role: "tool", toolStatus: "done" }),
    ];

    expect(segmentAssistantTurn(messages, true)).toMatchObject([
      { kind: "work" },
      { kind: "text" },
      { active: true, kind: "work" },
    ]);
    expect(segmentAssistantTurn(messages, true)[0]).not.toHaveProperty(
      "active",
      true
    );
    messages.push(
      item({
        content: "Final reply",
        id: "a2",
        role: "assistant",
        streaming: true,
      })
    );
    expect(segmentAssistantTurn(messages, true)[2]).toHaveProperty(
      "active",
      true
    );
    expect(segmentAssistantTurn(messages, false)[2]).toHaveProperty(
      "active",
      false
    );
    // Cancellation must win even if the last tool event still says running.
    expect(
      segmentAssistantTurn(
        [item({ id: "cancelled", role: "tool", toolStatus: "running" })],
        false
      )[0]
    ).toHaveProperty("active", false);
  });
  test("tool duration survives reload and measures parallel tools as a span", () => {
    const tools = [
      item({
        id: "t1",
        role: "tool",
        toolCompletedAt: 9000,
        toolStartedAt: 1000,
        toolStatus: "done",
      }),
      item({
        id: "t2",
        role: "tool",
        toolCompletedAt: 6000,
        toolStartedAt: 2000,
        toolStatus: "done",
      }),
    ];

    expect(toolGroupElapsedSeconds(tools, 100_000)).toBe(8);
    expect(toolGroupElapsedSeconds(tools, 12_000, true)).toBe(11);
    expect(toolGroupElapsedSeconds(tools, 200_000)).toBe(8);
    expect(
      toolGroupElapsedSeconds([{ ...tools[0]!, toolStatus: "running" }], 12_000)
    ).toBe(11);
    expect(
      toolGroupElapsedSeconds(
        [
          item({
            createdAt: new Date().toISOString(),
            id: "old",
            role: "tool",
          }),
        ],
        100_000
      )
    ).toBeNull();
  });

  test("groups user, assistant+tools, user into three turns", () => {
    const messages: ChatListItem[] = [
      item({ content: "hi", id: "u1", role: "user" }),
      item({ id: "t1", role: "tool", tool: "bash", toolStatus: "done" }),
      item({ content: "done", id: "a1", role: "assistant" }),
      item({ content: "next", id: "u2", role: "user" }),
    ];

    const turns = groupMessagesIntoTurns(messages);

    expect(turns).toHaveLength(3);
    expect(turns[0]).toMatchObject({ kind: "user", message: { id: "u1" } });
    expect(turns[1]?.kind).toBe("assistant");

    if (turns[1]?.kind === "assistant") {
      expect(turns[1].messages.map(({ message }) => message.id)).toEqual([
        "t1",
        "a1",
      ]);
    }

    expect(turns[2]).toMatchObject({ kind: "user", message: { id: "u2" } });
  });

  test("keeps confirmed question answers in the assistant turn", () => {
    const answers = [
      { answer: "Deep green", prompt: "Which color?", questionId: "color" },
    ];

    const turns = groupMessagesIntoTurns([
      item({ content: "Choose a color", id: "u1", role: "user" }),
      item({
        id: "q1",
        role: "tool",
        tool: "ask_user_question",
        toolStatus: "done",
      }),
      item({
        content: "Answers\n\nQ: Which color?\nA: Deep green",
        id: "u2",
        questionnaireAnswers: answers,
        role: "user",
      }),
      item({ content: "Deep green it is.", id: "a1", role: "assistant" }),
    ]);

    expect(turns).toHaveLength(3);
    expect(turns[1]).toMatchObject({
      kind: "assistant",
      messages: [{ message: { id: "q1" } }],
      questionnaireAnswers: answers,
    });
    expect(turns[2]).toMatchObject({
      kind: "assistant",
      messages: [{ message: { id: "a1" } }],
    });
  });

  test("merges successive tool batches and trailing reasoning", () => {
    const tools = [3, 4, 6].flatMap((count, group) =>
      Array.from({ length: count }, (_, index) =>
        item({
          id: `${group}-${index}`,
          role: "tool",
          toolGroupId: `g${group}`,
        })
      )
    );

    const segments = segmentAssistantTurn([
      ...tools,
      item({ id: "thinking", role: "assistant", thinking: "Next step" }),
    ]);

    expect(segments).toHaveLength(1);
    expect(segments[0]).toMatchObject({
      groupId: "0-0",
      thinking: { thinking: "Next step" },
      tools,
    });
  });

  test("preserves reasoning and a stable group as work streams", () => {
    const first = item({
      id: "a1",
      role: "assistant",
      thinking: "First step",
      thinkingStreaming: true,
    });

    const tool = item({ id: "t1", role: "tool", toolGroupId: "g1" });
    const duringTool = segmentAssistantTurn([first, tool]);
    expect(duringTool[0]).toMatchObject({
      groupId: "a1",
      thinking: { thinkingStreaming: false },
    });

    const segments = segmentAssistantTurn([
      first,
      tool,
      item({
        id: "a2",
        role: "assistant",
        thinking: "Second step",
        thinkingStreaming: true,
      }),
    ]);

    expect(segments).toHaveLength(1);
    expect(segments[0]).toMatchObject({
      groupId: "a1",
      thinking: {
        thinking: "First step\n\nSecond step",
        thinkingStreaming: true,
      },
    });
    expect(first.thinkingStreaming).toBe(true);
  });

  test("visible text separates work even when tool group IDs match", () => {
    const segments = segmentAssistantTurn([
      item({ id: "t1", role: "tool", toolGroupId: "g1" }),
      item({
        content: "Progress update",
        id: "a1",
        role: "assistant",
        thinking: "Reviewing results",
      }),
      item({ id: "t2", role: "tool", toolGroupId: "g1" }),
      item({ content: "Done", id: "a2", role: "assistant" }),
    ]);

    expect(segments.map((segment) => segment.kind)).toEqual([
      "work",
      "text",
      "work",
      "text",
    ]);
    expect(segments[0]).toMatchObject({
      thinking: { thinking: "Reviewing results" },
      tools: [{ id: "t1" }],
    });
    expect(segments[1]).toMatchObject({
      message: { content: "Progress update" },
    });
    expect(segments[2]).toMatchObject({
      groupId: "t2",
      tools: [{ id: "t2" }],
    });
  });
});

describe("segmentAssistantTurn tool URL copies", () => {
  const signed = `https://media.example.com/v2/image/id:abc?exp=1&fallback=${"a1b2".repeat(30)}4b2e830&sig=xyz`;
  const broken = signed.replace("4b2e830", "2e830");

  function textOf(content: string, tool: Partial<ChatListItem>) {
    const [, text] = segmentAssistantTurn([
      item({ ...tool, id: "t1", role: "tool", toolStatus: "done" }),
      item({ content, id: "a1", role: "assistant" }),
    ]);

    return text?.kind === "text" ? text.message.content : null;
  }

  test("uses the tool URL when the reply copied it with a few wrong characters", () => {
    expect(
      textOf(`![poster](${broken})`, {
        toolResult: { pages: [{ url: signed }] },
      })
    ).toBe(`![poster](${signed})`);
  });

  test("keeps URLs that match no tool URL", () => {
    const other = signed.replace("media.example.com", "cdn.example.org");

    expect(textOf(`![poster](${other})`, { toolResult: { url: signed } })).toBe(
      `![poster](${other})`
    );
    expect(
      textOf("[a](https://a.com/x?p=2)", {
        toolResult: "https://a.com/x?p=1",
      })
    ).toBe("[a](https://a.com/x?p=2)");
  });
});
