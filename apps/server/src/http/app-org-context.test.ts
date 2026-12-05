import { describe, expect, test } from "bun:test";
import { loadLocalAuthToken } from "@nakama/core";
import { createInMemoryDatabaseAdapter } from "@nakama/db";
import { AuthService } from "../services/auth-service";
import { OrgService } from "../services/org-service";
import { setupTestConfigDir } from "../test-config-dir";
import { createHonoApp } from "./app";
import {
  buildSetupAuthBody,
  createPlatformAdminUser,
  seedLocalClientUser,
  withOrgId,
} from "./test-org-helpers";
import {
  cookieHeaderFromSetCookies,
  cookieValue,
  extractSetCookies,
  setupFreshInstallSession,
} from "./test-session-helpers";

setupTestConfigDir("nakama-http-app-test-");

function createServerOptions() {
  const databaseAdapter = createInMemoryDatabaseAdapter();
  const authService = new AuthService();

  // SAFETY: The test checks this response against the endpoint contract asserted below.
  return {
    agent: {
      assertSessionProfileAccess: async () => {},
      createSession: async () => "session_1",
      getProfile: async () => ({ profile: { id: "default" } }),
      getProfileAccess: async () => ({ isSuper: false, ownerUserId: null }),
      getSessionMessages: async () => ({
        channel: "web",
        contextUsage: null,
        messageMeta: [],
        messages: [],
        model: null,
        questionnaire: null,
        todos: [],
      }),
      getSessionQuestionnaire: async () => null,
      getSessionTodos: async () => [],
      getWhatsAppSettings: async () => ({ enabled: false }),
      listProfiles: async () => ({ profiles: [{ id: "default" }] }),
      listSessions: async (
        _orgId: string,
        profileId: string,
        channel: string
      ) => ({
        sessions: [{ id: `${profileId}-${channel}` }],
      }),
      listSkills: async () => ({ skills: [] }),
      providerConfigured: true,
      turns: {
        start: async (
          _sessionId: string,
          _orgId: string,
          input: { message: string }
        ) => ({
          done: Promise.resolve({
            kind: "done",
            reply: `reply:${input.message}`,
          }),
          status: "started",
        }),
      },
    } as any,
    authService,
    automationService: {} as any,
    databaseAdapter,
    mcpService: {} as any,
    orgService: new OrgService(databaseAdapter, authService),
    systemStatus: {
      getStatus: async () => ({ ok: true }),
    } as any,
    webDistDir: null,
    workerManager: {
      isValidWorker: () => true,
      startWorker: async () => {},
      stopWorker: async () => {},
    } as any,
  };
}

