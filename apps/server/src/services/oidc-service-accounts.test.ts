import { describe, expect, test } from "bun:test";
import {
  createService,
  ISSUER,
  loginOnce,
  seedInvite,
  seedOrg,
  seedUser,
} from "./oidc-test-helpers";

describe("OidcService accounts and invites", () => {
  test("does not link an account whose holder typed the email in, until a reset proves it", async () => {
    const { authService, databaseAdapter, orgService, provider, service } =
      await createService();

    const now = new Date().toISOString();
    await databaseAdapter.createUser({
      createdAt: now,
      email: "mallory@example.com",
      id: "user_mallory",
      passwordHash: await authService.hashPassword("password123"),
      updatedAt: now,
    });

    const resetToken = async (token: string) =>
      databaseAdapter.createPasswordResetToken({
        consumedAt: null,
        createdAt: now,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        id: token,
        tokenHash: authService.hashToken(token),
        userId: "user_mallory",
      });

    await resetToken("sent-to-old-address");
    await orgService.updateOwnProfile("user_mallory", {
      currentPassword: "password123",
      email: "boss@example.com",
    });

    const bossLogin = () =>
      loginOnce(service, provider, databaseAdapter, {
        claims: { email: "boss@example.com" },
        subject: "boss",
      });

    await expect(bossLogin()).rejects.toMatchObject({ status: 403 });
    expect(
      await databaseAdapter.getUserOidcIdentity(ISSUER, "boss")
    ).toBeNull();

    // A token mailed before the change proves nothing about the new address.
    await expect(
      orgService.resetPassword({
        newPassword: "password456",
        token: "sent-to-old-address",
      })
    ).rejects.toMatchObject({ status: 400 });

    await resetToken("sent-to-boss");
    await orgService.resetPassword({
      newPassword: "password456",
      token: "sent-to-boss",
    });

    expect((await bossLogin()).user.id).toBe("user_mallory");
  });

  test("member approval holds a new SSO user until an admin approves", async () => {
    const { databaseAdapter, orgService, provider, service } =
      await createService({ defaultOrgSlug: "acme" });

    await seedUser(databaseAdapter, "user_founder", "founder@example.com");
    await seedOrg(databaseAdapter, "acme", { memberApprovalRequired: true });

    // The second try finds the linked account and must be held as well.
    for (const _ of [1, 2]) {
      await expect(
        loginOnce(service, provider, databaseAdapter)
      ).rejects.toMatchObject({ status: 403 });
    }

    const user = (await databaseAdapter.getUserByEmail(
      "subject-1@example.com"
    ))!;

    expect(await databaseAdapter.getOrgMember("org_acme", user.id)).toBeNull();

    await orgService.approveJoinRequest("org_acme", user.id);

    expect((await loginOnce(service, provider, databaseAdapter)).user.id).toBe(
      user.id
    );
  });

  test("a rejected SSO user can ask again", async () => {
    const { databaseAdapter, orgService, provider, service } =
      await createService({ defaultOrgSlug: "acme" });

    await seedUser(databaseAdapter, "user_founder", "founder@example.com");
    await seedOrg(databaseAdapter, "acme", { memberApprovalRequired: true });

    const requests = async () =>
      (await orgService.listJoinRequests("org_acme")).requests;

    await expect(
      loginOnce(service, provider, databaseAdapter)
    ).rejects.toMatchObject({ status: 403 });

    const [first] = await requests();
    await orgService.rejectJoinRequest("org_acme", first!.userId);
    expect(
      await databaseAdapter.getUserOidcIdentity(ISSUER, "subject-1")
    ).toBeNull();

    await expect(
      loginOnce(service, provider, databaseAdapter)
    ).rejects.toMatchObject({ status: 403 });
    expect(await requests()).toHaveLength(1);
  });

  test("skips an invite to an archived org and joins the default org", async () => {
    const { databaseAdapter, provider, service } = await createService({
      defaultOrgSlug: "acme",
    });

    await seedUser(databaseAdapter, "user_founder", "founder@example.com");
    await seedOrg(databaseAdapter, "acme");
    await seedOrg(databaseAdapter, "gone", {
      archivedAt: new Date().toISOString(),
    });
    await seedInvite(databaseAdapter, "gone", "subject-1@example.com");

    const { user } = await loginOnce(service, provider, databaseAdapter);

    expect(
      await databaseAdapter.getOrgMember("org_acme", user.id)
    ).toBeTruthy();
  });

  test("a later invite is applied at the next SSO sign-in", async () => {
    const { databaseAdapter, provider, service } = await createService({
      defaultOrgSlug: "acme",
    });

    await seedUser(databaseAdapter, "user_founder", "founder@example.com");
    await seedOrg(databaseAdapter, "acme");
    await seedOrg(databaseAdapter, "second");

    const { user } = await loginOnce(service, provider, databaseAdapter);
    await seedInvite(databaseAdapter, "second", "subject-1@example.com");
    await loginOnce(service, provider, databaseAdapter);

    expect(
      (await databaseAdapter.getOrgMember("org_second", user.id))?.role
    ).toBe("member");
    expect(
      await databaseAdapter.listPendingOrgInvites(
        "org_second",
        new Date().toISOString()
      )
    ).toEqual([]);
  });

  test("a failure part way leaves no half-made account", async () => {
    const { databaseAdapter } = await createService();
    const now = new Date().toISOString();

    // The last write fails: this identity id is taken.
    await databaseAdapter.upsertUserOidcIdentity({
      createdAt: now,
      email: null,
      id: "identity_half",
      issuer: ISSUER,
      subject: "someone",
      updatedAt: now,
      userId: "user_someone",
    });

    await expect(
      databaseAdapter.createOidcUser({
        identity: {
          createdAt: now,
          email: "half@example.com",
          id: "identity_half",
          issuer: ISSUER,
          subject: "half",
          updatedAt: now,
          userId: "user_half",
        },
        member: {
          createdAt: now,
          orgId: "org_acme",
          role: "member",
          userId: "user_half",
        },
        needsApproval: false,
        user: {
          createdAt: now,
          email: "half@example.com",
          id: "user_half",
          passwordHash: "x",
          updatedAt: now,
        },
      })
    ).rejects.toThrow();
    expect(await databaseAdapter.getUserByEmail("half@example.com")).toBeNull();
  });
});
