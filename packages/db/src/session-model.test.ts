import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CodeAgentSelection } from "@nakama/core";
import { createSqliteDatabase } from "./adapters/sqlite";
import type { StoredSessionRecord } from "./types";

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
    } finally {
      database.close();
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

  test("keeps a Code chat's coding agent as set at creation, and marks a damaged one", async () => {
    const root = mkdtempSync(join(tmpdir(), "session-agent-"));
    const filename = join(root, "nakama.db");
    const database = await createSqliteDatabase(`file:${filename}`);
    const raw = new Database(filename);
    const now = new Date().toISOString();

    const codingAgent = {
      agent: "codex",
      effort: "high",
      modelId: "gpt-x",
    } satisfies CodeAgentSelection;

    const record: StoredSessionRecord = {
      agentQuestionnaire: null,
      agentTodos: [],
      channel: "code",
      codingAgent,
      createdAt: now,
      id: "session_agent",
      model: null,
      profileId: "profile_agent",
      title: null,
      userId: null,
    };

    try {
      await database.adapter.upsertProfile({
        createdAt: now,
        id: "profile_agent",
        isSuper: false,
        model: null,
        name: "Agent",
        orgId: null,
        systemPrompt: "",
        updatedAt: now,
      });
      await database.adapter.upsertSession(record);
      await database.adapter.upsertSession({
        ...record,
        codingAgent: null,
        id: "session_native",
      });

      await database.adapter.upsertSession({
        ...record,
        codingAgent: { agent: "claude", modelId: "other" },
      });

      expect(
        (await database.adapter.getSession("session_agent"))?.codingAgent
      ).toEqual({ agent: "codex", effort: "high", modelId: "gpt-x" });
      expect(
        (await database.adapter.getSession("session_native"))?.codingAgent
      ).toBeNull();

      for (const damaged of ['{"agent":"gemini","modelId":"x"}', "not json"]) {
        raw
          .query("UPDATE sessions SET coding_agent = ? WHERE id = ?")
          .run(damaged, "session_agent");

        expect(
          (await database.adapter.getSession("session_agent"))?.codingAgent
        ).toBe("invalid");
      }
    } finally {
      raw.close(true);
      database.release();
      rmSync(root, { force: true, recursive: true });
    }
  });
});
