import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSqliteDatabase } from "./adapters/sqlite";

describe("SQLite session model persistence", () => {
  test("stores, updates, and clears a session model override", async () => {
    const database = await createSqliteDatabase(":memory:");
    const now = new Date().toISOString();

    try {
      await database.adapter.upsertOrganization({
        createdAt: now,
        id: "org_test",
        name: "Test",
        slug: "test",
        updatedAt: now,
      });
      await database.adapter.upsertProfile({
        createdAt: now,
        id: "profile_test",
        isDefault: true,
        isSuper: false,
        model: "provider-1::profile-model",
        name: "Test",
        orgId: "org_test",
        systemPrompt: "Test",
        updatedAt: now,
      });
      await database.adapter.upsertSession({
        agentQuestionnaire: null,
        agentTodos: [],
        channel: "web",
        createdAt: now,
        id: "session_test",
        model: "provider-1::chat-model",
        profileId: "profile_test",
        title: null,
        userId: null,
      });

      expect((await database.adapter.getSession("session_test"))?.model).toBe(
        "provider-1::chat-model"
      );

      expect(
        await database.adapter.updateSessionModel(
          "session_test",
          "provider-1::next-model"
        )
      ).toBe(true);
      expect((await database.adapter.getSession("session_test"))?.model).toBe(
        "provider-1::next-model"
      );

      expect(
        await database.adapter.updateSessionModel("session_test", null)
      ).toBe(true);
      expect(
        (await database.adapter.getSession("session_test"))?.model
      ).toBeNull();
      expect(
        await database.adapter.renameSessionTitle(
          "session_test",
          "Renamed chat"
        )
      ).toBe(true);
      expect(
        await database.adapter.updateSessionPinned("session_test", true)
      ).toBe(true);
      expect(await database.adapter.getSession("session_test")).toMatchObject({
        pinned: true,
        title: "Renamed chat",
      });

      expect(
        (await database.adapter.getSession("session_test"))?.thinkingEffort
      ).toBeNull();
      expect(
        await database.adapter.updateSessionThinkingEffort(
          "session_test",
          "high"
        )
      ).toBe(true);
      expect(
        (await database.adapter.getSession("session_test"))?.thinkingEffort
      ).toBe("high");
      expect(
        await database.adapter.updateSessionThinkingEffort("session_test", null)
      ).toBe(true);
      expect(
        (await database.adapter.getSession("session_test"))?.thinkingEffort
      ).toBeNull();

      expect(
        (await database.adapter.getSession("session_test"))?.permissionMode
      ).toBeNull();
      expect(
        await database.adapter.updateSessionPermissionMode(
          "session_test",
          "full"
        )
      ).toBe(true);
      expect(
        (await database.adapter.getSession("session_test"))?.permissionMode
      ).toBe("full");

      const changes = { added: 3, files: 2, removed: 1 };
      await database.adapter.updateSessionTurnChanges("session_test", changes, [
        { added: 3, diff: "diff", path: "a.txt", removed: 1 },
      ]);
      expect(
        await database.adapter.getSessionTurnFiles("session_test")
      ).toEqual([{ added: 3, diff: "diff", path: "a.txt", removed: 1 }]);
      expect(
        (await database.adapter.getSession("session_test"))?.turnChanges
      ).toEqual(changes);
      await database.adapter.updateSessionTurnChanges("session_test", null, []);
      expect(
        await database.adapter.getSessionTurnFiles("session_test")
      ).toBeNull();
      expect(
        (await database.adapter.getSession("session_test"))?.turnChanges
      ).toBeNull();

      // A mode a newer version stored must not widen what runs.
      await database.adapter.updateSessionPermissionMode(
        "session_test",
        // @ts-expect-error -- this version does not know the mode.
        "later"
      );
      expect(
        (await database.adapter.getSession("session_test"))?.permissionMode
      ).toBe("ask");
    } finally {
      database.close();
    }
  });

  test("summaries carry the coding agent id, the chat's model and its profile's", async () => {
    const root = mkdtempSync(join(tmpdir(), "session-summary-"));
    const filename = join(root, "nakama.sqlite");
    const database = await createSqliteDatabase(`file:${filename}`);
    const raw = new Database(filename);
    const now = new Date().toISOString();

    try {
      await database.adapter.upsertOrganization({
        createdAt: now,
        id: "org_test",
        name: "Test",
        slug: "test",
        updatedAt: now,
      });
      await database.adapter.upsertProfile({
        createdAt: now,
        id: "profile_test",
        isDefault: true,
        isSuper: false,
        model: "provider-1::profile-model",
        name: "Test",
        orgId: "org_test",
        systemPrompt: "Test",
        updatedAt: now,
      });

      const stored = {
        broken: "{",
        codex: '{"agent":"codex","settings":{"model":"m"}}',
        native: null,
        unknown: '{"agent":"retired-agent","settings":{}}',
      };

      for (const [id, codingAgent] of Object.entries(stored)) {
        await database.adapter.upsertSession({
          agentQuestionnaire: null,
          agentTodos: [],
          channel: "code",
          createdAt: now,
          id,
          model: id === "native" ? "provider-2::chat-model" : null,
          profileId: "profile_test",
          title: null,
          userId: null,
        });
        await database.adapter.appendMessagesForSession(id, [
          {
            createdAt: now,
            id: `msg_${id}`,
            payload: { content: "hello", role: "user" },
            seq: 0,
            sessionId: id,
          },
        ]);
        raw.run("UPDATE sessions SET coding_agent = ? WHERE id = ?", [
          codingAgent,
          id,
        ]);
      }

      const summaries = await database.adapter.listSessionSummaries(
        ["profile_test"],
        ["code"]
      );

      expect(
        Object.fromEntries(
          summaries.map(({ codingAgent, id, model, profileModel }) => [
            id,
            { codingAgent, model, profileModel },
          ])
        )
      ).toEqual({
        broken: {
          codingAgent: null,
          model: null,
          profileModel: "provider-1::profile-model",
        },
        codex: {
          codingAgent: "codex",
          model: null,
          profileModel: "provider-1::profile-model",
        },
        native: {
          codingAgent: null,
          model: "provider-2::chat-model",
          profileModel: "provider-1::profile-model",
        },
        unknown: {
          codingAgent: null,
          model: null,
          profileModel: "provider-1::profile-model",
        },
      });
    } finally {
      raw.close();
      database.close();
      rmSync(root, { force: true, recursive: true });
    }
  });

  test("an upgrade marks the code chats that already made a pull request", async () => {
    const root = mkdtempSync(join(tmpdir(), "session-pull-request-"));
    const url = `file:${join(root, "nakama.sqlite")}`;
    const now = new Date().toISOString();
    let database = await createSqliteDatabase(url);

    try {
      await database.adapter.upsertOrganization({
        createdAt: now,
        id: "org_test",
        name: "Test",
        slug: "test",
        updatedAt: now,
      });
      await database.adapter.upsertProfile({
        createdAt: now,
        id: "profile_test",
        isDefault: true,
        isSuper: false,
        model: null,
        name: "Test",
        orgId: "org_test",
        systemPrompt: "Test",
        updatedAt: now,
      });

      const commands = { created: "gh pr create --fill", viewed: "gh pr view" };

      for (const [id, command] of Object.entries(commands)) {
        await database.adapter.upsertSession({
          agentQuestionnaire: null,
          agentTodos: [],
          channel: "code",
          createdAt: now,
          id,
          model: null,
          profileId: "profile_test",
          title: null,
          userId: null,
        });

        const payloads = [
          {
            content: "",
            role: "assistant",
            toolCalls: [{ arguments: { command }, id: "call_1", name: "bash" }],
          },
          {
            content: '{"stdout":"https://github.com/acme/app/pull/12"}',
            name: "bash",
            role: "tool",
            toolCallId: "call_1",
          },
        ];

        await database.adapter.appendMessagesForSession(
          id,
          payloads.map((payload, seq) => ({
            createdAt: now,
            id: `msg_${id}_${seq}`,
            payload,
            seq,
            sessionId: id,
          }))
        );
      }

      await database.adapter.upsertSession({
        agentQuestionnaire: null,
        agentTodos: [],
        channel: "code",
        createdAt: now,
        id: "linked",
        model: null,
        profileId: "profile_test",
        title: null,
        userId: null,
      });
      await database.adapter.appendMessagesForSession("linked", [
        {
          createdAt: now,
          id: "msg_linked",
          payload: {
            content: "Fix https://github.com/acme/app/pull/9",
            role: "user",
          },
          seq: 0,
          sessionId: "linked",
        },
      ]);

      database.close();

      // A database from before the column, with one message that is not JSON.
      const raw = new Database(join(root, "nakama.sqlite"));
      raw.run("ALTER TABLE sessions DROP COLUMN pull_request_url");
      raw.run("ALTER TABLE sessions DROP COLUMN mentioned_pull_request_url");
      raw.run(
        "INSERT INTO session_messages (id, session_id, seq, payload, created_at) VALUES ('bad', 'viewed', 2, '{gh api', ?)",
        [now]
      );
      raw.close();

      database = await createSqliteDatabase(url);

      const columns = await database.adapter.listSessionSummaries(
        ["profile_test"],
        ["code"],
        { sessionId: "created" }
      );

      expect(columns[0]?.pullRequestUrl).toBe(
        "https://github.com/acme/app/pull/12"
      );

      const [linked] = await database.adapter.listSessionSummaries(
        ["profile_test"],
        ["code"],
        { sessionId: "linked" }
      );

      expect(linked?.pullRequestUrl).toBe("https://github.com/acme/app/pull/9");

      const check = new Database(join(root, "nakama.sqlite"));

      expect(
        check
          .query("SELECT id FROM sessions WHERE pull_request_url IS NOT NULL")
          .all()
      ).toEqual([{ id: "created" }]);
      check.close();
    } finally {
      database.close();
      rmSync(root, { force: true, recursive: true });
    }
  });

  test("writes the profile org on insert and follows a profile move on re-upsert", async () => {
    const root = mkdtempSync(join(tmpdir(), "session-org-"));
    const filename = join(root, "nakama.sqlite");
    const database = await createSqliteDatabase(`file:${filename}`);
    const raw = new Database(filename);
    const now = new Date().toISOString();

    try {
      const org = (id: string) =>
        database.adapter.upsertOrganization({
          createdAt: now,
          id,
          name: `Org ${id}`,
          slug: `org-${id}`,
          updatedAt: now,
        });

      const profile = (id: string, orgId: string) =>
        database.adapter.upsertProfile({
          createdAt: now,
          id,
          isDefault: false,
          isSuper: false,
          model: null,
          name: `Profile ${id}`,
          orgId,
          systemPrompt: "Test",
          updatedAt: now,
        });

      await org("org_a");

      await org("org_b");

      await profile("profile_org_a", "org_a");

      await profile("profile_org_b", "org_b");

      const record = {
        agentQuestionnaire: null,
        agentTodos: [],
        channel: "web",
        createdAt: now,
        id: "session_test",
        model: "provider-1::chat-model",
        profileId: "profile_org_a",
        title: null,
        userId: null,
      };

      await database.adapter.upsertSession(record);

      expect(
        raw.query("SELECT org_id FROM sessions WHERE id = 'session_test'").get()
      ).toEqual({ org_id: "org_a" });

      await database.adapter.upsertSession(record);

      expect(
        raw.query("SELECT org_id FROM sessions WHERE id = 'session_test'").get()
      ).toEqual({ org_id: "org_a" });

      await database.adapter.upsertSession({
        ...record,
        profileId: "profile_org_b",
      });

      expect(
        raw
          .query(
            "SELECT profile_id, org_id FROM sessions WHERE id = 'session_test'"
          )
          .get()
      ).toEqual({ org_id: "org_b", profile_id: "profile_org_b" });
    } finally {
      raw.close(true);
      database.release();
      rmSync(root, { force: true, recursive: true });
    }
  });
});
