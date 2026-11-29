import { describe, expect, test } from "bun:test";
import { createInMemoryDatabaseAdapter } from "@nakama/db";
import { AgentService } from "../../services/agent-service";
import { ProfileService } from "../../services/profile-service";
import { setupTestConfigDir } from "../../test-config-dir";
import { createMinimalHonoApp } from "../test-app-helpers";
import {
  loginUserSession,
  setupFreshInstallSession,
  type TestBrowserSession,
} from "../test-session-helpers";

setupTestConfigDir("nakama-profile-acp-settings-");

const BASE = "http://localhost:4310";

describe("profile acp-settings access", () => {
  async function setup() {
    const databaseAdapter = createInMemoryDatabaseAdapter();
    const profileService = new ProfileService(databaseAdapter);

    const reads: string[] = [];
    const writes: string[] = [];
    const canned = { settings: [] };
    const agentService = new AgentService(null, null, databaseAdapter);

    const { app, authService } = createMinimalHonoApp({
      agent: {
        getProfileAccess: (orgId: string, profileId: string) =>
          agentService.getProfileAccess(orgId, profileId),
        getAcpDraftSettings: (orgId: string, profileId: string) => {
          reads.push(`${orgId}/${profileId}`);

          return Promise.resolve(canned);
        },
        setAcpDraftSetting: (
          orgId: string,
          profileId: string,
          configId: string
        ) => {
          writes.push(`${orgId}/${profileId}/${configId}`);

          return Promise.resolve(canned);
        },
      },
      databaseAdapter,
    });

    // The fresh-install user manages the install as a platform admin.
    const platform = await setupFreshInstallSession(app, databaseAdapter);
    const orgId = platform.orgId!;

    const now = new Date().toISOString();
    const passwordHash = await authService.hashPassword("password123");
    await databaseAdapter.createUser({
      createdAt: now,
      email: "acp-member@example.com",
      id: "user_acp_member",
      passwordHash,
      updatedAt: now,
    });
    await databaseAdapter.upsertOrgMember({
      createdAt: now,
      orgId,
      role: "member",
      userId: "user_acp_member",
    });

    const member = await loginUserSession(
      app,
      "acp-member@example.com",
      "password123",
      orgId
    );

    // An org admin who is not the platform admin.
    await databaseAdapter.createUser({
      createdAt: now,
      email: "acp-admin@example.com",
      id: "user_acp_admin",
      passwordHash,
      updatedAt: now,
    });
    await databaseAdapter.upsertOrgMember({
      createdAt: now,
      orgId,
      role: "admin",
      userId: "user_acp_admin",
    });

    const admin = await loginUserSession(
      app,
      "acp-admin@example.com",
      "password123",
      orgId
    );

    // The org default agent belongs to no one.
    const orgOwned = await profileService.createProfile(orgId, {
      name: "Org agent",
    });

    // The fresh install ships a Super agent owned by no member.
    const superProfile = (await databaseAdapter.listProfilesForOrg(orgId)).find(
      (entry) => entry.isSuper
    );

    const superProfileId = superProfile!.id;

    // The member's own agent.
    const own = await profileService.createProfile(
      orgId,
      { name: "Member agent" },
      { ownerUserId: "user_acp_member", sharedWithTeam: false }
    );

    // Another member's private agent.
    await databaseAdapter.createUser({
      createdAt: now,
      email: "acp-other@example.com",
      id: "user_acp_other",
      passwordHash,
      updatedAt: now,
    });
    await databaseAdapter.upsertOrgMember({
      createdAt: now,
      orgId,
      role: "member",
      userId: "user_acp_other",
    });

    const other = await profileService.createProfile(
      orgId,
      { name: "Other agent" },
      { ownerUserId: "user_acp_other", sharedWithTeam: false }
    );

    const get = (session: TestBrowserSession, profileId: string) =>
      app.fetch(
        new Request(`${BASE}/v1/profiles/${profileId}/acp-settings`, {
          headers: session.headers({}, orgId),
        })
      );

    const put = (session: TestBrowserSession, profileId: string) =>
      app.fetch(
        new Request(`${BASE}/v1/profiles/${profileId}/acp-settings/mode`, {
          body: JSON.stringify({ value: "plan" }),
          headers: session.headers(
            {
              "Content-Type": "application/json",
              "X-CSRF-Token": session.csrfToken,
            },
            orgId
          ),
          method: "PUT",
        })
      );

    return {
      admin,
      get,
      member,
      orgOwned,
      other,
      own,
      platform,
      put,
      reads,
      superProfileId,
      writes,
    };
  }

  test("a member works with drafts of agents they can chat with", async () => {
    const { get, member, orgOwned, put } = await setup();

    // The org default agent is chat-visible; the pre-session composer of a
    // plain member reads and writes its drafts (#2315 kept this working).
    expect((await get(member, orgOwned.profile.id)).status).toBe(200);
    expect((await put(member, orgOwned.profile.id)).status).toBe(200);
  });

  test("a member cannot reach a private agent they cannot chat with", async () => {
    const { get, member, other, put, reads, writes } = await setup();

    expect((await get(member, other.profile.id)).status).toBe(403);
    expect((await put(member, other.profile.id)).status).toBe(403);
    // The guard runs before any settings access happens.
    expect(reads.length).toBe(0);
    expect(writes.length).toBe(0);
  });

  test("a member gets 403 for a profile id that does not exist", async () => {
    const { get, member, put } = await setup();

    expect((await get(member, "no-such-agent")).status).toBe(403);
    expect((await put(member, "no-such-agent")).status).toBe(403);
  });

  test("an org admin reads and writes drafts of agents they do not own", async () => {
    const { admin, get, other, put } = await setup();

    // Admins may work with every agent, so the draft routes treat them the
    // same as the owner here.
    expect((await get(admin, other.profile.id)).status).toBe(200);
    expect((await put(admin, other.profile.id)).status).toBe(200);
  });

  test("a member reads and writes their own agent's drafts", async () => {
    const { get, member, own, put, reads, writes } = await setup();

    const read = await get(member, own.profile.id);
    expect(read.status).toBe(200);

    const write = await put(member, own.profile.id);
    expect(write.status).toBe(200);

    expect(reads.some((entry) => entry.endsWith(own.profile.id))).toBe(true);
    expect(writes.length).toBe(1);
    expect(writes[0].endsWith(`${own.profile.id}/mode`)).toBe(true);
  });

  test("the platform admin reaches drafts they do not own", async () => {
    const { get, own, platform, put } = await setup();

    expect((await get(platform, own.profile.id)).status).toBe(200);
    expect((await put(platform, own.profile.id)).status).toBe(200);
  });

  test("a plain member gets 403 from a super agent's drafts", async () => {
    const { get, member, put, superProfileId } = await setup();

    expect((await get(member, superProfileId)).status).toBe(403);
    expect((await put(member, superProfileId)).status).toBe(403);
  });
});
