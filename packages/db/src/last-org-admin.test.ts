import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MEMBER_PERMISSIONS,
  resolveOrgPermissions,
} from "@nakama/core/contract";
import {
  createSqliteDatabase,
  createSqliteMemoryAdapter,
} from "./adapters/sqlite";
import type { DatabaseAdapter, OrgRole } from "./types";

const NOW = "2026-08-31T00:00:00.000Z";

async function seedOrgWithAdmins(
  db: DatabaseAdapter,
  roles: OrgRole[]
): Promise<string[]> {
  await db.upsertOrganization({
    createdAt: NOW,
    id: "org_a",
    name: "A",
    slug: "a",
    updatedAt: NOW,
  });

  const userIds: string[] = [];

  for (const [index, role] of roles.entries()) {
    const userId = `user_${index}`;
    await db.createUser({
      createdAt: NOW,
      email: `${userId}@example.com`,
      id: userId,
      passwordHash: "unused",
      updatedAt: NOW,
    });
    await db.upsertOrgMember({
      createdAt: NOW,
      orgId: "org_a",
      role,
      userId,
    });
    userIds.push(userId);
  }

  return userIds;
}

async function adminCount(db: DatabaseAdapter): Promise<number> {
  const members = await db.listOrgMembers("org_a");

  return members.filter((member) => member.role === "admin").length;
}

// The service checks the admin count before it writes, so two concurrent
// requests can both pass that check. These assert the guard that runs inside
// the statement instead.
describe("last org admin", () => {
  test("refuses to delete the only admin", async () => {
    const db = createSqliteMemoryAdapter();
    const [admin] = await seedOrgWithAdmins(db, ["admin"]);

    expect(await db.deleteOrgMember("org_a", admin!)).toBe(false);
    expect(await adminCount(db)).toBe(1);
  });

  test("refuses to demote the only admin", async () => {
    const db = createSqliteMemoryAdapter();
    const [admin] = await seedOrgWithAdmins(db, ["admin"]);

    expect(await db.updateOrgMemberRole("org_a", admin!, "member")).toBe(false);
    expect(await adminCount(db)).toBe(1);
  });

  test("allows the change while a second admin remains", async () => {
    const db = createSqliteMemoryAdapter();
    const [first] = await seedOrgWithAdmins(db, ["admin", "admin"]);

    expect(await db.updateOrgMemberRole("org_a", first!, "member")).toBe(true);
    expect(await adminCount(db)).toBe(1);
  });

  // disabled_at lives on users and never touches org_members, so a disabled
  // admin row must not count as usable coverage inside the statement.
  test("refuses to delete the last usable admin while a disabled admin row remains", async () => {
    const db = createSqliteMemoryAdapter();

    const [first, second, disabled] = await seedOrgWithAdmins(db, [
      "admin",
      "admin",
      "admin",
    ]);

    expect(await db.disableUserUnlessLastAdmin(disabled!, NOW)).toBe(true);

    // Two usable admins: the first removal is allowed.
    expect(await db.deleteOrgMember("org_a", first!)).toBe(true);

    // Only one usable admin is left; deleting it while a disabled admin row
    // remains would leave the org with no admin who can sign in.
    expect(await db.deleteOrgMember("org_a", second!)).toBe(false);
    expect(await adminCount(db)).toBe(2);
  });

  test("refuses to demote the last usable admin while a disabled admin row remains", async () => {
    const db = createSqliteMemoryAdapter();

    const [first, second, disabled] = await seedOrgWithAdmins(db, [
      "admin",
      "admin",
      "admin",
    ]);

    expect(await db.disableUserUnlessLastAdmin(disabled!, NOW)).toBe(true);

    expect(await db.updateOrgMemberRole("org_a", first!, "member")).toBe(true);

    expect(await db.updateOrgMemberRole("org_a", second!, "member")).toBe(
      false
    );
    expect(await adminCount(db)).toBe(2);
  });
});

async function usableAdminCount(db: DatabaseAdapter): Promise<number> {
  const members = await db.listOrgMembers("org_a");

  const admins = await Promise.all(
    members
      .filter((member) => member.role === "admin")
      .map((member) => db.getUserById(member.userId))
  );

  return admins.filter((user) => user && !user.disabledAt).length;
}

