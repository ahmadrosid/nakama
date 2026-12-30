import { describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {
  ChatCompletionResult,
  ChatMessage,
  GenerateChatInput,
  ProviderClient,
  ToolDefinition,
} from "@nakama/core";
import {
  persistInlineAttachmentsInContent,
  readFileInputSchema,
  rehydrateMessagesForProvider,
  runReadFile,
  toAnthropicUserContent,
  toOpenAIChatUserContent,
  webSearchTool,
} from "@nakama/core";
import { z } from "zod";
import { createAgentChatSession } from "./index";

function createMockProvider(responses: ChatCompletionResult[]): ProviderClient {
  let callIndex = 0;

  return {
    generateChat(input: GenerateChatInput) {
      return Promise.resolve(takeResponse(responses, callIndex++, input));
    },
    generateText() {
      return Promise.resolve({ content: "{}" });
    },
    name: "openai",
    streamChat(input: GenerateChatInput, handlers) {
      const result = takeResponse(responses, callIndex++, input);

      if (result.content) {
        handlers.onChunk(result.content);
      }

      return Promise.resolve(result);
    },
  };
}

function takeResponse(
  responses: ChatCompletionResult[],
  index: number,
  input: GenerateChatInput
): ChatCompletionResult {
  const response = responses[index];

  if (!response) {
    throw new Error(`Unexpected provider call ${index + 1}`);
  }

  if (index > 0) {
    const lastMessage = input.messages[input.messages.length - 1];

    if (lastMessage?.role !== "tool") {
      throw new Error("Expected tool result message before follow-up call");
    }
  }

  return response;
}

function toolTurn(
  toolCalls: NonNullable<ChatCompletionResult["toolCalls"]>
): ChatCompletionResult {
  return {
    assistantMessage: { content: "", role: "assistant", toolCalls },
    content: "",
    toolCalls,
  };
}

function textReply(content: string): ChatCompletionResult {
  return {
    assistantMessage: { content, role: "assistant" },
    content,
    toolCalls: [],
  };
}

const sampleTool: ToolDefinition = {
  description: "Sample tool for tests",
  name: "sample",
  parameters: {
    properties: {
      message: { type: "string" },
    },
    required: ["message"],
    type: "object",
  },
  run(input) {
    return Promise.resolve(input);
  },
};

function delayedTool(
  name: string,
  options: {
    delayMs: number;
    parallelSafe?: boolean;
    track?: { active: number; max: number };
  }
): ToolDefinition {
  return {
    description: name,
    name,
    parallelSafe: options.parallelSafe,
    async run(input) {
      if (options.track) {
        options.track.active += 1;
        options.track.max = Math.max(options.track.max, options.track.active);
      }

      await new Promise((resolve) => setTimeout(resolve, options.delayMs));

      if (options.track) {
        options.track.active -= 1;
      }

      return input;
    },
  };
}

describe("agent chat tool loop", () => {
  test("keeps working when the model stops with open todos, up to two times", async () => {
    const prompts: string[] = [];
    let reminders = 0;

    const provider: ProviderClient = {
      generateChat(input: GenerateChatInput) {
        prompts.push(input.system);

        return Promise.resolve(textReply(`stop ${prompts.length}`));
      },
      generateText() {
        return Promise.resolve({ content: "{}" });
      },
      name: "openai",
      streamChat(input: GenerateChatInput) {
        return this.generateChat(input);
      },
    };

    const session = createAgentChatSession(
      { provider, tools: [sampleTool] },
      {
        toolContext: {
          openTodosReminder: () => {
            reminders += 1;

            return Promise.resolve("OPEN TODOS");
          },
        },
      }
    );

    const reply = await session.send("Do the plan");

    expect(reply).toBe("stop 3");
    expect(prompts).toHaveLength(3);
    expect(prompts[0]).not.toContain("OPEN TODOS");
    expect(prompts[1]).toContain("OPEN TODOS");
    expect(prompts[2]).toContain("OPEN TODOS");
    expect(reminders).toBe(2);
  });

  test("ends the turn when no todos are open", async () => {
    const provider = createMockProvider([textReply("done")]);

    const session = createAgentChatSession(
      { provider, tools: [sampleTool] },
      {
        toolContext: { openTodosReminder: () => Promise.resolve(null) },
      }
    );

    expect(await session.send("Hi")).toBe("done");
  });

  test.each([false, true])(
    "waits for questionnaire answers after the tool batch (stream: %s)",
    async (stream) => {
      const calls: string[] = [];

      const question: ToolDefinition = {
        description: "Ask the user",
        name: "ask_user_question",
        async run() {
          calls.push("question");

          return { questionnaire: { title: "Choose" } };
        },
      };

      const other: ToolDefinition = {
        ...sampleTool,
        async run() {
          calls.push("other");

          return { ok: true };
        },
      };

      const session = createAgentChatSession({
        provider: createMockProvider([
          toolTurn([
            { arguments: {}, id: "question", name: "ask_user_question" },
            { arguments: {}, id: "other", name: "sample" },
          ]),
        ]),
        tools: [question, other],
      });

      const reply = stream
        ? await session.sendStream("Build a page", { onChunk() {} })
        : await session.send("Build a page");

      expect(reply).toBe("");
      expect(calls).toEqual(["question", "other"]);
      expect(
        session
          .getHistory()
          .filter((message) => message.role === "tool")
          .map((message) => message.toolCallId)
      ).toEqual(["question", "other"]);
    }
  );

  test("continues when ask_user_question fails", async () => {
    const session = createAgentChatSession({
      provider: createMockProvider([
        toolTurn([
          { arguments: {}, id: "question", name: "ask_user_question" },
        ]),
        textReply("Please answer in chat."),
      ]),
      tools: [
        {
          description: "Ask the user",
          name: "ask_user_question",
          async run() {
            throw new Error("No active session");
          },
        },
      ],
    });

    expect(await session.send("Build a page")).toBe("Please answer in chat.");
  });

  test.each([
    { images: [] },
    { images: null },
    { images: [{ data: 123, mediaType: "image/png" }] },
    { images: [{ data: "aW1hZ2U=" }] },
    {
      images: [{ data: "aW1hZ2U=", mediaType: "image/png" }, null],
    },
  ])("keeps malformed or empty image results in JSON: %j", async (result) => {
    const session = createAgentChatSession({
      provider: createMockProvider([
        toolTurn([{ arguments: {}, id: "image", name: "sample" }]),
        textReply("Done"),
      ]),
      tools: [{ ...sampleTool, run: async () => result }],
    });

    expect(await session.send("Inspect")).toBe("Done");
    const message = session.getHistory().find((item) => item.role === "tool");
    expect(message?.role).toBe("tool");

    if (message?.role !== "tool") {
      throw new Error("Missing tool result");
    }

    expect(JSON.parse(message.content)).toEqual(result);
    expect(message.attachments).toBeUndefined();
    expect(session.getHistory().map((item) => item.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "assistant",
    ]);
  });

  test("sets current turn image references and clears them on the next turn", async () => {
    const contexts: unknown[] = [];

    const responses = [
      toolTurn([{ arguments: {}, id: "first", name: "sample" }]),
      textReply("Done"),
      toolTurn([{ arguments: {}, id: "second", name: "sample" }]),
      textReply("Done"),
    ];

    let callIndex = 0;

    const provider: ProviderClient = {
      generateChat() {
        return Promise.resolve(responses[callIndex++]!);
      },
      generateText() {
        return Promise.resolve({ content: "unused" });
      },
      name: "openai",
      streamChat(_input, handlers) {
        const result = responses[callIndex++]!;

        if (result.content) {
          handlers.onChunk(result.content);
        }

        return Promise.resolve(result);
      },
    };

    const tool: ToolDefinition = {
      ...sampleTool,
      async run(_input, context) {
        contexts.push(context.currentChatImages);

        return { ok: true };
      },
    };

    const session = createAgentChatSession(
      {
        provider,
      },
      {
        preprocessUserContent: async (content) => {
          const text = z.string().safeParse(content);

          return text.success
            ? text.data
            : [
                {
                  attachmentId: "image_1",
                  mediaType: "image/png",
                  size: 5,
                  type: "image_ref",
                },
              ];
        },
        tools: [tool],
      }
    );

    await session.send({
      images: [{ data: "aW1hZ2U=", mediaType: "image/png" }],
      message: "Look",
    });
    await session.send("Continue");

    expect(contexts).toEqual([
      [{ attachmentId: "image_1", mediaType: "image/png" }],
      [],
    ]);
  });

  test.each([false, true])(
    "delivers read_file images after all tool results (stream: %s)",
    async (stream) => {
      const dir = await mkdtemp(path.join(os.tmpdir(), "nakama-tool-image-"));

      const data =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

      try {
        await writeFile(
          path.join(dir, "shot.png"),
          Buffer.from(data, "base64")
        );
        const calls: GenerateChatInput[] = [];

        const toolCalls = ["image1", "image2"].map((id) => ({
          arguments: { path: "shot.png" },
          id,
          name: "read_file",
        }));

        const provider: ProviderClient = {
          async generateChat(input) {
            calls.push(structuredClone(input));

            return calls.length === 1
              ? toolTurn(toolCalls)
              : textReply("I can see it.");
          },
          async generateText() {
            return { content: "unused" };
          },
          name: "openai",
          async streamChat(input, handlers) {
            const result = await this.generateChat(input);
            handlers.onChunk(result.content);

            return result;
          },
        };

        const session = createAgentChatSession({
          provider,
          tools: [
            {
              description: "Read",
              name: "read_file",
              parallelSafe: stream,
              run: (input) =>
                runReadFile(
                  readFileInputSchema.parse(input),
                  { orgId: "org_test", profileId: "profile_test" },
                  { workspaceRoot: dir }
                ),
            },
          ],
        });

        if (stream) {
          await session.sendStream("Read the screenshot", { onChunk() {} });
        } else {
          await session.send("Read the screenshot");
        }

        const messages = calls[1]!.messages;
        expect(messages.map((m) => m.role)).toEqual([
          "user",
          "assistant",
          "tool",
          "tool",
          "user",
        ]);
        const imageContent = messages.at(-1)!.content;
        expect(imageContent).toEqual(
          expect.arrayContaining([
            { data, mediaType: "image/png", type: "image" },
          ])
        );
        expect(await toOpenAIChatUserContent(imageContent)).toEqual(
          expect.arrayContaining([
            {
              image_url: { url: `data:image/png;base64,${data}` },
              type: "image_url",
            },
          ])
        );
        expect(await toAnthropicUserContent(imageContent)).toEqual(
          expect.arrayContaining([
            {
              source: { data, media_type: "image/png", type: "base64" },
              type: "image",
            },
          ])
        );
        expect(messages[2]!.content).not.toContain(data);
        expect(
          session.getHistory().filter((m) => m.role === "user")
        ).toHaveLength(1);
        await session.send("Look again");
        expect(JSON.stringify(calls[2]!.messages)).toContain(data);
      } finally {
        await rm(dir, { force: true, recursive: true });
      }
    }
  );

  test.each([
    {
      metadata: { frameId: "frame-1", height: 800, width: 1280 },
      name: "computer_observe",
    },
    {
      metadata: {
        content: "School page",
        finalUrl: "https://school.example/",
        imageUrl: "https://school.example/photo.png?width=1200&format=png",
      },
      name: "web_fetch",
    },
  ])(
    "delivers $name images outside JSON without losing metadata",
    async ({ name, metadata }) => {
      const data =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

      const calls: GenerateChatInput[] = [];

      const provider: ProviderClient = {
        async generateChat(input) {
          calls.push(structuredClone(input));

          return calls.length === 1
            ? toolTurn([
                {
                  arguments: {},
                  id: "observe1",
                  name,
                },
              ])
            : textReply("I can see it.");
        },
        async generateText() {
          return { content: "unused" };
        },
        name: "openai",
        async streamChat(input, handlers) {
          const result = await this.generateChat(input);
          handlers.onChunk(result.content);

          return result;
        },
      };

      const session = createAgentChatSession({
        provider,
        tools: [
          {
            description: "Return a verified image with source metadata",
            name,
            async run() {
              return {
                ...metadata,
                images: [{ data, mediaType: "image/png" }],
              };
            },
          },
        ],
      });

      expect(await session.send("Observe the screen")).toBe("I can see it.");
      expect(calls[1]!.messages.map((message) => message.role)).toEqual([
        "user",
        "assistant",
        "tool",
        "user",
      ]);
      const toolMessage = calls[1]!.messages[2]!;
      expect(JSON.parse(String(toolMessage.content))).toEqual(metadata);
      expect(calls[1]!.messages.at(-1)?.content).toEqual(
        expect.arrayContaining([
          { data, mediaType: "image/png", type: "image" },
        ])
      );

      const persistedTool = session
        .getHistory()
        .find((message) => message.role === "tool");

      expect(persistedTool?.content).not.toContain(data);
      expect(
        persistedTool?.role === "tool" && persistedTool.attachments
      ).toEqual([{ data, mediaType: "image/png", type: "image" }]);
    }
  );

  test.each(
    ["web_fetch", "read_file"].flatMap((name) =>
      [false, true].flatMap((streaming) =>
        [false, true].map((persisted) => ({ name, persisted, streaming }))
      )
    )
  )(
    "$name image replay (stream: $streaming, persisted: $persisted)",
    async ({ name, persisted, streaming }) => {
      const data = "aW1hZ2U=";
      const imageUrl = "https://school.example/photo.png";
      const calls: GenerateChatInput[] = [];
      const saved = new Map<string, { bytes: Buffer; mediaType: string }>();
      const loaded: string[] = [];

      const options: Parameters<typeof createAgentChatSession>[1] = persisted
        ? {
            preprocessUserContent: (content) =>
              persistInlineAttachmentsInContent(content, async (image) => {
                const attachmentId = `image-${saved.size}`;
                saved.set(attachmentId, image);

                return { attachmentId, size: image.bytes.length };
              }),
            rehydrateMessagesForProvider: (messages) =>
              rehydrateMessagesForProvider(messages, async (id) => {
                loaded.push(id);

                return saved.get(id) ?? null;
              }),
          }
        : {};

      let fetches = 0;

      const provider: ProviderClient = {
        async generateChat(input) {
          calls.push(structuredClone(input));

          if (calls.length === 1 || calls.length === 5) {
            return toolTurn([
              { arguments: {}, id: `image-${calls.length}`, name },
            ]);
          }

          if (calls.length === 2) {
            return toolTurn([{ arguments: {}, id: "extra", name: "sample" }]);
          }

          return textReply("Done");
        },
        async generateText() {
          return { content: "unused" };
        },
        name: "openai",
        async streamChat(input, handlers) {
          const result = await this.generateChat(input);
          handlers.onChunk(result.content);

          return result;
        },
      };

      const dependencies = {
        provider,
        tools: [
          sampleTool,
          {
            description: "Return a page image",
            name,
            async run() {
              fetches++;

              return { images: [{ data, mediaType: "image/png" }], imageUrl };
            },
          },
        ],
      };

      const uploadedImage = {
        data: "dXBsb2Fk",
        mediaType: "image/png",
        type: "image" as const,
      };

      const session = createAgentChatSession(dependencies, {
        ...options,
        initialHistory: [{ content: [uploadedImage], role: "user" }],
      });

      const send = (target: typeof session, text: string) =>
        streaming
          ? target.sendStream(text, { onChunk() {} })
          : target.send(text);

      await send(session, "Inspect the image, then use the sample tool.");
      await send(session, "Repeat the URL without fetching.");
      const history = JSON.parse(JSON.stringify(session.getHistory()));

      const restored = createAgentChatSession(dependencies, {
        ...options,
        initialHistory: history,
      });

      await send(restored, "Fetch the image again to inspect it.");
      expect(fetches).toBe(2);

      const imageCounts = calls.map(
        (call) =>
          call.messages
            .flatMap((message) =>
              Array.isArray(message.content) ? message.content : []
            )
            .filter((part) => part.type === "image" && part.data === data)
            .length
      );

      expect(imageCounts).toEqual(
        name === "web_fetch" ? [0, 1, 1, 0, 0, 1] : [0, 1, 1, 1, 1, 2]
      );

      for (const input of calls) {
        expect(input.messages[0]?.content).toEqual([uploadedImage]);
      }

      for (const input of calls.slice(1)) {
        const originalTool = input.messages.find(
          (message) =>
            message.role === "tool" && message.toolCallId === "image-1"
        );

        expect(JSON.parse(String(originalTool?.content)).imageUrl).toBe(
          imageUrl
        );
      }

      const storedTool = restored
        .getHistory()
        .find(
          (message) =>
            message.role === "tool" && message.toolCallId === "image-1"
        );

      expect(storedTool?.role === "tool" && storedTool.attachments).toEqual(
        persisted
          ? [
              {
                attachmentId: "image-0",
                mediaType: "image/png",
                size: 5,
                type: "image_ref",
              },
            ]
          : [{ data, mediaType: "image/png", type: "image" }]
      );

      if (persisted) {
        expect(saved.size).toBe(2);
        expect(loaded).toEqual(
          name === "web_fetch"
            ? ["image-0", "image-0", "image-1"]
            : ["image-0", "image-0", "image-0", "image-0", "image-0", "image-1"]
        );
      }
    }
  );

  test.each([false, true])(
    "persists tool execution times (parallel: %s)",
    async (parallelSafe) => {
      let now = 1000;
      const clock = spyOn(Date, "now").mockImplementation(() => now);

      try {
        const calls = ["t1", "t2"].map((id) => ({
          arguments: {},
          id,
          name: "sample",
        }));

        const provider = createMockProvider([
          {
            assistantMessage: {
              content: "",
              role: "assistant",
              toolCalls: calls,
            },
            content: "",
            toolCalls: calls,
          },
          {
            assistantMessage: { content: "Done", role: "assistant" },
            content: "Done",
            toolCalls: [],
          },
        ]);

        const session = createAgentChatSession({
          provider,
          tools: [
            {
              ...sampleTool,
              parallelSafe,
              run() {
                now += 4000;

                return Promise.resolve({ ok: true });
              },
            },
          ],
        });

        await session.sendStream("hello", { onChunk() {} });

        const tools = session
          .getHistory()
          .filter((message) => message.role === "tool");

        expect(tools).toHaveLength(2);
        expect(tools[0]?.toolStartedAt).toBe(1000);
        expect(tools[1]?.toolCompletedAt).toBe(9000);
        expect(
          tools.every((tool) => tool.toolCompletedAt! > tool.toolStartedAt!)
        ).toBe(true);
      } finally {
        clock.mockRestore();
      }
    }
  );
  test("stream stops accumulating large tool results before another provider call and resets the budget next turn", async () => {
    let providerCalls = 0;
    let toolRuns = 0;

    const tool: ToolDefinition = {
      ...sampleTool,
      async run() {
        toolRuns += 1;

        return "x".repeat(128_000);
      },
    };

    const provider: ProviderClient = {
      ...createMockProvider([]),
      async generateChat() {
        providerCalls += 1;

        const toolCalls =
          providerCalls <= 8
            ? [
                {
                  arguments: {},
                  id: `call_${providerCalls}`,
                  name: tool.name,
                },
              ]
            : [];

        return {
          assistantMessage: {
            content: toolCalls.length ? "" : "ok",
            role: "assistant",
            toolCalls,
          },
          content: toolCalls.length ? "" : "ok",
          toolCalls,
        };
      },
      streamChat(input) {
        return this.generateChat(input);
      },
    };

    const session = createAgentChatSession({ provider }, { tools: [tool] });
    let streamed = "";

    const reply = await session.sendStream("Read the files", {
      onChunk: (chunk) => {
        streamed += chunk;
      },
    });

    expect(providerCalls).toBe(7);
    expect(toolRuns).toBe(7);
    expect(reply.length).toBeGreaterThan(0);
    expect(session.getHistory().at(-1)).toEqual({
      content: reply,
      role: "assistant",
    });
    expect(
      session.getHistory().filter((message) => message.role === "tool")
    ).toHaveLength(7);
    expect(streamed).toBe(reply);
    await session.send("Continue");
    expect(providerCalls).toBe(9);
    expect(toolRuns).toBe(8);
  });

  test("counts every result in a batch", async () => {
    const tool: ToolDefinition = {
      ...sampleTool,
      parallelSafe: true,
      async run() {
        return "x".repeat(450_000);
      },
    };

    const toolCalls = ["first", "second"].map((id) => ({
      arguments: {},
      id,
      name: tool.name,
    }));

    const provider = createMockProvider([
      {
        assistantMessage: { content: "", role: "assistant", toolCalls },
        content: "",
        toolCalls,
      },
    ]);

    const session = createAgentChatSession({ provider }, { tools: [tool] });
    const reply = await session.send("Read both files");
    expect(reply.length).toBeGreaterThan(0);
    expect(
      session
        .getHistory()
        .filter((message) => message.role === "tool")
        .map((message) => message.toolCallId)
    ).toEqual(["first", "second"]);
    expect(session.getHistory().at(-1)).toEqual({
      content: reply,
      role: "assistant",
    });
  });

  test.each(["reported", "estimated"])(
    "%s assistant output consumes the budget before tools execute",
    async (source) => {
      let toolRuns = 0;

      const tool: ToolDefinition = {
        ...sampleTool,
        async run() {
          toolRuns += 1;

          return {};
        },
      };

      const toolCalls = [{ arguments: {}, id: "unexecuted", name: tool.name }];
      const partialReply = "Here is what the analysis found.";

      const provider = createMockProvider([
        {
          assistantMessage: {
            content: partialReply,
            role: "assistant",
            thinking: source === "estimated" ? "x".repeat(800_000) : "",
            toolCalls,
          },
          content: partialReply,
          toolCalls,
          usage:
            source === "reported"
              ? { inputTokens: 1, outputTokens: 200_000, totalTokens: 200_001 }
              : undefined,
        },
      ]);

      const session = createAgentChatSession({ provider }, { tools: [tool] });
      let streamed = "";

      const reply = await session.sendStream("Think first", {
        onChunk: (chunk) => {
          streamed += chunk;
        },
      });

      expect(toolRuns).toBe(0);
      expect(reply.startsWith(partialReply)).toBe(true);
      expect(reply.length).toBeGreaterThan(partialReply.length);
      expect(streamed).toBe(reply);
      expect(session.getHistory()).toEqual([
        { content: "Think first", role: "user" },
        { content: reply, role: "assistant" },
      ]);
    }
  );

  test.each([false, true])(
    "checks quota before the empty retry (stream: %s)",
    async (stream) => {
      let calls = 0;
      let checks = 0;

      const provider: ProviderClient = {
        ...createMockProvider([]),
        async generateChat() {
          calls += 1;

          return textReply("");
        },
        async streamChat(input) {
          return this.generateChat(input);
        },
      };

      const session = createAgentChatSession(
        { provider },
        {
          toolContext: {
            async assertCanStartLlmTurn() {
              checks += 1;

              if (checks === 2) {
                throw new Error("Quota exhausted");
              }

              return () => Promise.resolve();
            },
          },
          tools: [sampleTool],
        }
      );

      const reply = stream
        ? session.sendStream("go", { onChunk() {} })
        : session.send("go");

      await expect(reply).rejects.toThrow();
      expect(checks).toBe(2);
      expect(calls).toBe(1);
    }
  );

  test.each([false, true])(
    "retains fetched images during the empty retry (stream: %s)",
    async (stream) => {
      const calls: GenerateChatInput[] = [];
      const data = "aW1hZ2U=";

      const provider: ProviderClient = {
        ...createMockProvider([]),
        async generateChat(input) {
          calls.push(input);

          if (calls.length === 1) {
            return toolTurn([{ arguments: {}, id: "page", name: "web_fetch" }]);
          }

          return textReply(calls.length === 2 ? "" : "Final");
        },
        async streamChat(input, handlers) {
          const result = await this.generateChat(input);
          handlers.onChunk(result.content);

          return result;
        },
      };

      const session = createAgentChatSession({
        provider,
        tools: [
          {
            description: "Fetch page",
            name: "web_fetch",
            async run() {
              return { images: [{ data, mediaType: "image/png" }] };
            },
          },
        ],
      });

      const reply = stream
        ? await session.sendStream("Describe the page", { onChunk() {} })
        : await session.send("Describe the page");

      expect(reply).toBe("Final");
      expect(calls[2]?.tools?.length ?? 0).toBe(0);
      expect(calls[2]?.messages.at(-1)?.content).toEqual(
        expect.arrayContaining([
          { data, mediaType: "image/png", type: "image" },
        ])
      );
    }
  );

  test("asks once more without tools when the model ends with no text", async () => {
    const seen: { tools: number; last: string }[] = [];
    let call = 0;

    const provider: ProviderClient = {
      ...createMockProvider([]),
      generateChat(input: GenerateChatInput) {
        call += 1;
        seen.push({
          last: String(input.messages.at(-1)?.role),
          tools: input.tools?.length ?? 0,
        });

        if (call === 1) {
          return Promise.resolve(
            toolTurn([
              { arguments: { message: "hi" }, id: "c1", name: "sample" },
            ])
          );
        }

        return Promise.resolve(call === 2 ? textReply("") : textReply("Final"));
      },
    };

    const session = createAgentChatSession(
      { provider },
      { tools: [sampleTool] }
    );

    const reply = await session.send("go");
    expect(reply).toBe("Final");
    expect(seen[2]?.tools).toBe(0);
    expect(session.getHistory().at(-1)).toEqual({
      content: "Final",
      role: "assistant",
    });
    expect(
      session
        .getHistory()
        .some((m) => m.role === "assistant" && !m.content && !m.toolCalls)
    ).toBe(false);
  });

  test("returns non-empty text when the model stays silent", async () => {
    let call = 0;

    const provider: ProviderClient = {
      ...createMockProvider([]),
      generateChat() {
        call += 1;

        return Promise.resolve(textReply(""));
      },
    };

    const session = createAgentChatSession(
      { provider },
      { tools: [sampleTool] }
    );

    const reply = await session.send("go");
    expect(call).toBe(2);
    expect(reply.length).toBeGreaterThan(0);
    expect(session.getHistory().at(-1)).toEqual({
      content: reply,
      role: "assistant",
    });
  });

  test("does not run a tool call cut off at the output limit", async () => {
    let toolRuns = 0;
    const lastMessages: ChatMessage[] = [];

    const tool: ToolDefinition = {
      ...sampleTool,
      run(input) {
        toolRuns += 1;

        return Promise.resolve(input);
      },
    };

    const provider = createMockProvider([
      {
        ...toolTurn([{ arguments: {}, id: "c1", name: "sample" }]),
        truncated: true,
      },
      textReply("Final"),
    ]);

    const generateChat = provider.generateChat.bind(provider);
    provider.generateChat = (input) => {
      const last = input.messages.at(-1);

      if (last) {
        lastMessages.push(last);
      }

      return generateChat(input);
    };

    const session = createAgentChatSession({ provider }, { tools: [tool] });

    const reply = await session.send("go");
    expect(reply).toBe("Final");
    expect(toolRuns).toBe(0);
    expect(lastMessages[1]).toMatchObject({ role: "tool", toolCallId: "c1" });
    expect(JSON.parse(String(lastMessages[1]?.content))).toHaveProperty(
      "error"
    );
  });

  test("turns thinking off for the turn when thinking used the whole output limit", async () => {
    const seen: GenerateChatInput[] = [];

    const provider: ProviderClient = {
      ...createMockProvider([]),
      generateChat(input: GenerateChatInput) {
        seen.push(input);

        if (seen.length === 1) {
          return Promise.resolve({ ...textReply(""), truncated: true });
        }

        return Promise.resolve(
          seen.length === 2
            ? toolTurn([
                { arguments: { message: "hi" }, id: "c1", name: "sample" },
              ])
            : textReply("Final")
        );
      },
    };

    const session = createAgentChatSession(
      {
        chatOptions: { thinking: { effort: "high", enabled: true } },
        provider,
      },
      { tools: [sampleTool] }
    );

    const reply = await session.send("go");
    expect(reply).toBe("Final");
    expect(seen[0]?.providerOptions?.thinking?.enabled).toBe(true);
    expect(seen[1]?.providerOptions?.thinking).toBeUndefined();
    expect(seen[1]?.tools?.length).toBe(1);
    expect(seen[2]?.providerOptions?.thinking).toBeUndefined();
  });

  test("keeps thinking, but not hosted search, after a tool returns an image", async () => {
    const seen: GenerateChatInput[] = [];

    const provider: ProviderClient = {
      ...createMockProvider([]),
      generateChat(input: GenerateChatInput) {
        seen.push(input);

        return Promise.resolve(
          seen.length === 1
            ? toolTurn([{ arguments: {}, id: "c1", name: "view" }])
            : textReply("Final")
        );
      },
    };

    const viewTool: ToolDefinition = {
      description: "Return an image",
      name: "view",
      run: () =>
        Promise.resolve({
          images: [{ data: "aGVsbG8=", mediaType: "image/png" }],
        }),
    };

    const thinking = { effort: "high", enabled: true } as const;

    const session = createAgentChatSession(
      { chatOptions: { thinking }, provider },
      { tools: [viewTool, webSearchTool] }
    );

    await session.send("look");
    expect(seen.map((input) => input.providerOptions)).toEqual([
      { thinking, webSearch: true },
      { thinking },
    ]);
  });

  test("keeps thinking on the retry after an empty reply under the limit", async () => {
    const seen: GenerateChatInput[] = [];

    const provider: ProviderClient = {
      ...createMockProvider([]),
      generateChat(input: GenerateChatInput) {
        seen.push(input);

        return Promise.resolve(
          seen.length === 1 ? textReply("") : textReply("Final")
        );
      },
    };

    const session = createAgentChatSession(
      {
        chatOptions: { thinking: { effort: "high", enabled: true } },
        provider,
      },
      { tools: [sampleTool] }
    );

    await session.send("go");
    expect(seen[1]?.providerOptions?.thinking?.enabled).toBe(true);
  });

  test.each([
    ["send", ""],
    ["send", "Working"],
    ["stream", ""],
    ["stream", "Working"],
  ] as const)(
    "terminates cleanly at the tool iteration cap (%s, text: %s)",
    async (mode, content) => {
      let call = 0;
      let toolRuns = 0;
      let streamed = "";

      const provider: ProviderClient = {
        ...createMockProvider([]),
        generateChat(input) {
          call += 1;

          if (call === 101) {
            expect(input.messages.at(-1)?.role).toBe("user");
            expect(input.messages.at(-2)?.role).toBe("assistant");
            expect(input.messages.at(-2)?.toolCalls?.length ?? 0).toBe(0);
            expect(
              input.messages
                .filter((message) => message.role === "tool")
                .map((message) => message.toolCallId)
            ).toEqual(
              Array.from({ length: 100 }, (_, index) => `c${index + 1}`)
            );

            return Promise.resolve(textReply("Continued"));
          }

          const result = toolTurn([
            { arguments: { message: "x" }, id: `c${call}`, name: "sample" },
          ]);

          return Promise.resolve({
            ...result,
            assistantMessage: { ...result.assistantMessage, content },
            content,
          });
        },
        async streamChat(input, handlers) {
          const result = await this.generateChat(input);

          if (result.content) {
            handlers.onChunk(result.content);
          }

          return result;
        },
      };

      const session = createAgentChatSession(
        { provider },
        {
          tools: [
            {
              ...sampleTool,
              async run(input) {
                toolRuns += 1;

                return input;
              },
            },
          ],
        }
      );

      const reply =
        mode === "stream"
          ? await session.sendStream("loop forever", {
              onChunk(chunk) {
                streamed += chunk;
              },
            })
          : await session.send("loop forever");

      expect(call).toBe(100);
      expect(toolRuns).toBe(100);
      expect(reply.length).toBeGreaterThan(0);
      expect(session.getHistory().at(-1)).toEqual({
        content: reply,
        role: "assistant",
      });

      if (mode === "stream") {
        expect(streamed).toBe(content.repeat(100) + reply);
      }

      expect(await session.send("Continue")).toBe("Continued");
      expect(call).toBe(101);
      expect(toolRuns).toBe(100);
      expect(session.getHistory().at(-1)).toEqual({
        content: "Continued",
        role: "assistant",
      });
    }
  );

  test("fires tool stream handlers", async () => {
    const provider = createMockProvider([
      toolTurn([
        { arguments: { message: "ping" }, id: "call_1", name: "sample" },
      ]),
      textReply("done"),
    ]);

    const session = createAgentChatSession(
      { provider, tools: [sampleTool] },
      { tools: [sampleTool] }
    );

    const events: string[] = [];

    await session.sendStream("go", {
      onChunk: (delta) => events.push(`chunk:${delta}`),
      onToolEnd: (event) => events.push(`end:${event.tool}`),
      onToolStart: (event) => events.push(`start:${event.tool}`),
    });

    expect(events).toEqual(["start:sample", "end:sample", "chunk:done"]);
  });

  test("tool images reach onToolEnd and stay out of the tool message text", async () => {
    const image = { data: "aW1hZ2U=", mediaType: "image/png" };

    const replies = [
      toolTurn([{ arguments: {}, id: "shot", name: "sample" }]),
      textReply("Done"),
    ];

    const session = createAgentChatSession({
      provider: {
        ...createMockProvider([]),
        streamChat: async () => replies.shift() ?? textReply("Extra"),
      },
      tools: [
        { ...sampleTool, run: async () => ({ images: [image], text: "ok" }) },
      ],
    });

    const ended: unknown[] = [];

    await session.sendStream("Look", {
      onChunk() {},
      onToolEnd: (event) => ended.push(event.images),
    });

    expect(ended).toEqual([[image]]);
    const message = session.getHistory().find((item) => item.role === "tool");

    if (message?.role !== "tool") {
      throw new Error("Missing tool result");
    }

    expect(JSON.parse(message.content)).toEqual({ text: "ok" });
    expect(message.attachments).toContainEqual({ ...image, type: "image" });
  });

  test("tool images reach onToolEnd after preprocess stores them as refs", async () => {
    const image = { data: "aW1hZ2U=", mediaType: "image/png" };

    const replies = [
      toolTurn([{ arguments: {}, id: "shot", name: "sample" }]),
      textReply("Done"),
    ];

    const session = createAgentChatSession(
      {
        provider: {
          ...createMockProvider([]),
          streamChat: async () => replies.shift() ?? textReply("Extra"),
        },
        tools: [
          { ...sampleTool, run: async () => ({ images: [image], text: "ok" }) },
        ],
      },
      {
        preprocessUserContent: async (content) =>
          Array.isArray(content)
            ? [
                {
                  attachmentId: "att_1",
                  mediaType: "image/png",
                  size: 5,
                  type: "image_ref",
                },
              ]
            : content,
      }
    );

    const ended: unknown[] = [];

    await session.sendStream("Look", {
      onChunk() {},
      onToolEnd: (event) => ended.push(event.images),
    });

    expect(ended).toEqual([[image]]);
  });

  test("runs parallelSafe tool calls concurrently and preserves history order", async () => {
    const track = { active: 0, max: 0 };

    const parallelTool = delayedTool("parallel_sample", {
      delayMs: 20,
      parallelSafe: true,
      track,
    });

    const provider = createMockProvider([
      toolTurn([
        { arguments: { message: "a" }, id: "call_a", name: "parallel_sample" },
        { arguments: { message: "b" }, id: "call_b", name: "parallel_sample" },
      ]),
      textReply("Done"),
    ]);

    const session = createAgentChatSession(
      { provider, tools: [parallelTool] },
      { tools: [parallelTool] }
    );

    const events: string[] = [];

    const reply = await session.sendStream("run both", {
      onChunk: (delta) => events.push(`chunk:${delta}`),
      onToolEnd: (event) => events.push(`end:${event.toolCallId}`),
      onToolStart: (event) => events.push(`start:${event.toolCallId}`),
    });

    expect(reply).toBe("Done");
    expect(track.max).toBe(2);
    expect(events.filter((event) => event.startsWith("start:"))).toHaveLength(
      2
    );
    expect(events.filter((event) => event.startsWith("end:"))).toHaveLength(2);
    expect(events.at(-1)).toBe("chunk:Done");

    // SAFETY: This test inspects the exact history messages appended by the turn.
    const history = session.getHistory() as ChatMessage[];
    expect(history[2]).toMatchObject({
      content: '{"message":"a"}',
      role: "tool",
      toolCallId: "call_a",
    });
    expect(history[3]).toMatchObject({
      content: '{"message":"b"}',
      role: "tool",
      toolCallId: "call_b",
    });
  });

  test("falls back to sequential execution when any tool is not parallelSafe", async () => {
    const track = { active: 0, max: 0 };

    const parallelTool = delayedTool("parallel_sample", {
      delayMs: 10,
      parallelSafe: true,
      track,
    });

    const sequentialTool = delayedTool("sequential_sample", {
      delayMs: 10,
      track,
    });

    const provider = createMockProvider([
      toolTurn([
        { arguments: { message: "a" }, id: "call_a", name: "parallel_sample" },
        {
          arguments: { message: "b" },
          id: "call_b",
          name: "sequential_sample",
        },
      ]),
      textReply("Done"),
    ]);

    const session = createAgentChatSession(
      {
        provider,
        tools: [parallelTool, sequentialTool],
      },
      {
        tools: [parallelTool, sequentialTool],
      }
    );

    await session.send("run mixed");

    expect(track.max).toBe(1);
  });

  test("rolls back incomplete tool turns when follow-up provider call fails", async () => {
    const provider = createMockProvider([
      toolTurn([
        { arguments: { message: "hi" }, id: "call_1", name: "sample" },
      ]),
    ]);

    const session = createAgentChatSession(
      { provider, tools: [sampleTool] },
      { tools: [sampleTool] }
    );

    await expect(session.send("say hi")).rejects.toThrow(
      "Unexpected provider call 2"
    );
    expect(session.getHistory()).toEqual([{ content: "say hi", role: "user" }]);
  });

  test("appends resolvePromptContext to the system prompt each turn", async () => {
    const systems: string[] = [];

    const provider: ProviderClient = {
      generateChat(input) {
        systems.push(input.system);

        return Promise.resolve(textReply("done"));
      },
      generateText() {
        return Promise.resolve({ content: "{}" });
      },
      name: "openai",
      streamChat(input, handlers) {
        systems.push(input.system);
        handlers.onChunk("done");

        return Promise.resolve(textReply("done"));
      },
    };

    const session = createAgentChatSession(
      { provider },
      {
        resolvePromptContext: () =>
          "# Active Task Plan\n- [pending] Ship (id: 1)",
      }
    );

    await session.send("hello");

    expect(systems[0]).toContain("[pending] Ship");
  });
});

describe("plugin tool discovery", () => {
  test.each(["send", "stream"])(
    "keeps session-scoped discoveries across turns and clears them on reset (%s)",
    async (mode) => {
      const snapshots: string[][] = [];
      let runs = 0;

      const mcp: ToolDefinition = {
        ...sampleTool,
        discoveryGroup: "filesystem",
        discoveryScope: "session",
        name: "filesystem__read_file",
        async run() {
          runs += 1;

          return { ok: true };
        },
      };

      const replies = [
        toolTurn([
          {
            arguments: { query: "read filesystem" },
            id: "discover",
            name: "find_tools",
          },
        ]),
        toolTurn([{ arguments: {}, id: "read", name: mcp.name }]),
        textReply("Done"),
        toolTurn([{ arguments: {}, id: "read_again", name: mcp.name }]),
        textReply("Done again"),
        textReply("Reset"),
      ];

      const generate = (input: GenerateChatInput) => {
        snapshots.push(input.tools?.map((tool) => tool.name) ?? []);

        return Promise.resolve(replies.shift()!);
      };

      const provider: ProviderClient = {
        generateChat: generate,
        generateText: async () => ({ content: "" }),
        name: "openai",
        async streamChat(input, handlers) {
          const result = await generate(input);
          handlers.onChunk(result.content);

          return result;
        },
      };

      const session = createAgentChatSession({
        provider,
        tools: [sampleTool, mcp],
      });

      if (mode === "stream") {
        await session.sendStream("Read the file", { onChunk() {} });
      } else {
        await session.send("Read the file");
      }

      await session.send("Read again");
      expect(snapshots[0]).toEqual(["sample", "find_tools"]);
      expect(snapshots[1]).toContain(mcp.name);
      expect(snapshots[3]).toContain(mcp.name);
      expect(runs).toBe(2);
      session.clear();
      await session.send("Hello");
      expect(snapshots[5]).toEqual(snapshots[0]);
    }
  );

  test.each(["send", "stream"])(
    "loads only requested definitions and resets next turn (%s)",
    async (mode) => {
      const snapshots: string[][] = [];
      let runs = 0;

      const plugin: ToolDefinition = {
        ...sampleTool,
        discoveryGroup: "workflows",
        name: "plugin_workflows__run_workflow",
        async run() {
          runs++;

          return { ok: true };
        },
      };

      const other = { ...plugin, name: "plugin_workflows__create_workflow" };

      const replies = [
        toolTurn([
          {
            arguments: { query: "run workflows" },
            id: "discover",
            name: "find_tools",
          },
        ]),
        toolTurn([{ arguments: {}, id: "run", name: plugin.name }]),
        textReply("Done"),
        textReply("Hello"),
      ];

      const generate = (input: GenerateChatInput) => {
        snapshots.push(input.tools?.map((tool) => tool.name) ?? []);

        return Promise.resolve(replies.shift()!);
      };

      const provider: ProviderClient = {
        generateChat: generate,
        generateText: async () => ({ content: "" }),
        name: "openai",
        streamChat: async (input, handlers) => {
          const result = await generate(input);
          handlers.onChunk(result.content);

          return result;
        },
      };

      const session = createAgentChatSession({
        provider,
        tools: [sampleTool, plugin, other],
      });

      if (mode === "send") {
        await session.send("Run my workflow");
      } else {
        await session.sendStream("Run my workflow", { onChunk() {} });
      }

      await session.send("Hello");
      expect(snapshots[0]).toEqual(["sample", "find_tools"]);
      expect(snapshots[1]).toEqual(["sample", "find_tools", plugin.name]);
      expect(snapshots[2]).toEqual(snapshots[1]);
      expect(snapshots[3]).toEqual(snapshots[0]);
      expect(runs).toBe(1);
    }
  );

  test("undiscovered calls, including the discovery batch, cannot execute", async () => {
    let runs = 0;

    const plugin: ToolDefinition = {
      ...sampleTool,
      discoveryGroup: "workflows",
      name: "plugin_workflows__run",
      async run() {
        runs++;

        return {};
      },
    };

    const session = createAgentChatSession({
      provider: createMockProvider([
        toolTurn([{ arguments: {}, id: "guess", name: plugin.name }]),
        toolTurn([
          {
            arguments: { query: "workflows" },
            id: "discover",
            name: "find_tools",
          },
          { arguments: {}, id: "early", name: plugin.name },
        ]),
        toolTurn([{ arguments: {}, id: "ready", name: plugin.name }]),
        textReply("Done"),
      ]),
      tools: [plugin],
    });

    await session.send("Run");
    expect(runs).toBe(1);

    const results = session
      .getHistory()
      .filter((message) => message.role === "tool");

    expect(results[0]?.content).toContain("Unknown tool");
    expect(results[2]?.content).toContain("Unknown tool");
  });
});

describe("plan mode", () => {
  function trackedTool(name: string, ran: string[]): ToolDefinition {
    return {
      description: name,
      name,
      run() {
        ran.push(name);

        return Promise.resolve({ ok: true });
      },
    };
  }

  test("runs only the plan mode tools and refuses the others", async () => {
    const ran: string[] = [];
    const reader = trackedTool("reader", ran);
    const writer = trackedTool("writer", ran);
    const toolResults: unknown[] = [];

    const provider = createMockProvider([
      toolTurn([
        { arguments: {}, id: "call_1", name: "writer" },
        { arguments: {}, id: "call_2", name: "reader" },
      ]),
      textReply("planned"),
    ]);

    const session = createAgentChatSession(
      { provider, tools: [reader, writer] },
      { planModeTools: new Set([reader]) }
    );

    const reply = await session.sendStream(
      { message: "Plan it", planMode: true },
      {
        onChunk: () => undefined,
        onToolEnd: (event) => toolResults.push(event.result),
      }
    );

    expect(reply).toBe("planned");
    expect(ran).toEqual(["reader"]);
    expect(toolResults[0]).toMatchObject({ error: expect.any(String) });

    // The next turn without plan mode runs every tool again.
    const nextProvider = [
      toolTurn([{ arguments: {}, id: "call_3", name: "writer" }]),
      textReply("done"),
    ];

    provider.generateChat = createMockProvider(nextProvider).generateChat;
    await session.send("Do it");
    expect(ran).toEqual(["reader", "writer"]);
  });

  test("refuses plan mode in a chat without plan mode tools", async () => {
    const provider = createMockProvider([textReply("never")]);
    const session = createAgentChatSession({ provider, tools: [sampleTool] });

    await expect(
      session.send({ message: "Plan it", planMode: true })
    ).rejects.toMatchObject({ status: 400 });
  });
});
