import { Database } from "bun:sqlite";
import { describe, expect, spyOn, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { createAgentChatSession } from "@nakama/agent";
import type {
  ChatMessage,
  GenerateChatInput,
  ProviderClient,
  ToolCall,
} from "@nakama/core";
import { extractPairedTurnArtifacts } from "@nakama/core/channel-artifacts";
import {
  createInMemoryDatabaseAdapter,
  createSqliteDatabase,
} from "@nakama/db";
import { setupTestConfigDir } from "../test-config-dir";
import { AgentService } from "./agent-service";
import {
  archiveSessionHistory,
  copySessionHistoryArchive,
  createReadSessionHistoryTool,
  loadSessionHistory,
  replaceSessionHistory,
  sessionHistoryArchivePath,
  wrapPersistedSession,
} from "./session-persistence";
import {
  historyWithTool,
  seedSession,
  summaryProvider,
} from "./session-persistence-test-helpers";

describe("session persistence", () => {
  setupTestConfigDir("nakama-history-archive-");

  test("records ordered chat tool outcomes without writing tool payloads to session steps", async () => {
    const path = `${process.env.NAKAMA_CONFIG_DIR}/session-steps.sqlite`;
    const database = await createSqliteDatabase(`file:${path}`);
    const db = database.adapter;

    try {
      // Simulate an existing install whose bootstrap schema predates the table.
      {
        using raw = new Database(path);
        raw.exec("DROP TABLE session_steps");
      }

      await database.reopen();

      const now = new Date().toISOString();
      await db.upsertOrganization({
        createdAt: now,
        id: "org_1",
        name: "Test organization",
        slug: "org-1",
        updatedAt: now,
      });
      await db.upsertProfile({
        createdAt: now,
        id: "profile",
        isDefault: true,
        isSuper: false,
        model: null,
        name: "Test profile",
        orgId: "org_1",
        systemPrompt: "",
        updatedAt: now,
      });
      // Platform tools such as todo_write attach only when the profile owns a tool.
      await db.upsertTool({
        createdAt: now,
        description: "Test tool",
        handlerConfig: { modulePath: "test.js" },
        handlerType: "javascript",
        id: "tool_seed",
        name: "test_tool",
        updatedAt: now,
      });
      await db.assignToolToProfile("profile", "tool_seed");
      const secret = "private test password";

      const toolCalls: ToolCall[] = [
        {
          arguments: {
            merge: false,
            todos: [{ content: secret, id: "one", status: "completed" }],
          },
          id: "first",
          name: "todo_write",
        },
        { arguments: { password: secret }, id: "second", name: "missing_tool" },
      ];

      let first = true;

      const provider: ProviderClient = {
        ...summaryProvider,
        generateChat(input) {
          if (!first) {
            return summaryProvider.generateChat(input);
          }

          first = false;

          return Promise.resolve({
            assistantMessage: { content: "", role: "assistant", toolCalls },
            content: "",
            toolCalls,
          });
        },
      };

      const service = new AgentService(null, null, db);
      Object.assign(service, {
        _providerConfigured: true,
        createHarnessForProfile: () => ({ provider }),
      });
      const sessionId = await service.createSession("org_1", "web", "profile");
      const session = await service.sessions.get(sessionId, "org_1");
      await session?.send({ message: "Plan the work" });
      const steps = await db.listSessionSteps("org_1", sessionId);

      expect(steps.map(({ toolName, outcome }) => [toolName, outcome])).toEqual(
        [
          ["todo_write", "success"],
          ["unknown_tool", "error"],
        ]
      );
      expect(steps[0]).toMatchObject({
        actor: "agent",
        orgId: "org_1",
        profileId: "profile",
        sessionId,
      });
      expect(Date.parse(steps[0].startedAt)).toBeLessThanOrEqual(
        Date.parse(steps[0].completedAt)
      );
      expect(
        await db.listSessionSteps("org_1", sessionId, steps[0].id)
      ).toEqual(steps.slice(1));
      expect(await db.listSessionSteps("other_org", sessionId)).toEqual([]);
      expect(
        await db.appendSessionStep({ ...steps[0], orgId: "other_org" })
      ).toBe(false);

      using raw = new Database(path);
      expect(
        JSON.stringify(raw.query("SELECT * FROM session_steps").all())
      ).not.toContain(secret);
      expect(() =>
        raw.exec("UPDATE session_steps SET outcome = 'success'")
      ).toThrow();
      expect(() => raw.exec("DELETE FROM session_steps")).toThrow();
      expect(() =>
        raw.exec(
          "INSERT OR REPLACE INTO session_steps SELECT * FROM session_steps"
        )
      ).toThrow();

      // A legacy profile id rename and a move to another org keep the steps.
      raw.exec("UPDATE session_steps SET profile_id = 'renamed'");
      raw.exec("UPDATE sessions SET org_id = 'org_2'");
      expect(await db.listSessionSteps("org_2", sessionId)).toHaveLength(2);
      expect(await db.listSessionSteps("org_1", sessionId)).toEqual([]);

      expect(await db.deleteSession(sessionId)).toBe(true);
      expect(raw.query("SELECT * FROM session_steps").all()).toEqual([]);
    } finally {
      database.close();
    }
  });

  test("cached sessions and history tools recheck eligibility before exposing history", async () => {
    const db = createInMemoryDatabaseAdapter();
    await seedSession(db, "retired");
    await seedSession(db, "target");
    await archiveSessionHistory(db, "org_1", "retired", historyWithTool());
    const tool = createReadSessionHistoryTool(db, "org_1", "retired");
    expect(await tool.run({}, {})).toMatchObject({
      content: expect.any(String),
    });
    const service = new AgentService(null, null, db);
    await db.upsertProfile({
      createdAt: "now",
      id: "profile",
      isDefault: true,
      isSuper: false,
      model: null,
      name: "Test",
      orgId: "org_1",
      systemPrompt: "",
      updatedAt: "now",
    });
    expect(await service.sessions.get("retired", "org_1")).not.toBeNull();
    const originalGet = db.getSession.bind(db);

    const read = spyOn(db, "getSession").mockImplementation((id) =>
      id === "retired" ? Promise.resolve(null) : originalGet(id)
    );

    try {
      expect(await service.sessions.get("retired", "org_1")).toBeNull();
      await expect(tool.run({}, {})).rejects.toThrow();
      await expect(
        copySessionHistoryArchive(db, "org_1", "retired", "target")
      ).rejects.toThrow();
    } finally {
      read.mockRestore();
    }
  });

  for (const stream of [false, true]) {
    test(`saves the user message before the provider fails (stream: ${stream})`, async () => {
      const db = createInMemoryDatabaseAdapter();
      await seedSession(db, "failed");

      const expected: ChatMessage[] = [
        { content: "Please help", role: "user" },
      ];

      let savedBeforeRequest: ChatMessage[] = [];

      const provider: ProviderClient = {
        ...summaryProvider,
        async generateChat() {
          savedBeforeRequest = await loadSessionHistory(db, "failed");
          throw new Error("Provider unavailable");
        },
      };

      const session = wrapPersistedSession(
        "failed",
        createAgentChatSession({ provider }),
        db
      );

      await expect(
        stream
          ? session.sendStream("Please help", { onChunk() {} })
          : session.send("Please help")
      ).rejects.toThrow("Provider unavailable");
      expect(savedBeforeRequest).toEqual(expected);
      expect(session.getHistory()).toEqual(expected);
      const saved = await loadSessionHistory(db, "failed");
      expect(saved).toEqual(expected);
      let nextMessages: readonly ChatMessage[] = [];

      const reopened = wrapPersistedSession(
        "failed",
        createAgentChatSession(
          {
            provider: {
              ...summaryProvider,
              generateChat(input) {
                nextMessages = [...input.messages];

                return summaryProvider.generateChat(input);
              },
            },
          },
          { initialHistory: saved }
        ),
        db
      );

      await reopened.send("Continue");
      expect(nextMessages[0]).toEqual(expected[0]);
      expect(await loadSessionHistory(db, "failed")).toHaveLength(3);
    });
  }

  for (const cancelled of [true]) {
    test(`handles a turn with no output (cancelled: ${cancelled})`, async () => {
      const db = createInMemoryDatabaseAdapter();
      await seedSession(db, "empty");
      const controller = new AbortController();

      const session = wrapPersistedSession(
        "empty",
        createAgentChatSession({
          provider: {
            ...summaryProvider,
            streamChat() {
              if (cancelled) {
                controller.abort();
              }

              return Promise.reject(new Error("Interrupted"));
            },
          },
        }),
        db
      );

      await expect(
        session.sendStream(
          "Keep my request",
          { onChunk() {} },
          { signal: controller.signal }
        )
      ).rejects.toThrow();
      expect(await loadSessionHistory(db, "empty")).toEqual([
        { content: "Keep my request", role: "user" },
      ]);
    });
  }

  for (const ignoresAbort of [false, true]) {
    test(`saves a stopped reply and reuses it after reopening (ignores abort: ${ignoresAbort})`, async () => {
      const db = createInMemoryDatabaseAdapter();
      await seedSession(db, "stopped");
      const controller = new AbortController();

      const provider: ProviderClient = {
        ...summaryProvider,
        async streamChat(input, handlers) {
          handlers.onThinking?.("Considering the request");
          handlers.onChunk("Partial ");
          handlers.onChunk("reply");
          controller.abort();

          if (!ignoresAbort) {
            input.signal?.throwIfAborted();
          }

          handlers.onChunk("late output");

          return summaryProvider.generateChat(input);
        },
      };

      const session = wrapPersistedSession(
        "stopped",
        createAgentChatSession({ provider }),
        db
      );

      await expect(
        session.sendStream(
          "Help me",
          { onChunk() {} },
          { signal: controller.signal }
        )
      ).rejects.toThrow();
      const stored = await loadSessionHistory(db, "stopped");
      expect(stored).toEqual([
        { content: "Help me", role: "user" },
        {
          content: "Partial reply",
          role: "assistant",
          thinking: "Considering the request",
          thinkingDurationMs: expect.any(Number),
        },
      ]);
      let nextMessages: readonly ChatMessage[] = [];

      const reopened = wrapPersistedSession(
        "stopped",
        createAgentChatSession(
          {
            provider: {
              ...summaryProvider,
              generateChat(input) {
                nextMessages = [...input.messages];

                return summaryProvider.generateChat(input);
              },
            },
          },
          { initialHistory: stored }
        ),
        db
      );

      await reopened.send("Continue");
      expect(nextMessages.slice(0, 2)).toEqual(stored);
      expect(await loadSessionHistory(db, "stopped")).toHaveLength(4);
    });
  }

  test("compaction replaces working history but preserves raw messages for scoped recovery", async () => {
    const db = createInMemoryDatabaseAdapter();
    await seedSession(db, "session_1");
    const original = historyWithTool();
    await replaceSessionHistory(db, "session_1", original);

    const session = createAgentChatSession(
      { provider: summaryProvider },
      {
        archiveHistory: (history) =>
          archiveSessionHistory(db, "org_1", "session_1", history),
        compaction: { contextWindow: 100_000, maxOutputTokens: 8192 },
        initialHistory: original,
      }
    );

    const wrapped = wrapPersistedSession("session_1", session, db);
    expect((await wrapped.compact({ force: true })).action).toBe("summarized");
    const working = await loadSessionHistory(db, "session_1");
    expect(working.length).toBeLessThan(original.length);
    expect(working.some((message) => message.role === "tool")).toBe(false);

    const archived = JSON.parse(
      await readFile(sessionHistoryArchivePath("org_1", "session_1"), "utf8")
    );

    expect(archived.messages).toEqual(original);
    const tool = createReadSessionHistoryTool(db, "org_1", "session_1");
    let content = "";
    let offset = 0;

    for (;;) {
      // SAFETY: The test fixture matches the contract used by this test.
      const page = (await tool.run(
        { limit: 17, offset, orgId: "other-org", sessionId: "other-session" },
        {}
      )) as { content: string; nextOffset: number; done: boolean };

      content += page.content;
      expect(page.nextOffset).toBeGreaterThan(offset);
      offset = page.nextOffset;

      if (page.done) {
        break;
      }
    }

    expect(JSON.parse(content).messages).toEqual(original);
    await wrapped.send("Another turn");
    await wrapped.compact({ force: true });

    const snapshots = (
      await readFile(sessionHistoryArchivePath("org_1", "session_1"), "utf8")
    )
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));

    expect(snapshots).toHaveLength(2);
    expect(snapshots[0].messages).toEqual(original);
    expect(snapshots[1].messages).toContainEqual({
      content: "Another turn",
      role: "user",
    });
    await expect(
      createReadSessionHistoryTool(db, "org_2", "session_1").run({}, {})
    ).rejects.toThrow();
    await expect(
      createReadSessionHistoryTool(db, "org_1", "session_2").run({}, {})
    ).rejects.toThrow();
  });

  test("a turn compacted between tool rounds is saved and reloads the same", async () => {
    const db = createInMemoryDatabaseAdapter();
    await seedSession(db, "long_turn");
    let round = 0;

    const session = createAgentChatSession(
      {
        provider: {
          ...summaryProvider,
          async streamChat() {
            round += 1;

            const toolCalls =
              round > 2
                ? []
                : [{ arguments: {}, id: `call_${round}`, name: "write_file" }];

            return {
              assistantMessage: {
                content: `step ${round}`,
                role: "assistant",
                toolCalls,
              },
              content: `step ${round}`,
              toolCalls,
            };
          },
        },
      },
      {
        archiveHistory: (history) =>
          archiveSessionHistory(db, "org_1", "long_turn", history),
        compaction: { contextWindow: 40_000, maxOutputTokens: 8000 },
        tools: [
          {
            description: "Writes",
            name: "write_file",
            parameters: { properties: {}, type: "object" },
            run: () =>
              Promise.resolve(
                round === 1
                  ? {
                      bytesWritten: 1,
                      note: "x".repeat(60_000),
                      path: "/work/artifacts/report.md",
                    }
                  : { error: "x".repeat(72_000) }
              ),
          },
        ],
      }
    );

    const wrapped = wrapPersistedSession("long_turn", session, db);
    await wrapped.sendStream("The goal", { onChunk() {} });

    const saved = await loadSessionHistory(db, "long_turn");
    expect(saved).toEqual([...session.getHistory()]);
    // File delivery and the web chat read the whole finished turn.
    expect(extractPairedTurnArtifacts(saved).map(({ path }) => path)).toEqual([
      "report.md",
    ]);

    // A chat reopened after a restart continues from the summary.
    const inputs: GenerateChatInput[] = [];

    const reopened = createAgentChatSession(
      {
        provider: {
          ...summaryProvider,
          generateChat(input) {
            inputs.push(input);

            return summaryProvider.generateChat(input);
          },
        },
      },
      {
        compaction: { contextWindow: 40_000, maxOutputTokens: 8000 },
        initialHistory: saved,
      }
    );

    await reopened.send("next");
    expect(inputs).toHaveLength(1);
    expect(inputs[0]?.messages.map(({ role }) => role)).toEqual([
      "assistant",
      "user",
      "assistant",
      "tool",
      "assistant",
      "user",
    ]);

    const archived = JSON.parse(
      await readFile(sessionHistoryArchivePath("org_1", "long_turn"), "utf8")
    );

    expect(archived.messages).toHaveLength(5);
    expect(archived.messages[2].content).toContain("x".repeat(60_000));
  });

  test("a failed archive leaves history and revision intact", async () => {
    const original = historyWithTool();

    const session = createAgentChatSession(
      { provider: summaryProvider },
      {
        archiveHistory() {
          throw new Error("Archive unavailable");
        },
        compaction: { contextWindow: 100_000, maxOutputTokens: 8192 },
        initialHistory: original,
      }
    );

    await expect(session.compact({ force: true })).rejects.toThrow();
    expect(session.getHistory()).toEqual(original);
    expect(session.getHistoryRevision()).toBe(0);
  });

  test.each(["send", "stream"])(
    "automatic %s pruning archives original output but not no-op turns",
    async (mode) => {
      const db = createInMemoryDatabaseAdapter();
      await seedSession(db, "automatic");
      const original = historyWithTool();
      original[2] = {
        content: "x".repeat(200_000),
        name: "read_file",
        role: "tool",
        toolCallId: "call",
      };

      const session = createAgentChatSession(
        { provider: summaryProvider },
        {
          archiveHistory: (history) =>
            archiveSessionHistory(db, "org_1", "automatic", history),
          compaction: { contextWindow: 100_000, maxOutputTokens: 8192 },
          initialHistory: original,
        }
      );

      if (mode === "stream") {
        await session.sendStream("Proceed", { onChunk() {} });
      } else {
        await session.send("Proceed");
      }

      const path = sessionHistoryArchivePath("org_1", "automatic");
      const first = await readFile(path, "utf8");
      expect(JSON.parse(first).messages).toEqual([
        ...original,
        { content: "Proceed", role: "user" },
      ]);
      expect(session.getHistory()[2]?.content.length).toBeLessThan(1000);
      await session.send("Continue");
      expect(await readFile(path, "utf8")).toBe(first);
    }
  );
});
