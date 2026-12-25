import { describe, expect, test } from "bun:test";
import { createInMemoryDatabaseAdapter } from "@nakama/db";
import { setupTestConfigDir } from "../test-config-dir";
import { AgentService } from "./agent-service";
import { createDefaultProfile } from "./agent-service-test-fixtures";
import { sessionTurnRegistry } from "./session-turn-registry";

const ORG_ID = "org_test";

const USER = { id: "user_test" };

const access = { isPlatformAdmin: false, orgRole: null };

async function createService(): Promise<{
  db: ReturnType<typeof createInMemoryDatabaseAdapter>;
  service: AgentService;
}> {
  const db = createInMemoryDatabaseAdapter();
  await db.upsertProfile(createDefaultProfile());

  return { db, service: new AgentService(null, null, db) };
}

describe("the sub_agent chat cap", () => {
  setupTestConfigDir("nakama-sub-agent-cap-");

  test("sub_agent chats opened at the same time stop at the open-chat cap", async () => {
    const { db, service } = await createService();

    const parentId = await service.createSession(
      ORG_ID,
      "web",
      "profile_default",
      USER.id
    );

    const results = await Promise.allSettled(
      Array.from({ length: 6 }, (_, index) =>
        service.createChildSession(parentId, ORG_ID, `Topic ${index}`, access)
      )
    );

    expect(
      results.filter((result) => result.status === "fulfilled")
    ).toHaveLength(5);
    expect(await db.listChildSessions(parentId)).toHaveLength(5);
  });

  test("a sub_agent chat that fails to start is closed, so it holds no place", async () => {
    const { db, service } = await createService();

    const parentId = await service.createSession(
      ORG_ID,
      "web",
      "profile_default",
      USER.id
    );

    const failure = new Error("start failed");

    await expect(
      service.createChildSession(parentId, ORG_ID, "Broken", access, () =>
        Promise.reject(failure)
      )
    ).rejects.toBe(failure);

    const [child] = await db.listChildSessions(parentId);

    expect(child?.closedAt).toBeString();
  });

  test("a sub_agent chat whose turn does not start is closed", async () => {
    const { db, service } = await createService();

    const parentId = await service.createSession(
      ORG_ID,
      "web",
      "profile_default",
      USER.id
    );

    await service.createChildSession(parentId, ORG_ID, "Busy", access, () =>
      Promise.resolve(false)
    );

    const [child] = await db.listChildSessions(parentId);

    expect(child?.closedAt).toBeString();
  });

  test("in Code mode only running sub_agent chats count toward the cap", async () => {
    const { db, service } = await createService();
    const started: string[] = [];

    const parentId = await service.createSession(
      ORG_ID,
      "code",
      "profile_default",
      USER.id,
      { codingWorkspaceRoot: process.cwd() }
    );

    const start = (id: string) => {
      sessionTurnRegistry.beginTurn(id);
      started.push(id);

      return Promise.resolve(true);
    };

    try {
      // Six finished ones block nothing.
      for (let index = 0; index < 6; index += 1) {
        await service.createChildSession(
          parentId,
          ORG_ID,
          `Done ${index}`,
          access
        );
      }

      // Six started together: five run, the sixth is refused.
      const results = await Promise.allSettled(
        Array.from({ length: 6 }, (_, index) =>
          service.createChildSession(
            parentId,
            ORG_ID,
            `Run ${index}`,
            access,
            start
          )
        )
      );

      expect(
        results.filter((result) => result.status === "fulfilled")
      ).toHaveLength(5);
      expect(
        results.find((result) => result.status === "rejected")
      ).toMatchObject({ reason: { status: 400 } });

      // One ends, so the next one fits.
      sessionTurnRegistry.cancelTurn(started[0] ?? "");
      await service.createChildSession(parentId, ORG_ID, "Next", access, start);

      expect(await db.listChildSessions(parentId)).toHaveLength(12);
    } finally {
      for (const id of started) {
        sessionTurnRegistry.cancelTurn(id);
      }
    }
  });
});
