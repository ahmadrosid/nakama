import { describe, expect, test } from "bun:test";
import { setupTestConfigDir } from "../../test-config-dir";
import {
  ORG_ID,
  PASSWORD,
  setupCustomRoles,
} from "./custom-roles-test-fixtures";

setupTestConfigDir("nakama-custom-role-assignment-test-");

describe("custom role assignment", () => {
  test("a person cannot give, edit or remove access above their own", async () => {
    const { addPerson, addRole, admin, call, db, login, pat } =
      await setupCustomRoles(["members.manage", "automations.manage"]);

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

  test("a person cannot cancel an invite or join request above their own access", async () => {
    const { admin, call, db, pat } = await setupCustomRoles(["members.manage"]);
    const invites = `/v1/orgs/${ORG_ID}/invites`;
    const waiting = `/v1/orgs/${ORG_ID}/join-requests/user_waiting`;

    const { invite } = await (
      await call(admin, "POST", invites, {
        email: "boss@x.test",
        role: "admin",
      })
    ).json();

    await db.createUser({
      createdAt: "2026-01-01T00:00:00.000Z",
      email: "waiting@x.test",
      id: "user_waiting",
      passwordHash: "x",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    await db.createOrgJoinRequest({
      createdAt: "2026-01-02T00:00:00.000Z",
      orgId: ORG_ID,
      role: "admin",
      userId: "user_waiting",
    });

    for (const path of [`${invites}/${invite.id}`, waiting]) {
      expect((await call(pat, "DELETE", path)).status).toBe(403);
      expect((await call(admin, "DELETE", path)).status).toBe(204);
      expect((await call(pat, "DELETE", path)).status).toBe(404);
    }
  });

  test("a role from another org is refused", async () => {
    const { admin, call, db } = await setupCustomRoles();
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
    const { admin, call, db, pat } = await setupCustomRoles();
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
    const { addRole, admin, app, call, db } = await setupCustomRoles();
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
});
