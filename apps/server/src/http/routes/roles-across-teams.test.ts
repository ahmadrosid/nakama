import { describe, expect, test } from "bun:test";
import type {
  OrgPermission,
  UpdateOrgMemberRequest,
} from "@nakama/core/contract";
import { setupTestConfigDir } from "../../test-config-dir";
import { ORG_ID, setupCustomRoles } from "./custom-roles-test-fixtures";

setupTestConfigDir("nakama-roles-across-teams-test-");

const EXECUTIVE: OrgPermission[] = ["audit.read", "agents.create"];

async function setupTeams(isEnterprise?: () => Promise<boolean>) {
  const setup = await setupCustomRoles(undefined, isEnterprise);
  const { addPerson, addRole, app, db, login } = setup;

  const send = async (
    person: string,
    orgId: string,
    method: string,
    path: string,
    // oxlint-disable-next-line anti-slop/no-unknown-parameters -- Each route has its own body shape.
    body?: unknown
  ) => {
    const session = await login(person);

    return app.fetch(
      new Request(`http://localhost:4310${path}`, {
        body: body === undefined ? undefined : JSON.stringify(body),
        headers: {
          ...session.headers({
            "Content-Type": "application/json",
            "X-CSRF-Token": session.csrfToken,
          }),
          "X-Org-Id": orgId,
        },
        method,
      })
    );
  };

  const addTeam = async (name: string) => {
    const response = await send(
      "admin",
      ORG_ID,
      "POST",
      `/v1/orgs/${ORG_ID}/teams`,
      { name, requestId: `request_${name}`, slug: name }
    );

    expect(response.status).toBe(201);
    const { organization } = await response.json();

    return String(organization.id);
  };

  const patchMember = (
    person: string,
    orgId: string,
    userId: string,
    body: UpdateOrgMemberRequest
  ) =>
    send(person, orgId, "PATCH", `/v1/orgs/${orgId}/members/${userId}`, body);

  /** Reads the audit log and makes an agent, the two things executives do. */
  const executiveAccess = async (person: string, orgId: string) => [
    (await send(person, orgId, "GET", `/v1/orgs/${orgId}/audit-events`)).status,
    (await send(person, orgId, "POST", "/v1/profiles", { name: "New" })).status,
  ];

  const finance = await addTeam("finance");
  const operation = await addTeam("operation");
  await addRole("role_exec", EXECUTIVE);
  await addPerson("exec", "role_exec");

  return {
    ...setup,
    addPerson,
    addTeam,
    db,
    executiveAccess,
    finance,
    operation,
    patchMember,
    send,
  };
}

