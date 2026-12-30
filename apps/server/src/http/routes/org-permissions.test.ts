import { describe, expect, test } from "bun:test";
import {
  MEMBER_PERMISSIONS,
  ORG_PERMISSIONS,
  type OrgPermission,
  type UpdateTelegramSettingsRequest,
} from "@nakama/core/contract";
import {
  loadTelegramConfigFile,
  saveTelegramConfig,
} from "@nakama/core/telegram-config";
import { ENTERPRISE_AUDIT_ROUTES } from "../../enterprise";
import { updateMfaPolicy } from "../../services/mfa-config";
import { setupTestConfigDir } from "../../test-config-dir";
import { createAutomationTools } from "../../tools/automation-tools";
import { ORG_ID, setupOrgPermissions } from "./org-permissions-test-fixtures";

setupTestConfigDir("nakama-org-permissions-test-");

describe("org permissions", () => {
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
      { method: "GET", path: "/v1/skills" },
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
    ],
    "skills.review": [
      { method: "GET", path: `/v1/orgs/${ORG_ID}/skill-proposals` },
      { method: "GET", path: `/v1/orgs/${ORG_ID}/memory/history` },
      { method: "GET", path: `/v1/orgs/${ORG_ID}/curator/latest` },
    ],
  };

  for (const permission of ORG_PERMISSIONS) {
    test(`${permission} alone opens its own routes and no others`, async () => {
      const { call, pat } = await setupOrgPermissions([permission]);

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
    const { admin, call, pat } = await setupOrgPermissions();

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
    const { call, pat } = await setupOrgPermissions(["agents.manage"]);

    for (const id of ["private_agent", "super_agent"]) {
      expect((await call(pat, "GET", `/v1/profiles/${id}/tools`)).status).toBe(
        403
      );
    }
  });

  test("every permission together still does not open full-admin routes", async () => {
    const { call, pat } = await setupOrgPermissions([...ORG_PERMISSIONS]);

    for (const [method, path, body] of [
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

  test("the automation chat tools refuse a person without automations.manage", async () => {
    const { automationService, db } = await setupOrgPermissions([]);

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

  test("usage by person needs audit.read", async () => {
    for (const [permissions, people] of [
      [[], 0],
      [["audit.read"], 2],
    ] as const) {
      const { call, pat } = await setupOrgPermissions([...permissions]);

      const response = await call(
        pat,
        "GET",
        `/v1/orgs/${ORG_ID}/usage-summary`
      );

      expect(response.status).toBe(200);
      expect((await response.json()).people).toHaveLength(people);
    }
  });

  test("an owner without connections.manage can only take people off a channel", async () => {
    const { call, pat } = await setupOrgPermissions([]);
    const owner = { orgId: ORG_ID, profileId: "own_agent" };

    await saveTelegramConfig(owner, {
      allowedUserIds: "111,222",
      botToken: "123456:test",
    });

    const put = async (body: UpdateTelegramSettingsRequest) =>
      (
        await call(
          pat,
          "PUT",
          "/v1/settings/telegram?profileId=own_agent",
          body
        )
      ).status;

    for (const body of [
      {},
      { allowedUserIds: "111,333" },
      { allowedUserIds: "111", botToken: "654321:other" },
      { allowedUserIds: "111", pairedUserIds: "333" },
    ]) {
      expect([body, await put(body)]).toEqual([body, 403]);
    }

    expect(await put({ allowedUserIds: "111", profileId: "own_agent" })).toBe(
      200
    );
    expect((await loadTelegramConfigFile(owner))?.allowedUserIds).toEqual([
      111,
    ]);
    expect(
      (
        await call(
          pat,
          "POST",
          "/v1/settings/telegram/handshake?profileId=own_agent"
        )
      ).status
    ).toBe(403);
  });

  test("a member with an admin power must enroll when the MFA policy covers admins", async () => {
    // The first save with `required` covers every role, so set the roles before.
    await updateMfaPolicy({ enforcedRoles: ["admin"] });
    await updateMfaPolicy({ enabled: true, required: true });

    try {
      const strong = await setupOrgPermissions(["audit.read"]);
      const weak = await setupOrgPermissions(["automations.manage"]);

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

  // The enterprise build has these routes and its own tests.
  const openSource = test.skipIf(ENTERPRISE_AUDIT_ROUTES.length > 0);

  openSource("a custom role assignment is refused, not ignored", async () => {
    const { admin, call, db } = await setupOrgPermissions();
    const assignment = { roleId: "role_x" };

    for (const [method, path, body] of [
      ["PATCH", "members/user_pat", { assignment }],
      ["POST", "invites", { assignment, email: "a@b.co", role: "member" }],
      [
        "POST",
        "members",
        { assignment, email: "a@b.co", name: "A", role: "member" },
      ],
    ] as const) {
      expect([
        path,
        (await call(admin, method, `/v1/orgs/${ORG_ID}/${path}`, body)).status,
      ]).toEqual([path, 400]);
    }

    expect(await db.listOrgMembers(ORG_ID)).toHaveLength(2);
    expect(await db.getUserByEmail("a@b.co")).toBeNull();
    expect((await call(admin, "GET", `/v1/orgs/${ORG_ID}/roles`)).status).toBe(
      404
    );
  });
});