// disabled_at is install-wide, so the disable statement has to re-check every
// org the user administers. Each pair below is a race the service check alone
// lets through; whichever write lands second must be refused.
describe("disable last usable admin", () => {
  const cases: {
    name: string;
    first: (db: DatabaseAdapter, a: string, b: string) => Promise<boolean>;
    second: (db: DatabaseAdapter, a: string, b: string) => Promise<boolean>;
  }[] = [
    {
      first: (db, a) => db.disableUserUnlessLastAdmin(a, NOW),
      name: "disable A then remove B",
      second: (db, _a, b) => db.deleteOrgMember("org_a", b),
    },
    {
      first: (db, _a, b) => db.deleteOrgMember("org_a", b),
      name: "remove B then disable A",
      second: (db, a) => db.disableUserUnlessLastAdmin(a, NOW),
    },
    {
      first: (db, _a, b) => db.updateOrgMemberRole("org_a", b, "member"),
      name: "demote B then disable A",
      second: (db, a) => db.disableUserUnlessLastAdmin(a, NOW),
    },
    {
      first: (db, a) => db.disableUserUnlessLastAdmin(a, NOW),
      name: "disable A then disable B",
      second: (db, _a, b) => db.disableUserUnlessLastAdmin(b, NOW),
    },
  ];

  for (const { first, name, second } of cases) {
    test(`${name}: the second write is refused`, async () => {
      const db = createSqliteMemoryAdapter();

      const [a, b, disabled] = await seedOrgWithAdmins(db, [
        "admin",
        "admin",
        "admin",
      ]);

      expect(await db.disableUserUnlessLastAdmin(disabled!, NOW)).toBe(true);

      expect(await first(db, a!, b!)).toBe(true);
      expect(await second(db, a!, b!)).toBe(false);
      expect(await usableAdminCount(db)).toBe(1);
    });
  }

  test("disables a plain member", async () => {
    const db = createSqliteMemoryAdapter();
    const [, member] = await seedOrgWithAdmins(db, ["admin", "member"]);

    expect(await db.disableUserUnlessLastAdmin(member!, NOW)).toBe(true);
    expect((await db.getUserById(member!))?.disabledAt).toBe(NOW);
  });

  test("an archived org does not block the disable", async () => {
    const db = createSqliteMemoryAdapter();
    const [admin] = await seedOrgWithAdmins(db, ["admin"]);

    // The install refuses to archive its only live org.
    await db.upsertOrganization({
      createdAt: NOW,
      id: "org_b",
      name: "B",
      slug: "b",
      updatedAt: NOW,
    });

    expect(await db.tryMarkOrganizationArchived("org_a", NOW)).toBe(true);
    expect(await db.disableUserUnlessLastAdmin(admin!, NOW)).toBe(true);
  });

  test("refuses to disable the last usable platform admin", async () => {
    const db = createSqliteMemoryAdapter();

    for (const id of ["platform_a", "platform_b"]) {
      await db.createUser({
        createdAt: NOW,
        email: `${id}@example.com`,
        id,
        isPlatformAdmin: true,
        passwordHash: "unused",
        updatedAt: NOW,
      });
    }

    expect(await db.disableUserUnlessLastAdmin("platform_a", NOW)).toBe(true);
    expect(await db.disableUserUnlessLastAdmin("platform_b", NOW)).toBe(false);
    expect((await db.getUserById("platform_b"))?.disabledAt).toBeFalsy();
  });
});

