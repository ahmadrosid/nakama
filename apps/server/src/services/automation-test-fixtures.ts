import {
  createInMemoryDatabaseAdapter,
  type DatabaseAdapter,
} from "@nakama/db";

export const ORG_ID = "org_test";

export const PROFILE_ID = "profile_default";

/** Gives test people a member row, as every signed-in person has. */
export async function seedTestMembers(
  db: DatabaseAdapter,
  orgId: string,
  userIds: string[],
  role: "admin" | "member" = "member"
) {
  const now = new Date().toISOString();

  for (const userId of userIds) {
    if (!(await db.getUserById(userId))) {
      await db.createUser({
        createdAt: now,
        email: `${userId}@members.test`,
        id: userId,
        passwordHash: "x",
        updatedAt: now,
      });
    }

    if (!(await db.getOrgMember(orgId, userId))) {
      await db.upsertOrgMember({ createdAt: now, orgId, role, userId });
    }
  }
}

export async function createAutomationTestDb() {
  const db = createInMemoryDatabaseAdapter();
  const now = new Date().toISOString();

  await db.upsertOrganization({
    createdAt: now,
    id: ORG_ID,
    name: "Test Org",
    slug: "test-org",
    updatedAt: now,
  });

  await db.upsertProfile({
    createdAt: now,
    id: PROFILE_ID,
    isDefault: true,
    isSuper: false,
    model: null,
    name: "Default Bot",
    orgId: ORG_ID,
    systemPrompt: "",
    updatedAt: now,
  });

  await seedTestMembers(db, ORG_ID, [
    "user_a",
    "user_b",
    "user_c",
    "user_owner",
    "user_other",
  ]);

  return db;
}
