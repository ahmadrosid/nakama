import { describe, expect, test } from "bun:test";
import type {
  AddOrgMemberRequest,
  UpdateOrganizationRequest,
} from "@nakama/core/contract";
import { createInMemoryDatabaseAdapter } from "@nakama/db";
import { setupTestConfigDir } from "../../test-config-dir";
import { createMinimalHonoApp } from "../test-app-helpers";
import {
  extractSetCookies,
  loginUserSession,
  seedOrgAdmin,
} from "../test-session-helpers";

setupTestConfigDir("nakama-org-invites-test-");

const BASE = "http://localhost:4310";

const GUEST_PASSWORD = "guest-pass-1";

describe("org invite routes", () => {
  test("org admins list and revoke pending invites, members cannot", async () => {
    const { app, authService, databaseAdapter } = createMinimalHonoApp({
      databaseAdapter: createInMemoryDatabaseAdapter(),
    });

    const admin = await seedOrgAdmin(databaseAdapter, {
      authService,
      email: "admin@acme.com",
      orgId: "org_acme",
      userId: "user_admin",
    });

    const member = await seedOrgAdmin(databaseAdapter, {
      authService,
      email: "member@acme.com",
      orgId: "org_acme",
      role: "member",
      userId: "user_member",
    });

    await databaseAdapter.createOrgInvite({
      acceptedAt: null,
      createdAt: new Date().toISOString(),
      email: "guest@acme.com",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      id: "invite_1",
      invitedByUserId: "user_admin",
      orgId: "org_acme",
      revokedAt: null,
      role: "member",
      tokenHash: "hash_1",
    });

    const call = async (
      session: Awaited<ReturnType<typeof loginUserSession>>,
      method: "DELETE" | "GET",
      path: string
    ) =>
      await app.fetch(
        new Request(`${BASE}/v1/orgs/org_acme/invites${path}`, {
          headers: session.headers({ "X-CSRF-Token": session.csrfToken }),
          method,
        })
      );

    const adminSession = await loginUserSession(
      app,
      admin.email,
      admin.password,
      admin.orgId
    );

    const memberSession = await loginUserSession(
      app,
      member.email,
      member.password,
      member.orgId
    );

    expect((await call(memberSession, "GET", "")).status).toBe(403);
    expect((await call(memberSession, "DELETE", "/invite_1")).status).toBe(403);

    const listed = await call(adminSession, "GET", "");
    expect(listed.status).toBe(200);
    expect(await listed.json()).toMatchObject({
      invites: [{ email: "guest@acme.com", id: "invite_1" }],
    });

    expect((await call(adminSession, "DELETE", "/invite_1")).status).toBe(204);
    expect(await (await call(adminSession, "GET", "")).json()).toEqual({
      invites: [],
    });
  });
  test("an accepted invite waits for an org admin when approval is on", async () => {
    const { app, authService, databaseAdapter } = createMinimalHonoApp({
      databaseAdapter: createInMemoryDatabaseAdapter(),
    });

    const admin = await seedOrgAdmin(databaseAdapter, {
      authService,
      email: "admin@acme.com",
      orgId: "org_acme",
      userId: "user_admin",
    });

    const member = await seedOrgAdmin(databaseAdapter, {
      authService,
      email: "member@acme.com",
      orgId: "org_acme",
      role: "member",
      userId: "user_member",
    });

    const adminSession = await loginUserSession(
      app,
      admin.email,
      admin.password,
      admin.orgId
    );

    const memberSession = await loginUserSession(
      app,
      member.email,
      member.password,
      member.orgId
    );

    const call = (
      session: Awaited<ReturnType<typeof loginUserSession>>,
      method: string,
      path: string,
      body?: AddOrgMemberRequest | UpdateOrganizationRequest
    ) =>
      app.fetch(
        new Request(`${BASE}/v1/orgs/org_acme${path}`, {
          body: body === undefined ? undefined : JSON.stringify(body),
          headers: session.headers({
            "Content-Type": "application/json",
            "X-CSRF-Token": session.csrfToken,
          }),
          method,
        })
      );

    expect(
      (await call(adminSession, "PATCH", "", { memberApprovalRequired: true }))
        .status
    ).toBe(200);

    const acceptAs = async (name: string) => {
      await databaseAdapter.createOrgInvite({
        acceptedAt: null,
        createdAt: new Date().toISOString(),
        email: `${name}@acme.com`,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        id: `invite_${name}`,
        invitedByUserId: "user_admin",
        orgId: "org_acme",
        revokedAt: null,
        role: "member",
        tokenHash: authService.hashToken(`tok_${name}`),
      });

      return app.fetch(
        new Request(`${BASE}/v1/auth/accept-invite`, {
          body: JSON.stringify({
            password: GUEST_PASSWORD,
            token: `tok_${name}`,
          }),
          headers: { "Content-Type": "application/json" },
          method: "POST",
        })
      );
    };

    const accepted = await acceptAs("guest");

    // No session: the pending user cannot reach any org route
    expect(accepted.status).toBe(202);
    expect(accepted.headers.get("set-cookie")).toBeNull();
    expect(await accepted.json()).toMatchObject({ pending: true });
    expect(
      (await databaseAdapter.listAuditEvents({ action: "invite.accept" }))
        .events
    ).toMatchObject([{ actorMode: "anonymous", status: 202 }]);

    const listed = await call(adminSession, "GET", "/join-requests");
    const [request] = (await listed.json()).requests;
    expect(request).toMatchObject({ email: "guest@acme.com", role: "member" });

    const approve = `/join-requests/${request.userId}/approve`;
    expect((await call(memberSession, "POST", approve)).status).toBe(403);
    expect(
      await databaseAdapter.getOrgMember("org_acme", request.userId)
    ).toBeNull();

    expect((await call(adminSession, "POST", approve)).status).toBe(204);
    expect(
      (await databaseAdapter.getOrgMember("org_acme", request.userId))?.role
    ).toBe("member");

    const waiting = async () =>
      (await (await call(adminSession, "GET", "/join-requests")).json())
        .requests;

    await acceptAs("sam");
    const [sam] = await waiting();
    expect(
      (await call(adminSession, "DELETE", `/join-requests/${sam.userId}`))
        .status
    ).toBe(204);
    expect(await waiting()).toEqual([]);

    // Add member while the request waits: the request goes, approve has nothing left
    await acceptAs("kim");
    const [kim] = await waiting();
    expect(
      (
        await call(adminSession, "POST", "/members", {
          email: "kim@acme.com",
          name: "Kim",
          phone: "",
          role: "admin",
        })
      ).status
    ).toBe(201);
    expect(await waiting()).toEqual([]);
    expect(
      (await call(adminSession, "POST", `/join-requests/${kim.userId}/approve`))
        .status
    ).toBe(404);
  });
  test("an existing user with MFA joins through an invite and signs in through login", async () => {
    const { app, authService, databaseAdapter } = createMinimalHonoApp({
      databaseAdapter: createInMemoryDatabaseAdapter(),
    });

    await seedOrgAdmin(databaseAdapter, {
      authService,
      email: "admin@acme.com",
      orgId: "org_acme",
      userId: "user_admin",
    });

    const now = new Date().toISOString();

    const seedInvited = async (name: string) => {
      const user = await seedOrgAdmin(databaseAdapter, {
        authService,
        email: `${name}@home.com`,
        orgId: "org_home",
        password: GUEST_PASSWORD,
        userId: `user_${name}`,
      });

      await databaseAdapter.createOrgInvite({
        acceptedAt: null,
        createdAt: now,
        email: user.email,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        id: `invite_${name}`,
        invitedByUserId: "user_admin",
        orgId: "org_acme",
        revokedAt: null,
        role: "member",
        tokenHash: authService.hashToken(`tok_${name}`),
      });

      return user;
    };

    const accept = (name: string, password = GUEST_PASSWORD) =>
      app.fetch(
        new Request(`${BASE}/v1/auth/accept-invite`, {
          body: JSON.stringify({
            password,
            token: `tok_${name}`,
          }),
          headers: { "Content-Type": "application/json" },
          method: "POST",
        })
      );

    const totp = await seedInvited("totp");
    await databaseAdapter.updateUserMfa(
      totp.userId,
      {
        enabled: true,
        mfaTotpLastStep: null,
        pendingTotpSecretEnc: null,
        totpSecretEnc: "totp_secret_enc",
      },
      now
    );

    const passkey = await seedInvited("passkey");
    await databaseAdapter.createPasskey({
      counter: 0,
      createdAt: now,
      credentialId: "credential_passkey",
      id: "passkey_1",
      name: "Laptop",
      publicKey: "public_key",
      transports: [],
      userId: passkey.userId,
    });

    const plain = await seedInvited("plain");

    const wrongPassword = await accept("totp", "wrong-password");

    expect(wrongPassword.status).toBe(401);
    expect(extractSetCookies(wrongPassword)).toEqual([]);
    expect(
      await databaseAdapter.getOrgMember("org_acme", totp.userId)
    ).toBeNull();

    for (const user of [totp, passkey]) {
      const accepted = await accept(user.userId.replace("user_", ""));

      // Login asks for the second factor, so the invite must not skip it
      expect(accepted.status).toBe(200);
      expect(extractSetCookies(accepted)).toEqual([]);
      expect(await accepted.json()).toMatchObject({
        orgId: "org_acme",
        pending: false,
        signInRequired: true,
      });
      expect(
        (await databaseAdapter.getOrgMember("org_acme", user.userId))?.role
      ).toBe("member");
    }

    const accepted = await accept("plain");

    expect(accepted.status).toBe(200);
    expect(extractSetCookies(accepted)).not.toEqual([]);
    expect((await accepted.json()).signInRequired).toBeUndefined();
    expect(
      (await databaseAdapter.getOrgMember("org_acme", plain.userId))?.role
    ).toBe("member");

    const audited = (
      await databaseAdapter.listAuditEvents({ action: "invite.accept" })
    ).events;

    expect(
      Object.fromEntries(
        audited
          .filter((event) => event.outcome === "success")
          .map((event) => [event.actorUserId, event.actorMode])
      )
    ).toEqual({
      user_passkey: "anonymous",
      user_plain: "session",
      user_totp: "anonymous",
    });
  });

  test("a disabled user cannot accept an invite", async () => {
    const { app, authService, databaseAdapter } = createMinimalHonoApp({
      databaseAdapter: createInMemoryDatabaseAdapter(),
    });

    await seedOrgAdmin(databaseAdapter, {
      authService,
      email: "admin@acme.com",
      orgId: "org_acme",
      userId: "user_admin",
    });

    const now = new Date().toISOString();

    for (const name of ["disabled", "active"]) {
      await seedOrgAdmin(databaseAdapter, {
        authService,
        email: `${name}@home.com`,
        orgId: "org_home",
        password: GUEST_PASSWORD,
        userId: `user_${name}`,
      });

      await databaseAdapter.createOrgInvite({
        acceptedAt: null,
        createdAt: now,
        email: `${name}@home.com`,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        id: `invite_${name}`,
        invitedByUserId: "user_admin",
        orgId: "org_acme",
        revokedAt: null,
        role: "member",
        tokenHash: authService.hashToken(`tok_${name}`),
      });
    }

    expect(
      await databaseAdapter.disableUserUnlessLastAdmin("user_disabled", now)
    ).toBe(true);

    const accept = (name: string, password = GUEST_PASSWORD) =>
      app.fetch(
        new Request(`${BASE}/v1/auth/accept-invite`, {
          body: JSON.stringify({
            password,
            token: `tok_${name}`,
          }),
          headers: { "Content-Type": "application/json" },
          method: "POST",
        })
      );

    expect((await accept("disabled", "wrong-password")).status).toBe(401);

    const refused = await accept("disabled");

    expect(refused.status).toBe(403);
    expect(extractSetCookies(refused)).toEqual([]);
    expect(
      await databaseAdapter.getOrgMember("org_acme", "user_disabled")
    ).toBeNull();
    expect(
      (
        await databaseAdapter.getOrgInviteByTokenHash(
          authService.hashToken("tok_disabled")
        )
      )?.acceptedAt
    ).toBeNull();

    const accepted = await accept("active");

    expect(accepted.status).toBe(200);
    expect(
      (await databaseAdapter.getOrgMember("org_acme", "user_active"))?.role
    ).toBe("member");
  });
});