// Erasing deletes admin rows and clears the platform flag, so it follows the
// same rule as a disable.
describe("erase last usable admin", () => {
  const erase = (db: DatabaseAdapter, id: string) =>
    db.eraseUser({
      email: `erased-${id}@deleted.invalid`,
      id,
      passwordHash: "unused",
      updatedAt: NOW,
    });

  test("refuses to erase the only usable admin and writes nothing", async () => {
    const db = createSqliteMemoryAdapter();
    const [admin, disabled] = await seedOrgWithAdmins(db, ["admin", "admin"]);

    expect(await db.disableUserUnlessLastAdmin(disabled!, NOW)).toBe(true);
    expect(await erase(db, admin!)).toBe(false);

    expect(await usableAdminCount(db)).toBe(1);
    expect((await db.getUserById(admin!))?.email).toBe(`${admin}@example.com`);
  });

  test("erases an admin while another usable admin remains", async () => {
    const db = createSqliteMemoryAdapter();
    const [first] = await seedOrgWithAdmins(db, ["admin", "admin"]);

    expect(await erase(db, first!)).toBe(true);
    expect(await adminCount(db)).toBe(1);
    expect((await db.getUserById(first!))?.disabledAt).toBe(NOW);
  });

  test("refuses to erase the last usable platform admin", async () => {
    const db = createSqliteMemoryAdapter();

    for (const id of ["platform_a", "platform_b"]) {
      await db.createUser({
        createdAt: NOW,
        email: `${id}@example.com`,
        id,
        isPlatformAdmin: true,
        passwordHash: "unused",
        updatedAt: NOW,
      });
    }

    expect(await erase(db, "platform_a")).toBe(true);
    expect(await erase(db, "platform_b")).toBe(false);
    expect(await db.getUserById("platform_b")).toMatchObject({
      disabledAt: null,
      isPlatformAdmin: true,
    });
  });
});

describe("custom org roles", () => {
  async function seedRole(db: DatabaseAdapter) {
    const [admin, member] = await seedOrgWithAdmins(db, ["admin", "member"]);
    await db.createOrgRole({
      createdAt: NOW,
      id: "role_a",
      name: "Auditor",
      orgId: "org_a",
      permissions: ["audit.read"],
      updatedAt: NOW,
    });
    await db.updateOrgMemberRole("org_a", member!, "member", "role_a");

    return { admin: admin!, member: member! };
  }

  test("a person whose role row is gone has no permissions", async () => {
    const { db, sqlite, release } = await openFileDatabase();
    const { member } = await seedRole(db);

    expect(
      resolveOrgPermissions(await db.getOrgMember("org_a", member))
    ).toEqual(["audit.read"]);
    sqlite.exec("DELETE FROM org_roles");
    expect(
      resolveOrgPermissions(await db.getOrgMember("org_a", member))
    ).toEqual([]);
    release();
  });

  test("the last admin cannot be moved to a custom role", async () => {
    const db = createSqliteMemoryAdapter();
    const { admin } = await seedRole(db);

    expect(
      await db.updateOrgMemberRole("org_a", admin, "member", "role_a")
    ).toBe(false);
  });

  test("two roles in an org cannot share a name", async () => {
    const db = createSqliteMemoryAdapter();
    await seedRole(db);

    expect(
      await db.createOrgRole({
        createdAt: NOW,
        id: "role_b",
        name: "AUDITOR",
        orgId: "org_a",
        permissions: [],
        updatedAt: NOW,
      })
    ).toBe(false);
  });

  test("an org with roles in use can be deleted for good", async () => {
    const db = createSqliteMemoryAdapter();
    await seedRole(db);

    expect(await db.deleteOrganization("org_a")).toBe(true);
    expect(await db.listOrgRoles("org_a")).toEqual([]);
  });

  test("an older database gets the role columns and keeps its members", async () => {
    const { db, path, release, sqlite } = await openFileDatabase();
    const [, member] = await seedOrgWithAdmins(db, ["admin", "member"]);
    sqlite.exec("DROP TABLE org_roles");

    for (const table of ["org_members", "org_invites", "org_join_requests"]) {
      sqlite.exec(`ALTER TABLE ${table} DROP COLUMN custom_role_id`);
    }

    for (const column of ["all_teams", "from_parent"]) {
      sqlite.exec(`ALTER TABLE org_members DROP COLUMN ${column}`);
    }

    release();
    const reopened = await createSqliteDatabase(`file:${path}`);

    expect(
      resolveOrgPermissions(
        await reopened.adapter.getOrgMember("org_a", member!)
      )
    ).toEqual([...MEMBER_PERMISSIONS]);
    expect(await reopened.adapter.getOrgMember("org_a", member!)).toMatchObject(
      { allTeams: false, fromParent: false }
    );
    reopened.release();
  });
});

async function openFileDatabase() {
  const directory = await mkdtemp(join(tmpdir(), "nakama-org-roles-"));
  const path = join(directory, "nakama.db");
  const database = await createSqliteDatabase(`file:${path}`);
  const sqlite = new Database(path);

  return {
    db: database.adapter,
    path,
    release() {
      sqlite.close();
      database.release();
    },
    sqlite,
  };
}
