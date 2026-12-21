import { describe, expect, test } from "bun:test";
import { persistInlineAttachmentsInContent } from "@nakama/core/attachments/content";
import type { ChatMessage, SessionMessageMeta } from "@nakama/core/contract";
import { AGENT_CHANNELS } from "@nakama/core/contract";
import { extractTurnArtifacts } from "./chat-artifacts";
import {
  type ChatListItem,
  chatMessagesToListItems,
  describeDevice,
  formatSessionRelativeTime,
  formatSessionTimestamp,
  isEditableUserMessage,
  isReadOnlySessionChannel,
} from "./chat-history";
import { appendOutgoingMessages } from "./chat-stream";

const tinyPngBase64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("chatMessagesToListItems", () => {
  test("keeps a sent image when completed-turn history replaces the preview", async () => {
    let items: ChatListItem[] = [];
    appendOutgoingMessages(
      (next) => {
        // oxlint-disable-next-line anti-slop/no-runtime-typeof -- This test updater supports both direct values and React state updater functions.
        items = typeof next === "function" ? next(items) : next;
      },
      "Describe this",
      [
        {
          mediaType: "image/png",
          url: `data:image/png;base64,${tinyPngBase64}`,
        },
      ]
    );
    expect(items[0]?.images).toHaveLength(1);

    const content = await persistInlineAttachmentsInContent(
      [
        { text: "Describe this", type: "text" },
        { data: tinyPngBase64, mediaType: "image/png", type: "image" },
      ],
      async ({ bytes }) => ({ attachmentId: "att_image", size: bytes.length })
    );

    items = chatMessagesToListItems(
      structuredClone([
        { content, role: "user" },
        { content: "A small image.", role: "assistant" },
      ])
    );
    expect(items[0]).toMatchObject({
      content: "Describe this",
      images: [
        { mediaType: "image/png", url: "/v1/attachments/att_image/content" },
      ],
    });
  });

  test("restores tool execution timestamps rather than persistence time", () => {
    const messages = JSON.parse(
      '[{"role":"tool","name":"sample","toolCallId":"t1","content":"{}","toolStartedAt":1000,"toolCompletedAt":9000}]'
    );

    expect(chatMessagesToListItems(messages)[0]).toMatchObject({
      toolCompletedAt: 9000,
      toolStartedAt: 1000,
    });
  });
  test("restores recorded reasoning duration when loading history", () => {
    const messages: ChatMessage[] = [
      {
        content: "Answer",
        role: "assistant",
        thinking: "Let me think",
        thinkingDurationMs: 8000,
      },
    ];

    expect(chatMessagesToListItems(messages)[0]).toMatchObject({
      thinking: "Let me think",
      thinkingDurationMs: 8000,
    });
  });

  test("folds usage of hidden tool-call steps into the next rendered reply", () => {
    const messages: ChatMessage[] = [
      { content: "Hello", role: "user" },
      {
        content: "",
        role: "assistant",
        toolCalls: [{ arguments: {}, id: "tool_1", name: "ping" }],
        usage: {
          costUsd: 0.001,
          inputTokens: 100,
          outputTokens: 10,
          totalTokens: 110,
        },
      },
      { content: "{}", name: "ping", role: "tool", toolCallId: "tool_1" },
      {
        content: "Done",
        role: "assistant",
        usage: {
          costUsd: 0.002,
          inputTokens: 200,
          outputTokens: 20,
          totalTokens: 220,
        },
      },
    ];

    const reply = chatMessagesToListItems(messages).find(
      (item) => item.role === "assistant"
    );

    expect(reply?.usage).toEqual({
      costUsd: 0.003,
      inputTokens: 300,
      outputTokens: 30,
      totalTokens: 330,
    });
  });

  test("preserves history index and metadata for rendered items", () => {
    const messages: ChatMessage[] = [
      { content: "Hello", role: "user" },
      {
        content: "",
        role: "assistant",
        toolCalls: [
          { arguments: { path: "src" }, id: "tool_1", name: "search_files" },
        ],
      },
      {
        content: '{"ok":true}',
        name: "search_files",
        role: "tool",
        toolCallId: "tool_1",
      },
      { content: "Done", role: "assistant" },
    ];

    const messageMeta: SessionMessageMeta[] = [
      { createdAt: "2026-06-14T10:00:00.000Z", id: "msg_1", seq: 0 },
      { createdAt: "2026-06-14T10:00:01.000Z", id: "msg_2", seq: 1 },
      { createdAt: "2026-06-14T10:00:02.000Z", id: "msg_3", seq: 2 },
      { createdAt: "2026-06-14T10:00:03.000Z", id: "msg_4", seq: 3 },
    ];

    const items = chatMessagesToListItems(messages, messageMeta);

    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({
      createdAt: "2026-06-14T10:00:00.000Z",
      historyIndex: 0,
      role: "user",
    });
    expect(items[1]).toMatchObject({
      createdAt: "2026-06-14T10:00:02.000Z",
      historyIndex: 2,
      role: "tool",
      toolInput: { path: "src" },
    });
    expect(items[2]).toMatchObject({
      content: "Done",
      createdAt: "2026-06-14T10:00:03.000Z",
      historyIndex: 3,
      role: "assistant",
    });
  });

  test("tool message image attachments become tool images", () => {
    const items = chatMessagesToListItems([
      {
        attachments: [
          { text: "Image output", type: "text" },
          { data: "aW1hZ2U=", mediaType: "image/jpeg", type: "image" },
          {
            attachmentId: "att_1",
            mediaType: "image/png",
            size: 5,
            type: "image_ref",
          },
        ],
        content: '{"text":"[image/jpeg]"}',
        name: "screenshot",
        role: "tool",
        toolCallId: "tool_1",
      },
    ]);

    expect(items[0]?.toolImages).toEqual([
      { mediaType: "image/jpeg", url: "data:image/jpeg;base64,aW1hZ2U=" },
      { mediaType: "image/png", url: "/v1/attachments/att_1/content" },
    ]);
  });

  test("renders described images as attachments and keeps vision-native images inline", () => {
    const messages: ChatMessage[] = [
      {
        content: [
          { text: "What is this?", type: "text" },
          {
            data: tinyPngBase64,
            description: "A red square.",
            mediaType: "image/png",
            type: "image",
          },
        ],
        role: "user",
      },
      {
        content: [
          { text: "Another one", type: "text" },
          { data: tinyPngBase64, mediaType: "image/png", type: "image" },
        ],
        role: "user",
      },
      {
        content: "[Image]\nLegacy description only.",
        role: "user",
      },
    ];

    const items = chatMessagesToListItems(messages);

    expect(items[0]).toMatchObject({
      content: "What is this?",
      imageAttachments: [
        {
          description: "A red square.",
          mediaType: "image/png",
          url: `data:image/png;base64,${tinyPngBase64}`,
        },
      ],
    });
    expect(items[0]?.images).toBeUndefined();
    expect(items[1]).toMatchObject({
      content: "Another one",
      images: [
        {
          mediaType: "image/png",
          url: `data:image/png;base64,${tinyPngBase64}`,
        },
      ],
    });
    expect(items[1]?.imageAttachments).toBeUndefined();
    expect(items[2]).toMatchObject({
      content: "",
      imageAttachments: [
        { description: "Legacy description only.", mediaType: "image/unknown" },
      ],
    });
  });

  test("derives artifact refs from persisted write_file tool messages after hydration", () => {
    const artifactsRoot =
      "/Users/test/.nakama/orgs/org_1/profiles/profile_1/artifacts";

    const metaJson = JSON.stringify({
      mimeType: "text/markdown",
      savedAt: "2026-07-13T10:00:00.000Z",
      sizeBytes: 12,
    });

    const messages: ChatMessage[] = [
      {
        content: "",
        role: "assistant",
        toolCalls: [
          {
            arguments: { content: "# Report", path: "artifacts/report.md" },
            id: "tool_content",
            name: "write_file",
          },
          {
            arguments: {
              content: metaJson,
              path: "artifacts/report.md.nakama-meta.json",
            },
            id: "tool_meta",
            name: "write_file",
          },
        ],
      },
      {
        content: JSON.stringify({
          bytesWritten: 8,
          path: `${artifactsRoot}/report.md`,
        }),
        name: "write_file",
        role: "tool",
        toolCallId: "tool_content",
      },
      {
        content: JSON.stringify({
          bytesWritten: metaJson.length,
          path: `${artifactsRoot}/report.md.nakama-meta.json`,
        }),
        name: "write_file",
        role: "tool",
        toolCallId: "tool_meta",
      },
      { content: "Saved the report for you.", role: "assistant" },
    ];

    const items = chatMessagesToListItems(messages);
    const assistantTurnItems = items.filter((item) => item.role !== "user");
    const artifacts = extractTurnArtifacts(assistantTurnItems);

    expect(artifacts).toEqual([
      {
        filename: "report.md",
        mimeType: "text/markdown",
        path: "report.md",
        savedAt: "2026-07-13T10:00:00.000Z",
        sizeBytes: 12,
      },
    ]);
  });

  test("hydrates web_search tool rows from assistant providerContent", () => {
    const messages: ChatMessage[] = [
      { content: "Search the web for JWT security", role: "user" },
      {
        content: "Here is what I found about JWT security.",
        providerContent: [
          {
            id: "srvtool_abc",
            input: { query: "JWT security best practices" },
            name: "web_search",
            type: "server_tool_use",
          },
          {
            content: [
              {
                title: "JWT Security Best Practices",
                type: "web_search_result",
                url: "https://auth0.com/blog/jwt-security-best-practices",
              },
            ],
            tool_use_id: "srvtool_abc",
            type: "web_search_tool_result",
          },
        ],
        role: "assistant",
      },
    ];

    const items = chatMessagesToListItems(messages);

    expect(items).toHaveLength(3);
    expect(items[1]).toMatchObject({
      role: "tool",
      tool: "web_search",
      toolCallId: "srvtool_abc",
      toolInput: { query: "JWT security best practices" },
      toolStatus: "done",
    });
    expect(items[2]).toMatchObject({
      content: "Here is what I found about JWT security.",
      role: "assistant",
    });
  });

  test("does not duplicate web_search when a persisted tool row exists", () => {
    const messages: ChatMessage[] = [
      {
        content: "Searching…",
        providerContent: [
          {
            id: "srvtool_abc",
            input: { query: "JWT" },
            name: "web_search",
            type: "server_tool_use",
          },
          {
            content: [
              {
                title: "JWT",
                type: "web_search_result",
                url: "https://example.com/jwt",
              },
            ],
            tool_use_id: "srvtool_abc",
            type: "web_search_tool_result",
          },
        ],
        role: "assistant",
      },
      {
        content: JSON.stringify([
          {
            title: "JWT",
            type: "web_search_result",
            url: "https://example.com/jwt",
          },
        ]),
        name: "web_search",
        role: "tool",
        toolCallId: "srvtool_abc",
      },
      { content: "Done.", role: "assistant" },
    ];

    const items = chatMessagesToListItems(messages);
    const webSearchItems = items.filter((item) => item.tool === "web_search");

    expect(webSearchItems).toHaveLength(1);
    expect(webSearchItems[0]?.toolCallId).toBe("srvtool_abc");
    expect(webSearchItems[0]?.historyIndex).toBe(1);
  });

  test("does not duplicate web_search when assistant had only toolCalls", () => {
    const messages: ChatMessage[] = [
      {
        content: "",
        providerContent: [
          {
            id: "srvtool_abc",
            input: { query: "JWT" },
            name: "web_search",
            type: "server_tool_use",
          },
          {
            content: [
              {
                title: "JWT",
                type: "web_search_result",
                url: "https://example.com/jwt",
              },
            ],
            tool_use_id: "srvtool_abc",
            type: "web_search_tool_result",
          },
        ],
        role: "assistant",
        toolCalls: [
          {
            arguments: { query: "JWT" },
            id: "srvtool_abc",
            name: "web_search",
          },
        ],
      },
      {
        content: JSON.stringify([
          {
            title: "JWT",
            type: "web_search_result",
            url: "https://example.com/jwt",
          },
        ]),
        name: "web_search",
        role: "tool",
        toolCallId: "srvtool_abc",
      },
      { content: "Done.", role: "assistant" },
    ];

    const items = chatMessagesToListItems(messages);
    const webSearchItems = items.filter((item) => item.tool === "web_search");

    expect(webSearchItems).toHaveLength(1);
    expect(webSearchItems[0]?.toolCallId).toBe("srvtool_abc");
  });

  test("keeps hosted searches from a reply that has only tool calls", () => {
    const search = (id: string, query: string) => ({
      action: { query, type: "search" },
      id,
      status: "completed",
      type: "web_search_call",
    });

    const items = chatMessagesToListItems([
      { content: "Research this.", role: "user" },
      {
        content: "",
        providerContent: [
          search("ws_1", "bun release notes"),
          search("ws_2", "sqlite wal mode"),
        ],
        role: "assistant",
        toolCalls: [
          {
            arguments: { url: "https://example.com" },
            id: "call_1",
            name: "web_fetch",
          },
        ],
      },
      {
        content: "{}",
        name: "web_fetch",
        role: "tool",
        toolCallId: "call_1",
      },
      { content: "Done.", role: "assistant" },
    ]);

    expect(items.map((item) => item.tool ?? item.role)).toEqual([
      "user",
      "web_search",
      "web_search",
      "web_fetch",
      "assistant",
    ]);
    expect(items[1]?.toolInput).toEqual({ query: "bun release notes" });
  });

  test("preserves web_fetch tool rows from persisted tool messages", () => {
    const fetchResult = {
      bytes: 42,
      content: "# Docs",
      contentType: "text/markdown",
      finalUrl: "https://example.com/docs",
      status: 200,
      url: "https://example.com/start",
    };

    const messages: ChatMessage[] = [
      { content: "Fetch the docs page", role: "user" },
      {
        content: "",
        role: "assistant",
        toolCalls: [
          {
            arguments: { url: "https://example.com/docs" },
            id: "tool_fetch_1",
            name: "web_fetch",
          },
        ],
      },
      {
        content: JSON.stringify(fetchResult),
        name: "web_fetch",
        role: "tool",
        toolCallId: "tool_fetch_1",
      },
      { content: "Here is the page.", role: "assistant" },
    ];

    const items = chatMessagesToListItems(messages);

    expect(items.find((item) => item.tool === "web_fetch")).toMatchObject({
      role: "tool",
      toolInput: { url: "https://example.com/docs" },
      toolResult: fetchResult,
      toolStatus: "done",
    });
  });

  test("does not hydrate web_search when providerContent lacks hosted search", () => {
    const messages: ChatMessage[] = [
      {
        content: "Plain answer.",
        providerContent: [{ text: "Plain answer.", type: "text" }],
        role: "assistant",
      },
    ];

    const items = chatMessagesToListItems(messages);

    expect(items.filter((item) => item.tool === "web_search")).toHaveLength(0);
  });
});