describe("createHonoApp", () => {
  describe("org context middleware", () => {
    test("organization list returns saved curator clocks and turn quota", async () => {
      const options = createServerOptions();
      const app = createHonoApp(options);

      const session = await setupFreshInstallSession(
        app,
        options.databaseAdapter
      );

      const saved = await app.fetch(
        new Request(`http://localhost:4310/v1/orgs/${session.orgId}`, {
          body: JSON.stringify({
            monthlyLlmTurnLimit: 500,
            skillsCuratorArchiveAfterDays: 120,
            skillsCuratorStaleAfterDays: 45,
          }),
          headers: session.headers({
            "Content-Type": "application/json",
            "X-CSRF-Token": session.csrfToken,
          }),
          method: "PATCH",
        })
      );

      expect(saved.status).toBe(200);
      await expect(saved.json()).resolves.toMatchObject({
        organization: {
          monthlyLlmTurnLimit: 500,
          skillsCuratorArchiveAfterDays: 120,
          skillsCuratorStaleAfterDays: 45,
        },
      });

      const listed = await app.fetch(
        new Request("http://localhost:4310/v1/auth/orgs", {
          headers: session.headers(),
        })
      );

      expect(listed.status).toBe(200);
      await expect(listed.json()).resolves.toMatchObject({
        orgs: [
          {
            id: session.orgId,
            monthlyLlmTurnLimit: 500,
            skillsCuratorArchiveAfterDays: 120,
            skillsCuratorStaleAfterDays: 45,
          },
        ],
      });
    });

    test("setup stores active org on the session", async () => {
      const options = createServerOptions();
      const app = createHonoApp(options);

      const setupResponse = await app.fetch(
        new Request("http://localhost:4310/v1/auth/setup", {
          body: JSON.stringify(buildSetupAuthBody()),
          headers: { "Content-Type": "application/json" },
          method: "POST",
        })
      );

      expect(setupResponse.status).toBe(201);

      // SAFETY: The test checks this response against the endpoint contract asserted below.
      const setupBody = (await setupResponse.json()) as {
        activeOrgId: string;
        orgId: string;
      };

      expect(setupBody.activeOrgId).toStartWith("org_");
      expect(setupBody.orgId).toBe(setupBody.activeOrgId);

      const response = await app.fetch(
        new Request("http://localhost:4310/v1/profiles", {
          headers: {
            Cookie: cookieHeaderFromSetCookies(
              extractSetCookies(setupResponse)
            ),
          },
        })
      );

      expect(response.status).toBe(200);
    });

    test("returns 400 when org context is missing on protected routes", async () => {
      const options = createServerOptions();
      const app = createHonoApp(options);
      const now = new Date().toISOString();
      await options.databaseAdapter.createUser({
        createdAt: now,
        email: "noorg@example.com",
        id: "user_no_org",
        passwordHash: await options.authService.hashPassword("password123"),
        updatedAt: now,
      });

      const loginResponse = await app.fetch(
        new Request("http://localhost:4310/v1/auth/login", {
          body: JSON.stringify({
            email: "noorg@example.com",
            password: "password123",
          }),
          headers: { "Content-Type": "application/json" },
          method: "POST",
        })
      );

      const response = await app.fetch(
        new Request("http://localhost:4310/v1/profiles", {
          headers: {
            Cookie: cookieHeaderFromSetCookies(
              extractSetCookies(loginResponse)
            ),
          },
        })
      );

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual({
        error: "Organization context required",
      });
    });

    test("returns 404 when org membership is missing", async () => {
      const options = createServerOptions();
      const app = createHonoApp(options);

      const session = await setupFreshInstallSession(
        app,
        options.databaseAdapter
      );

      const response = await app.fetch(
        new Request("http://localhost:4310/v1/profiles", {
          headers: withOrgId(session.headers(), "org_other"),
        })
      );

      expect(response.status).toBe(404);
      await expect(response.json()).resolves.toEqual({ error: "Not found" });
    });
  });

  describe("auth request bodies", () => {
    test("rejects wrong-typed setup fields before invoking auth services", async () => {
      const app = createHonoApp(createServerOptions());

      const response = await app.fetch(
        new Request("http://localhost:4310/v1/auth/setup", {
          body: JSON.stringify({
            admin: {
              email: "admin@example.com",
              name: true,
              password: "password123",
            },
            organization: { name: "Acme", slug: "acme" },
          }),
          headers: { "Content-Type": "application/json" },
          method: "POST",
        })
      );

      expect(response.status).toBe(400);
    });

    test("rejects missing required setup fields", async () => {
      const app = createHonoApp(createServerOptions());

      const response = await app.fetch(
        new Request("http://localhost:4310/v1/auth/setup", {
          body: JSON.stringify({
            admin: {
              email: "admin@example.com",
              name: "Admin",
            },
            organization: { name: "Acme", slug: "acme" },
          }),
          headers: { "Content-Type": "application/json" },
          method: "POST",
        })
      );

      expect(response.status).toBe(400);
    });
  });

  describe("platform admin routes", () => {
    test("allows profile list for org members but blocks profile management", async () => {
      const options = createServerOptions();
      const app = createHonoApp(options);
      await createPlatformAdminUser(
        options.databaseAdapter,
        options.authService
      );

      const platformLogin = await app.fetch(
        new Request("http://localhost:4310/v1/auth/login", {
          body: JSON.stringify({
            email: "platform@example.com",
            password: "password123",
          }),
          headers: { "Content-Type": "application/json" },
          method: "POST",
        })
      );

      expect(platformLogin.status).toBe(200);
      const platformCookies = extractSetCookies(platformLogin);

      const createOrgResponse = await app.fetch(
        new Request("http://localhost:4310/v1/platform/orgs", {
          body: JSON.stringify({
            admin: {
              email: "admin@acme.com",
              name: "Acme Admin",
              phone: "+628123456789",
            },
            name: "Acme",
            slug: "acme-platform-admin",
          }),
          headers: withOrgId(
            {
              Cookie: cookieHeaderFromSetCookies(platformCookies),
              "X-CSRF-Token": cookieValue(platformCookies, "nakama_csrf"),
            },
            ""
          ),
          method: "POST",
        })
      );

      expect(createOrgResponse.status).toBe(201);

      // SAFETY: The test checks this response against the endpoint contract asserted below.
      const created = (await createOrgResponse.json()) as {
        organization: { id: string };
        adminMember: { temporaryPassword: string };
      };

      const orgAdminLogin = await app.fetch(
        new Request("http://localhost:4310/v1/auth/login", {
          body: JSON.stringify({
            email: "admin@acme.com",
            password: created.adminMember.temporaryPassword,
          }),
          headers: { "Content-Type": "application/json" },
          method: "POST",
        })
      );

      expect(orgAdminLogin.status).toBe(200);
      const orgAdminCookies = extractSetCookies(orgAdminLogin);

      const orgHeaders = {
        Cookie: cookieHeaderFromSetCookies(orgAdminCookies),
        "X-Org-Id": created.organization.id,
      };

      const listResponse = await app.fetch(
        new Request("http://localhost:4310/v1/profiles", {
          headers: orgHeaders,
        })
      );

      expect(listResponse.status).toBe(200);

      const createProfileResponse = await app.fetch(
        new Request("http://localhost:4310/v1/profiles/default/move", {
          body: JSON.stringify({ organizationId: "other" }),
          headers: {
            ...orgHeaders,
            "Content-Type": "application/json",
            "X-CSRF-Token": cookieValue(orgAdminCookies, "nakama_csrf"),
          },
          method: "POST",
        })
      );

      expect(createProfileResponse.status).toBe(403);

      const soulResponse = await app.fetch(
        new Request("http://localhost:4310/v1/profiles/default/soul", {
          headers: orgHeaders,
        })
      );

      expect(soulResponse.status).toBe(403);

      const skillsResponse = await app.fetch(
        new Request("http://localhost:4310/v1/skills", { headers: orgHeaders })
      );

      expect(skillsResponse.status).toBe(200);
    });
    test("returns generic passkey options without authentication", async () => {
      const app = createHonoApp(createServerOptions());

      const response = await app.fetch(
        new Request("http://localhost:4310/v1/auth/passkey/login/options", {
          body: "{}",
          headers: { "Content-Type": "application/json" },
          method: "POST",
        })
      );

      expect(response.status).toBe(200);

      // SAFETY: The test checks this response against the endpoint contract asserted below.
      const body = (await response.json()) as {
        challenge: string;
        options: { allowCredentials?: unknown };
        totpEnabled?: unknown;
      };

      expect(body.challenge).toBeString();
      expect(body.options.allowCredentials).toBeUndefined();
      expect(body.totpEnabled).toBeUndefined();
    });
  });
});

