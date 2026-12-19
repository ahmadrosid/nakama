import { describe, expect, test } from "bun:test";
import { createInMemoryDatabaseAdapter } from "@nakama/db";
import { setupTestConfigDir } from "../test-config-dir";
import { AgentService } from "./agent-service";
import { createDefaultProfile } from "./agent-service-test-fixtures";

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
});