describe("formatSessionTimestamp", () => {
  test("does not echo invalid or attacker-controlled date strings", () => {
    expect(formatSessionTimestamp("not-a-date")).toBe("Unknown time");
    expect(formatSessionTimestamp("<img src=x onerror=alert(1)>")).toBe(
      "Unknown time"
    );
    expect(formatSessionRelativeTime("totally-bogus")).toBe("Unknown time");
  });
});

// Both web channel tables, every channel named. Flipping one value in either
// table fails one of these, which is what the tables are for: a channel that
// joins AGENT_CHANNELS has to be decided rather than dropping out in silence.
describe("session channel tables", () => {
  test("marks the five messaging channels read only and no others", () => {
    const readOnly = AGENT_CHANNELS.filter((channel) =>
      isReadOnlySessionChannel(channel)
    );

    expect(readOnly).toEqual([
      "telegram",
      "whatsapp",
      "discord",
      "slack",
      "teams",
    ]);
  });
});

describe("isEditableUserMessage", () => {
  function userMessage(overrides: Partial<ChatListItem> = {}): ChatListItem {
    return {
      content: "What is the deploy command?",
      historyIndex: 2,
      id: "m1",
      role: "user",
      ...overrides,
    };
  }

  test("accepts a stored text-only prompt", () => {
    expect(isEditableUserMessage(userMessage())).toBe(true);
  });

  test("rejects rows that cannot be edited and resent", () => {
    const rows: Partial<ChatListItem>[] = [
      { historyIndex: undefined },
      { role: "assistant" },
      { role: "tool" },
      { failed: true },
      { content: "   " },
      {
        questionnaireAnswers: [
          { answer: "yes", prompt: "Ship it?", questionId: "q1" },
        ],
      },
    ];

    for (const overrides of rows) {
      expect(isEditableUserMessage(userMessage(overrides))).toBe(false);
    }
  });

  test("rejects prompts carrying attachments", () => {
    expect(
      isEditableUserMessage(
        userMessage({ images: [{ mediaType: "image/png", url: "blob:x" }] })
      )
    ).toBe(false);
    expect(
      isEditableUserMessage(
        userMessage({
          imageAttachments: [{ mediaType: "image/png", url: "blob:x" }],
        })
      )
    ).toBe(false);
    expect(
      isEditableUserMessage(
        userMessage({
          documents: [{ filename: "spec.pdf", mediaType: "application/pdf" }],
        })
      )
    ).toBe(false);
  });
});

describe("describeDevice", () => {
  test("names the browser and OS so two sessions can be told apart", () => {
    expect(
      describeDevice(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36"
      )
    ).toBe("Chrome on macOS");
    expect(
      describeDevice(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"
      )
    ).toBe("Safari on iOS");
    expect(
      describeDevice(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0"
      )
    ).toBe("Edge on Windows");
  });

  test("falls back when the User-Agent is missing or unknown", () => {
    expect(describeDevice(null)).toBe("Unknown browser");
    expect(describeDevice("curl/8.7.1")).toBe("Unknown browser");
  });
});
