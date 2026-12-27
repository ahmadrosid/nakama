import { describe, expect, test } from "bun:test";
import {
  MEMBER_PERMISSIONS,
  ORG_PERMISSIONS,
  type OrgPermission,
} from "@nakama/core/contract";
import { createInMemoryDatabaseAdapter } from "@nakama/db";
import { AgentService } from "../../services/agent-service";
import { AutomationService } from "../../services/automation-service";
import { updateMfaPolicy } from "../../services/mfa-config";
import { setupTestConfigDir } from "../../test-config-dir";
import { createAutomationTools } from "../../tools/automation-tools";
import { createMinimalHonoApp } from "../test-app-helpers";
import { loginUserSession, seedOrgAdmin } from "../test-session-helpers";

setupTestConfigDir("nakama-custom-roles-test-");

const ORG_ID = "org_test";

const PASSWORD = "password123";

describe("custom roles", () => {
  const permissionRoutes: Record<
    OrgPermission,
    Array<{ body?: unknown; method: string; path: string }>
  > = {
    "agents.create": [
      { body: { name: "New" }, method: "POST", path: "/v1/profiles" },
      {
        body: { prompt: "Helps" },
        method: "POST",
        path: "/v1/profiles/with-super-nakama",
      },
      { body: {}, method: "POST", path: "/v1/profiles/own_agent/clone" },
      {
        body: { confirm: true, data: "AA==" },
        method: "POST",
        path: "/v1/profiles/pack/import",
      },
      {
        method: "POST",
        path: `/v1/orgs/${ORG_ID}/shared-agents/none/instance`,
      },
    ],
    "agents.manage": [
      { method: "GET", path: "/v1/profiles/shared_agent/tools" },
      {
        body: { automationsEnabled: false },
        method: "PUT",
        path: "/v1/profiles/shared_agent",
      },
    ],
    "audit.read": [
      { method: "GET", path: `/v1/orgs/${ORG_ID}/audit-events` },
      { method: "GET", path: `/v1/orgs/${ORG_ID}/llm-quota` },
    ],
    "automations.manage": [
      {
        body: {
          description: "x",
          name: "x",
          prompt: "x",
          trigger: { type: "manual" },
        },
        method: "POST",
        path: "/v1/automations",
      },
      {
        body: { name: "y", version: 1 },
        method: "PUT",
        path: "/v1/automations/auto_1",
      },
      { method: "POST", path: "/v1/automations/auto_1/webhook-secret" },
      { method: "DELETE", path: "/v1/automations/auto_1" },
    ],
    "connections.manage": [
      { method: "POST", path: "/v1/composio/toolkits/gmail/connect" },
      { method: "POST", path: "/v1/composio/toolkits/gmail/sync" },
      {
        body: {},
        method: "PUT",
        path: "/v1/settings/discord?profileId=own_agent",
      },
    ],
    "integrations.manage": [
      { method: "POST", path: "/v1/composio/toolkits/gmail/enable" },
      { body: {}, method: "POST", path: "/v1/plugins/none/enable" },
      { method: "GET", path: "/v1/notification-destinations" },
      { method: "GET", path: "/v1/tools/none/credentials" },
    ],
    "members.manage": [
      { method: "GET", path: `/v1/orgs/${ORG_ID}/members` },
      { method: "GET", path: `/v1/orgs/${ORG_ID}/invites` },
      { method: "GET", path: `/v1/orgs/${ORG_ID}/join-requests` },
      { method: "GET", path: `/v1/orgs/${ORG_ID}/roles` },
    ],
    "skills.review": [
      { method: "GET", path: `/v1/orgs/${ORG_ID}/skill-proposals` },
      { method: "GET", path: `/v1/orgs/${ORG_ID}/memory/history` },
      { method: "GET", path: `/v1/orgs/${ORG_ID}/curator/latest` },
    ],
  };

  async function setup(permissions?: OrgPermission[]) {
    const db = createInMemoryDatabaseAdapter();
    const agent = new AgentService(null, null, db);

    const automationService = new AutomationService(db, {
      getUserTimezone: async () => "UTC",
    });

    const { app, authService } = createMinimalHonoApp({
      agent,
      automationService,
      // SAFETY: The permission check answers before a refused request reaches it.
      composioService: {} as never,
      databaseAdapter: db,
      // SAFETY: As above.
      skillProposalService: {} as never,
    });

    await seedOrgAdmin(db, {
      authService,
      email: "admin@example.com",
      orgId: ORG_ID,
      userId: "user_admin",
    });

    const now = new Date().toISOString();

    const addPerson = async (id: string, customRoleId?: string) => {
      await db.createUser({
        createdAt: now,
        email: `${id}@example.com`,
        id: `user_${id}`,
        passwordHash: await authService.hashPassword(PASSWORD),
        updatedAt: now,
      });
      await db.upsertOrgMember({
        createdAt: now,
        customRoleId,
        orgId: ORG_ID,
        role: "member",
        userId: `user_${id}`,
      });
    };

    const addRole = async (id: string, granted: OrgPermission[]) => {
      await db.createOrgRole({
        createdAt: now,
        id,
        name: id,
        orgId: ORG_ID,
        permissions: granted,
        updatedAt: now,
      });

      return id;
    };

    await addPerson(
      "pat",
      permissions ? await addRole("role_pat", permissions) : undefined
    );

    const profile = {
      createdAt: now,
      isSuper: false,
      model: "openrouter/auto",
      orgId: ORG_ID,
      systemPrompt: "Help.",
      updatedAt: now,
    };

    await db.upsertProfile({
      ...profile,
      id: "shared_agent",
      isDefault: true,
      name: "Shared",
    });
    await db.upsertProfile({
      ...profile,
      id: "own_agent",
      name: "Own",
      ownerUserId: "user_pat",
      sharedWithTeam: false,
    });
    await db.upsertProfile({
      ...profile,
      id: "private_agent",
      name: "Private",
      ownerUserId: "user_admin",
      sharedWithTeam: false,
    });
    await db.upsertProfile({
      ...profile,
      id: "super_agent",
      isSuper: true,
      name: "Super",
    });

    await automationService.create(ORG_ID, {
      description: "Report",
      name: "Report",
      prompt: "Report",
      trigger: { type: "webhook" },
    });
    const [automation] = await db.listAutomationsForOrg(ORG_ID);

    const login = (id: string) =>
      loginUserSession(app, `${id}@example.com`, PASSWORD, ORG_ID);

    const call = async (
      session: Awaited<ReturnType<typeof login>>,
      method: string,
      path: string,
      // oxlint-disable-next-line anti-slop/no-unknown-parameters -- Each route has its own body shape.
      body?: unknown
    ) =>
      app.fetch(
        new Request(
          `http://localhost:4310${path.replace("auto_1", automation!.id)}`,
          {
            body: body === undefined ? undefined : JSON.stringify(body),
            headers: session.headers({
              "Content-Type": "application/json",
              "X-CSRF-Token": session.csrfToken,
            }),
            method,
          }
        )
      );

    return {
      addPerson,
      addRole,
      admin: await login("admin"),
      app,
      automationService,
      call,
      db,
      login,
      pat: await login("pat"),
    };
  }

  for (const permission of ORG_PERMISSIONS) {
    test(`${permission} alone opens its own routes and no others`, async () => {
      const { call, pat } = await setup([permission]);

      for (const [owner, routes] of Object.entries(permissionRoutes)) {
        for (const route of routes) {
          const response = await call(
            pat,
            route.method,
            route.path,
            route.body
          );

          expect([route.method, route.path, response.status === 403]).toEqual([
            route.method,
            route.path,
            owner !== permission,
          ]);
        }
      }
    });
  }

  test("a plain member and an admin keep the access they had", async () => {
    const { admin, call, pat } = await setup();

    for (const [permission, routes] of Object.entries(permissionRoutes)) {
      const memberMay = MEMBER_PERMISSIONS.some((key) => key === permission);

      for (const route of routes) {
        const member = await call(pat, route.method, route.path, route.body);

        expect([route.path, member.status === 403]).toEqual([
          route.path,
          !memberMay,
        ]);
      }
    }

    for (const permission of [
      "agents.manage",
      "audit.read",
      "integrations.manage",
      "members.manage",
      "skills.review",
    ] as const) {
      for (const route of permissionRoutes[permission]) {
        const response = await call(
          admin,
          route.method,
          route.path,
          route.body
        );

        expect([route.path, response.status]).not.toEqual([route.path, 403]);
      }
    }
  });

  test("agents.manage does not reach private agents or Super Nakama", async () => {
    const { call, pat } = await setup(["agents.manage"]);

    for (const id of ["private_agent", "super_agent"]) {
      expect((await call(pat, "GET", `/v1/profiles/${id}/tools`)).status).toBe(
        403
      );
    }
  });

  test("every permission together still does not open full-admin routes", async () => {
    const { call, pat } = await setup([...ORG_PERMISSIONS]);

    for (const [method, path, body] of [
      ["POST", `/v1/orgs/${ORG_ID}/roles`, { name: "x", permissions: [] }],
      [
        "PATCH",
        `/v1/orgs/${ORG_ID}/roles/role_pat`,
        { name: "x", permissions: [] },
      ],
      ["DELETE", `/v1/orgs/${ORG_ID}/roles/role_pat`, undefined],
      ["PATCH", `/v1/orgs/${ORG_ID}`, { name: "Mine" }],
      ["POST", `/v1/orgs/${ORG_ID}/teams`, {}],
      ["POST", "/v1/plugins/x/retained-data/delete", {}],
    ] as const) {
      expect([path, (await call(pat, method, path, body)).status]).toEqual([
        path,
        403,
      ]);
    }
  });

  test("the automation chat tools refuse a role without automations.manage", async () => {
    const { automationService, db } = await setup([]);

    // SAFETY: A refused tool never reaches the runner.
    const tools = createAutomationTools(automationService, {
      run: async () => ({ output: "ran" }),
    } as never);

    const [automation] = await db.listAutomationsForOrg(ORG_ID);

    const context = {
      orgId: ORG_ID,
      orgRole: "member" as const,
      profileId: "shared_agent",
      userId: "user_pat",
    };

    for (const [name, input] of [
      [
        "create_automation",
        {
          description: "x",
          name: "x",
          prompt: "x",
          trigger: { type: "manual" },
        },
      ],
      ["delete_automation", { automationId: automation!.id }],
      ["run_automation", { automationId: automation!.id }],
    ] as const) {
      const tool = tools.find((entry) => entry.name === name);
      // SAFETY: These tools read only the fields set above.
      await expect(
        (async () => tool!.run(input, context as never))()
      ).rejects.toMatchObject({ status: 403 });
    }

    expect(await db.listAutomationsForOrg(ORG_ID)).toHaveLength(1);
  });

  test("a person cannot give, edit or remove access above their own", async () => {
    const { addPerson, addRole, admin, call, db, login, pat } = await setup([
      "members.manage",
      "automations.manage",
    ]);

    await addRole("role_auditor", ["audit.read"]);
    await addRole("role_scheduler", ["automations.manage"]);
    await addPerson("auditor", "role_auditor");
    await addPerson("scheduler", "role_scheduler");
    await addPerson("plain");
    const members = `/v1/orgs/${ORG_ID}/members`;
    const invites = `/v1/orgs/${ORG_ID}/invites`;

    for (const [method, path, body] of [
      ["POST", invites, { email: "a@x.test", role: "admin" }],
      ["POST", invites, { email: "a@x.test", role: "member" }],
      [
        "POST",
        invites,
        { customRoleId: "role_auditor", email: "a@x.test", role: "member" },
      ],
      ["POST", members, { email: "a@x.test", name: "A", role: "admin" }],
      ["PATCH", `${members}/user_scheduler`, { role: "admin" }],
      ["PATCH", `${members}/user_scheduler`, { customRoleId: "role_auditor" }],
      ["PATCH", `${members}/user_auditor`, { name: "Renamed" }],
      ["PATCH", `${members}/user_admin`, { name: "Renamed" }],
      ["PATCH", `${members}/user_pat`, { customRoleId: "role_scheduler" }],
      ["DELETE", `${members}/user_auditor`, undefined],
      ["DELETE", `${members}/user_admin`, undefined],
    ] as const) {
      const response = await call(pat, method, path, body);
      expect([method, path, body, response.status]).toEqual([
        method,
        path,
        body,
        403,
      ]);
    }

    // A request that carries a stronger role needs a stronger approver too.
    await db.createUser({
      createdAt: "2026-01-01T00:00:00.000Z",
      email: "waiting@x.test",
      id: "user_waiting",
      passwordHash: "x",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    await db.createOrgJoinRequest({
      createdAt: "2026-01-02T00:00:00.000Z",
      customRoleId: "role_auditor",
      orgId: ORG_ID,
      role: "member",
      userId: "user_waiting",
    });
    const approve = `/v1/orgs/${ORG_ID}/join-requests/user_waiting/approve`;
    expect((await call(pat, "POST", approve)).status).toBe(403);
    expect((await call(admin, "POST", approve)).status).toBe(204);
    expect(await db.getOrgMember(ORG_ID, "user_waiting")).toMatchObject({
      customRole: { permissions: ["audit.read"] },
      role: "member",
    });

    // Within their own access they may do all of it.
    expect(
      (
        await call(pat, "POST", invites, {
          customRoleId: "role_scheduler",
          email: "b@x.test",
          role: "member",
        })
      ).status
    ).toBe(201);
    expect(
      (await call(pat, "PATCH", `${members}/user_pat`, { name: "Pat" })).status
    ).toBe(200);
    expect(
      (await call(pat, "DELETE", `${members}/user_scheduler`)).status
    ).toBe(204);
    await login("plain");
  });

  test("a role from another org is refused", async () => {
    const { admin, call, db } = await setup();
    const now = new Date().toISOString();
    await db.upsertOrganization({
      createdAt: now,
      id: "org_other",
      name: "Other",
      slug: "other",
      updatedAt: now,
    });
    await db.createOrgRole({
      createdAt: now,
      id: "role_other",
      name: "Other",
      orgId: "org_other",
      permissions: ["audit.read"],
      updatedAt: now,
    });

    const response = await call(
      admin,
      "PATCH",
      `/v1/orgs/${ORG_ID}/members/user_pat`,
      { customRoleId: "role_other" }
    );

    expect(response.status).toBe(400);
    expect(
      (await call(admin, "DELETE", `/v1/orgs/${ORG_ID}/roles/role_other`))
        .status
    ).toBe(404);
    expect((await db.getOrgMember(ORG_ID, "user_pat"))?.customRoleId).toBe(
      null
    );
  });

  test("an admin makes, gives, edits and deletes a role", async () => {
    const { admin, call, db, pat } = await setup();
    const roles = `/v1/orgs/${ORG_ID}/roles`;
    const member = `/v1/orgs/${ORG_ID}/members/user_pat`;

    const created = await call(admin, "POST", roles, {
      name: "Auditor",
      permissions: ["audit.read", "automations.manage"],
    });

    expect(created.status).toBe(201);
    const { role } = await created.json();

    for (const [name, status] of [
      ["AUDITOR", 409],
      ["Admin", 409],
      ["  ", 400],
      ["x".repeat(61), 400],
    ] as const) {
      expect([
        name,
        (await call(admin, "POST", roles, { name, permissions: [] })).status,
      ]).toEqual([name, status]);
    }

    expect(
      (
        await call(admin, "POST", roles, {
          name: "Bad",
          permissions: ["everything"],
        })
      ).status
    ).toBe(400);

    const audit = () => call(pat, "GET", `/v1/orgs/${ORG_ID}/audit-events`);
    expect((await audit()).status).toBe(403);
    await call(admin, "PATCH", member, { customRoleId: role.id });
    expect((await audit()).status).toBe(200);

    // A client that does not know custom roles must not widen one.
    await call(admin, "PATCH", member, { name: "Pat", role: "member" });
    expect((await db.getOrgMember(ORG_ID, "user_pat"))?.customRoleId).toBe(
      role.id
    );

    expect((await call(admin, "DELETE", `${roles}/${role.id}`)).status).toBe(
      409
    );

    const secret = {
      automationId: (await db.listAutomationsForOrg(ORG_ID))[0]!.id,
      createdAt: new Date().toISOString(),
      createdByUserId: "user_pat",
      encryptedValue: "x",
    };

    await db.putAutomationWebhookSecret(secret);

    const edited = await call(admin, "PATCH", `${roles}/${role.id}`, {
      name: "Reader",
      permissions: [],
    });

    // The open session loses access on its next request.
    expect(edited.status).toBe(200);
    expect((await audit()).status).toBe(403);
    expect(await db.getAutomationWebhookSecret(secret.automationId)).toBeNull();

    await call(admin, "PATCH", member, { role: "admin" });
    expect(await db.getOrgMember(ORG_ID, "user_pat")).toMatchObject({
      customRoleId: null,
      role: "admin",
    });
    expect((await call(admin, "DELETE", `${roles}/${role.id}`)).status).toBe(
      204
    );
  });

  test("an open invite keeps its role from being deleted and carries it in", async () => {
    const { addRole, admin, app, call, db } = await setup();
    await addRole("role_guest", []);

    const invited = await call(admin, "POST", `/v1/orgs/${ORG_ID}/invites`, {
      customRoleId: "role_guest",
      email: "guest@x.test",
      role: "member",
    });

    const { token } = await invited.json();
    const role = `/v1/orgs/${ORG_ID}/roles/role_guest`;
    expect((await call(admin, "DELETE", role)).status).toBe(409);

    const accepted = await app.fetch(
      new Request("http://localhost:4310/v1/auth/accept-invite", {
        body: JSON.stringify({ password: PASSWORD, token }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      })
    );

    expect(accepted.ok).toBe(true);
    const guest = await db.getUserByEmail("guest@x.test");
    expect((await db.getOrgMember(ORG_ID, guest!.id))?.customRoleId).toBe(
      "role_guest"
    );
  });

  test("a powerful custom role must enroll when the MFA policy covers admins", async () => {
    // The first save with `required` covers every role, so set the roles before.
    await updateMfaPolicy({ enforcedRoles: ["admin"] });
    await updateMfaPolicy({ enabled: true, required: true });

    try {
      const strong = await setup(["audit.read"]);
      const weak = await setup(["automations.manage"]);

      expect(
        (await strong.call(strong.pat, "GET", "/v1/profiles")).status
      ).toBe(403);
      expect((await weak.call(weak.pat, "GET", "/v1/profiles")).status).toBe(
        200
      );
    } finally {
      await updateMfaPolicy({ enabled: false, required: false });
    }
  });
});