describe("roles across teams", () => {
  test("one parent role gives access only in the teams where it is given", async () => {
    const { addPerson, addRole, finance, operation, send } = await setupTeams();
    await addRole("role_auditor", ["audit.read"]);
    // Chat only in the parent, so the team role is the person's only access.
    await addRole("role_chat", []);
    await addPerson("a", "role_chat");

    const added = await send(
      "admin",
      finance,
      "POST",
      `/v1/orgs/${finance}/members`,
      {
        customRoleId: "role_auditor",
        email: "a@example.com",
        name: "A",
        role: "member",
      }
    );

    expect(added.status).toBe(201);

    const readsAudit = async (orgId: string) =>
      (await send("a", orgId, "GET", `/v1/orgs/${orgId}/audit-events`)).status;

    expect([
      await readsAudit(finance),
      await readsAudit(operation),
      await readsAudit(ORG_ID),
    ]).toEqual([200, 404, 403]);

    const listed = await send(
      "admin",
      finance,
      "GET",
      `/v1/orgs/${finance}/roles`
    );

    const { roles } = await listed.json();

    expect(
      roles.find((role: { id: string }) => role.id === "role_auditor")
    ).toMatchObject({ parentOrgName: expect.any(String) });
  });

  test("a team can use its parent's roles, but not change them or use another org's", async () => {
    const { addPerson, db, finance, operation, send } = await setupTeams();
    await addPerson("a");

    await db.createOrgRole({
      createdAt: "2026-01-01T00:00:00.000Z",
      id: "role_operation",
      name: "Operation",
      orgId: operation,
      permissions: ["audit.read"],
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    const add = (orgId: string, customRoleId: string) =>
      send("admin", orgId, "POST", `/v1/orgs/${orgId}/members`, {
        customRoleId,
        email: "a@example.com",
        name: "A",
        role: "member",
      });

    // A sibling's role, and a team's role in the parent.
    expect((await add(finance, "role_operation")).status).toBe(400);
    expect(
      (
        await send(
          "admin",
          ORG_ID,
          "PATCH",
          `/v1/orgs/${ORG_ID}/members/user_a`,
          { customRoleId: "role_operation" }
        )
      ).status
    ).toBe(400);

    const role = `/v1/orgs/${finance}/roles/role_exec`;

    expect(
      (
        await send("admin", finance, "PATCH", role, {
          name: "Mine",
          permissions: [],
        })
      ).status
    ).toBe(404);
    expect((await send("admin", finance, "DELETE", role)).status).toBe(404);

    // In use in a team, so the parent cannot delete it.
    expect((await add(finance, "role_exec")).status).toBe(201);
    await db.updateOrgMemberRole(ORG_ID, "user_exec", "member", null);

    const refused = await send(
      "admin",
      ORG_ID,
      "DELETE",
      `/v1/orgs/${ORG_ID}/roles/role_exec`
    );

    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toContain("finance");
  });

  test("a role in every team reaches current and later teams, and ends everywhere", async () => {
    const { addTeam, db, executiveAccess, finance, operation, patchMember } =
      await setupTeams();

    expect(await executiveAccess("exec", finance)).toEqual([404, 404]);
    expect(
      (await patchMember("admin", ORG_ID, "user_exec", { allTeams: true }))
        .status
    ).toBe(200);

    const later = await addTeam("later");

    for (const team of [finance, operation, later]) {
      expect(await executiveAccess("exec", team)).toEqual([200, 201]);
      expect(
        (await db.listAuditEvents({ limit: 100, orgId: team })).events
      ).toContainEqual(
        expect.objectContaining({
          action: "member.add",
          actorUserId: "user_admin",
          resourceId: "user_exec",
        })
      );
    }

    // The role follows the parent on the next request.
    await patchMember("admin", ORG_ID, "user_exec", { role: "member" });
    await patchMember("admin", ORG_ID, "user_exec", { customRoleId: null });
    expect(await executiveAccess("exec", finance)).toEqual([403, 201]);

    await patchMember("admin", ORG_ID, "user_exec", { allTeams: false });

    for (const team of [finance, operation, later]) {
      expect(await db.getOrgMember(team, "user_exec")).toBeNull();
    }

    expect(await db.getOrgMember(ORG_ID, "user_exec")).not.toBeNull();
  });

  test("removing the person from the parent, or making them an admin, ends team access", async () => {
    const { addPerson, db, finance, patchMember, send } = await setupTeams();
    await addPerson("boss");

    for (const userId of ["user_exec", "user_boss"]) {
      await patchMember("admin", ORG_ID, userId, { allTeams: true });
      expect(await db.getOrgMember(finance, userId)).not.toBeNull();
    }

    expect(
      (
        await send(
          "admin",
          ORG_ID,
          "DELETE",
          `/v1/orgs/${ORG_ID}/members/user_exec`
        )
      ).status
    ).toBe(204);
    await patchMember("admin", ORG_ID, "user_boss", { role: "admin" });

    expect(await db.getOrgMember(finance, "user_exec")).toBeNull();
    expect(await db.getOrgMember(finance, "user_boss")).toBeNull();
    expect(await db.getOrgMember(ORG_ID, "user_boss")).toMatchObject({
      allTeams: false,
      role: "admin",
    });
  });

  test("a role the team gave wins, and the parent role returns after it", async () => {
    const { db, finance, operation, patchMember, send } = await setupTeams();

    await send("admin", finance, "POST", `/v1/orgs/${finance}/members`, {
      email: "exec@example.com",
      name: "Exec",
      role: "admin",
    });
    await patchMember("admin", ORG_ID, "user_exec", { allTeams: true });

    expect(await db.getOrgMember(finance, "user_exec")).toMatchObject({
      fromParent: false,
      role: "admin",
    });

    // The team admin cannot change or remove what the parent gave.
    const inherited = `/v1/orgs/${operation}/members/user_exec`;
    expect(
      (await patchMember("admin", operation, "user_exec", { role: "admin" }))
        .status
    ).toBe(409);
    expect((await send("admin", operation, "DELETE", inherited)).status).toBe(
      409
    );

    expect(
      (
        await send(
          "admin",
          finance,
          "DELETE",
          `/v1/orgs/${finance}/members/user_exec`
        )
      ).status
    ).toBe(204);
    expect(await db.getOrgMember(finance, "user_exec")).toMatchObject({
      customRole: { id: "role_exec" },
      fromParent: true,
      role: "member",
    });
  });

  test("only a full admin of a parent can use it, for a member it can reach", async () => {
    const { addPerson, addRole, db, finance, patchMember } = await setupTeams();
    await addRole("role_people", ["members.manage", ...EXECUTIVE]);
    await addPerson("people", "role_people");
    await addPerson("plain");

    const statuses = [
      await patchMember("people", ORG_ID, "user_exec", { allTeams: true }),
      await patchMember("admin", ORG_ID, "user_plain", {
        allTeams: true,
        role: "admin",
      }),
      await patchMember("admin", finance, "user_admin", { allTeams: true }),
    ].map((response) => response.status);

    expect(statuses).toEqual([403, 400, 400]);

    // A person who manages people cannot change an every-team role either.
    await patchMember("admin", ORG_ID, "user_exec", { allTeams: true });
    expect(
      (
        await patchMember("people", ORG_ID, "user_exec", {
          customRoleId: "role_people",
        })
      ).status
    ).toBe(403);
    await patchMember("admin", ORG_ID, "user_exec", { allTeams: false });

    const team = await db.getOrganizationById(finance);
    await db.upsertOrganization({
      ...team!,
      allowedInviteDomains: ["finance.test"],
    });

    const blocked = await patchMember("admin", ORG_ID, "user_exec", {
      allTeams: true,
    });

    expect(blocked.status).toBe(400);
    expect((await blocked.json()).error).toContain("finance");
    expect(await db.getOrgMember(finance, "user_exec")).toBeNull();
  });

  test("losing automations deletes the webhook secrets in every team", async () => {
    const { addRole, automationService, db, finance, patchMember, send } =
      await setupTeams();

    await addRole("role_scheduler", ["automations.manage"]);

    const secrets = async () => {
      const [automation] = await db.listAutomationsForOrg(finance);

      return Boolean(await db.getAutomationWebhookSecret(automation!.id));
    };

    await automationService.create(finance, {
      description: "Report",
      name: "Report",
      prompt: "Report",
      trigger: { type: "webhook" },
    });
    const [automation] = await db.listAutomationsForOrg(finance);

    const give = async () => {
      await patchMember("admin", ORG_ID, "user_exec", {
        allTeams: true,
        customRoleId: "role_scheduler",
      });
      await db.putAutomationWebhookSecret({
        automationId: automation!.id,
        createdAt: "2026-01-01T00:00:00.000Z",
        createdByUserId: "user_exec",
        encryptedValue: "x",
      });
      expect(await secrets()).toBe(true);
    };

    await give();
    await patchMember("admin", ORG_ID, "user_exec", {
      customRoleId: "role_exec",
    });
    expect(await secrets()).toBe(false);

    await give();
    await patchMember("admin", ORG_ID, "user_exec", { allTeams: false });
    expect(await secrets()).toBe(false);

    await give();
    await send(
      "admin",
      ORG_ID,
      "PATCH",
      `/v1/orgs/${ORG_ID}/roles/role_scheduler`,
      { name: "Scheduler", permissions: [] }
    );
    expect(await secrets()).toBe(false);
  });

  test("when the license ends, people keep every team and nobody new gets it", async () => {
    let licensed = true;

    const { addPerson, addTeam, db, patchMember } = await setupTeams(
      async () => licensed
    );

    await addPerson("plain");
    await patchMember("admin", ORG_ID, "user_exec", { allTeams: true });

    licensed = false;
    const later = await addTeam("later");

    expect(await db.getOrgMember(later, "user_exec")).toMatchObject({
      customRole: { permissions: expect.arrayContaining(EXECUTIVE) },
    });
    expect(
      (await patchMember("admin", ORG_ID, "user_plain", { allTeams: true }))
        .status
    ).toBe(403);
    expect(
      (await patchMember("admin", ORG_ID, "user_exec", { allTeams: false }))
        .status
    ).toBe(200);
    expect(await db.getOrgMember(later, "user_exec")).toBeNull();
  });
});
