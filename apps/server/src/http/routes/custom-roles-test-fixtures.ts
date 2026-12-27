import type { OrgPermission } from "@nakama/core/contract";
import { createInMemoryDatabaseAdapter } from "@nakama/db";
import { AgentService } from "../../services/agent-service";
import { AuthService } from "../../services/auth-service";
import { AutomationService } from "../../services/automation-service";
import { OrgService } from "../../services/org-service";
import { createMinimalHonoApp } from "../test-app-helpers";
import { loginUserSession, seedOrgAdmin } from "../test-session-helpers";

export const ORG_ID = "org_test";

export const PASSWORD = "password123";

export async function setupCustomRoles(
  permissions?: OrgPermission[],
  isEnterprise: () => Promise<boolean> = async () => true
) {
  const db = createInMemoryDatabaseAdapter();
  const agent = new AgentService(null, null, db);

  const automationService = new AutomationService(db, {
    getUserTimezone: async () => "UTC",
  });

  const authService = new AuthService();

  const { app } = createMinimalHonoApp({
    agent,
    authService,
    automationService,
    // SAFETY: The permission check answers before a refused request reaches it.
    composioService: {} as never,
    databaseAdapter: db,
    orgService: new OrgService(
      db,
      authService,
      undefined,
      undefined,
      isEnterprise
    ),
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
    authService,
    automationService,
    call,
    db,
    login,
    pat: await login("pat"),
  };
}