test("Nakama Desktop starts its Cloud sign-in before it has an org", async () => {
  const options = createServerOptions();

  options.agent.nakamaCloudStatus = () => ({
    account: null,
    cloudUrl: null,
    needsSignIn: false,
    orgName: null,
    otherProviders: 0,
    signedIn: false,
  });
  options.agent.signOutNakamaCloud = async () => undefined;

  // A fresh desktop: the local user exists, no org yet (setup comes later).
  await seedLocalClientUser(options.databaseAdapter);
  const app = createHonoApp(options);
  const headers = { Authorization: `Bearer ${await loadLocalAuthToken()}` };

  const status = await app.fetch(
    new Request("http://localhost:4310/v1/nakama-cloud", { headers })
  );

  expect(status.status).toBe(200);

  const signOut = await app.fetch(
    new Request("http://localhost:4310/v1/nakama-cloud", {
      headers,
      method: "DELETE",
    })
  );

  expect(signOut.status).toBe(204);

  // It changes the default provider, so it is audited like other changes.
  expect(
    (await options.databaseAdapter.listAuditEvents()).events.map(
      (event) => event.action
    )
  ).toContain("provider.nakama_cloud_sign_out");
});

test("the desktop's Cloud status works for a local token in two or more orgs", async () => {
  const options = createServerOptions();

  options.agent.nakamaCloudStatus = () => ({
    account: null,
    cloudUrl: null,
    needsSignIn: false,
    orgName: null,
    otherProviders: 1,
    signedIn: false,
  });

  await seedLocalClientUser(options.databaseAdapter);

  // Two orgs: an org route needs X-Org-Id from this caller.
  for (const id of ["org_one", "org_two"]) {
    const now = new Date().toISOString();

    await options.databaseAdapter.upsertOrganization({
      allowedInviteDomains: [],
      createdAt: now,
      id,
      name: id,
      slug: id,
      updatedAt: now,
    });
    await options.databaseAdapter.upsertOrgMember({
      createdAt: now,
      orgId: id,
      role: "admin",
      userId: "user_local_client",
    });
  }

  const app = createHonoApp(options);
  const headers = { Authorization: `Bearer ${await loadLocalAuthToken()}` };

  const status = await app.fetch(
    new Request("http://localhost:4310/v1/nakama-cloud", { headers })
  );

  expect(status.status).toBe(200);
  expect(await status.json()).toMatchObject({ otherProviders: 1 });
});

test("Nakama Desktop signs its window in only for a one-person install signed in to Cloud", async () => {
  const options = createServerOptions();
  let signedIn = false;
  let needsSignIn = false;

  options.agent.nakamaCloudStatus = () => ({
    account: signedIn ? "ada@example.com" : null,
    cloudUrl: signedIn ? "https://withnakama.com" : null,
    needsSignIn,
    orgName: null,
    otherProviders: 0,
    signedIn,
  });

  await seedLocalClientUser(options.databaseAdapter);
  await createPlatformAdminUser(
    options.databaseAdapter,
    options.authService,
    "ada@example.com"
  );

  const app = createHonoApp(options);
  const headers = { Authorization: `Bearer ${await loadLocalAuthToken()}` };

  const ask = () =>
    app.fetch(
      new Request("http://localhost:4310/v1/nakama-cloud/session", {
        headers,
        method: "POST",
      })
    );

  const desktop = process.env.NAKAMA_DESKTOP;

  try {
    // A server that is not the desktop's has no such route.
    delete process.env.NAKAMA_DESKTOP;
    signedIn = true;
    expect((await ask()).status).toBe(404);

    process.env.NAKAMA_DESKTOP = "1";
    signedIn = false;
    expect((await ask()).status).toBe(409);

    // The cloud removed this computer: the saved account is not enough.
    signedIn = true;
    needsSignIn = true;
    expect((await ask()).status).toBe(409);

    needsSignIn = false;
    const response = await ask();

    expect(response.status).toBe(204);

    // The cookies open this computer's account, not the local client's.
    const cookie = response.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");

    const me = await app.fetch(
      new Request("http://localhost:4310/v1/auth/me", { headers: { cookie } })
    );

    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ email: "ada@example.com" });

    // An account with MFA keeps its own sign-in.
    const ada = await options.databaseAdapter.getUserByEmail("ada@example.com");

    if (!ada) {
      throw new Error("The person is missing.");
    }

    const setMfa = (enabled: boolean) =>
      options.databaseAdapter.updateUserMfa(
        ada.id,
        {
          enabled,
          mfaTotpLastStep: null,
          pendingTotpSecretEnc: null,
          totpSecretEnc: enabled ? "secret" : null,
        },
        new Date().toISOString()
      );

    await setMfa(true);
    expect((await ask()).status).toBe(409);
    await setMfa(false);
    expect((await ask()).status).toBe(204);

    // A second person: the app cannot know whose account to open.
    await createPlatformAdminUser(
      options.databaseAdapter,
      options.authService,
      "grace@example.com"
    );
    expect((await ask()).status).toBe(409);
  } finally {
    if (desktop === undefined) {
      delete process.env.NAKAMA_DESKTOP;
    } else {
      process.env.NAKAMA_DESKTOP = desktop;
    }
  }
});
