import { describe, expect, test } from "bun:test";
import type { ToolContext } from "@nakama/core";
import { AutomationRunner } from "../services/automation-runner";
import { AutomationService } from "../services/automation-service";
import {
  createAutomationTestDb as createTestDb,
  ORG_ID,
  PROFILE_ID,
  seedTestMembers,
} from "../services/automation-test-fixtures";
import { createAutomationTools } from "./automation-tools";

const TOOL_CONTEXT = {
  orgId: ORG_ID,
  orgRole: "member",
  profileId: PROFILE_ID,
} satisfies ToolContext;

function getTool(
  service: AutomationService,
  runner: AutomationRunner,
  name:
    | "create_automation"
    | "delete_automation"
    | "list_automations"
    | "run_automation"
) {
  const tool = createAutomationTools(service, runner).find(
    (entry) => entry.name === name
  );

  if (!tool) {
    throw new Error(`${name} tool not found`);
  }

  return tool;
}

describe("automation tools on an admin-only agent", () => {
  const SUPER_ID = "profile_super";

  async function setup(agent: "super" | "mailbox" | "private" | "shared") {
    const db = await createTestDb();
    const now = new Date().toISOString();
    let orgId = ORG_ID;
    let profileId = PROFILE_ID;

    if (agent === "super") {
      profileId = SUPER_ID;
      await db.upsertProfile({
        createdAt: now,
        id: SUPER_ID,
        isDefault: false,
        isSuper: true,
        model: null,
        name: "Super Nakama",
        orgId: ORG_ID,
        systemPrompt: "",
        updatedAt: now,
      });
    } else if (agent === "private") {
      profileId = "profile_private";
      await db.upsertProfile({
        createdAt: now,
        id: profileId,
        isDefault: false,
        isSuper: false,
        model: null,
        name: "Private",
        orgId: ORG_ID,
        ownerUserId: "user_owner",
        sharedWithTeam: false,
        systemPrompt: "",
        updatedAt: now,
      });
    } else {
      await db.upsertTool({
        createdAt: now,
        description: "Mailbox",
        handlerConfig: {},
        handlerType: "builtin",
        id: "tool_email",
        name: "email",
        updatedAt: now,
      });

      const sourceId = agent === "shared" ? "profile_source" : PROFILE_ID;

      if (agent === "shared") {
        orgId = "org_team";
        profileId = "profile_shared";
        await db.upsertOrganization({
          createdAt: now,
          id: orgId,
          name: "Team",
          parentOrgId: ORG_ID,
          slug: "team",
          updatedAt: now,
        });
        await db.upsertProfile({
          createdAt: now,
          id: sourceId,
          isDefault: false,
          isSuper: false,
          model: null,
          name: "Source",
          orgId: ORG_ID,
          systemPrompt: "",
          updatedAt: now,
        });
        await db.publishOrgSharedResource({
          createdAt: now,
          id: "agent_publication",
          orgId: ORG_ID,
          resourceId: sourceId,
          resourceKind: "agent",
          updatedAt: now,
        });
        await db.createSharedAgentInstance(
          orgId,
          "agent_publication",
          profileId,
          now
        );
      }

      // On a shared agent only the source holds the tool.
      await db.assignToolToProfile(sourceId, "tool_email");
    }

    await seedTestMembers(db, orgId, ["user_owner"]);

    const service = new AutomationService(db, {
      getUserTimezone: async () => "UTC",
    });

    const automation = await service.create(
      orgId,
      {
        description: "Admin task",
        name: "Admin task",
        prompt: "Say hello",
        trigger: { type: "manual" },
      },
      profileId,
      { isPlatformAdmin: false, orgRole: "admin", userId: "user_owner" }
    );

    const calls = { runs: 0 };

    // SAFETY: This fake agent service implements only the method exercised by this test.
    const runner = new AutomationRunner(service, {
      runAutomationPrompt: async () => {
        calls.runs += 1;

        return "Hello from automation";
      },
    } as never);

    const context = { ...TOOL_CONTEXT, orgId, profileId };

    return { automation, calls, context, runner, service };
  }

  test("the tools let only the owner use automations on a private agent", async () => {
    const { automation, context, runner, service } = await setup("private");
    const input = { automationId: automation.id };
    const list = getTool(service, runner, "list_automations");
    const run = getTool(service, runner, "run_automation");
    const remove = getTool(service, runner, "delete_automation");
    const other = { ...context, userId: "user_other" };
    const owner = { ...context, userId: "user_owner" };

    const create = getTool(service, runner, "create_automation");

    const draft = {
      description: "Mine",
      name: "Mine",
      prompt: "Say hello",
      trigger: { type: "manual" },
    };

    await expect(create.run(draft, other)).rejects.toMatchObject({
      status: 403,
    });
    expect(await list.run({}, other)).toEqual([]);
    await expect(run.run(input, other)).rejects.toMatchObject({ status: 403 });
    await expect(remove.run(input, other)).rejects.toMatchObject({
      status: 403,
    });

    expect(await list.run({}, owner)).toMatchObject([{ id: automation.id }]);
    expect(await run.run(input, owner)).toMatchObject({ status: "completed" });
    expect(await remove.run(input, owner)).toMatchObject({ deleted: true });
    expect(await create.run(draft, owner)).toMatchObject({ name: "Mine" });
  });

  for (const agent of ["super", "mailbox", "shared"] as const) {
    test(`list_automations hides the automation from a member (${agent})`, async () => {
      const { automation, context, runner, service } = await setup(agent);
      const tool = getTool(service, runner, "list_automations");

      expect(await tool.run({}, context)).toEqual([]);
      expect(
        await tool.run({}, { ...context, orgRole: "admin" })
      ).toMatchObject([{ id: automation.id }]);
    });

    test(`run_automation refuses a member and runs for an admin (${agent})`, async () => {
      const { automation, calls, context, runner, service } =
        await setup(agent);

      const tool = getTool(service, runner, "run_automation");

      await expect(
        tool.run({ automationId: automation.id }, context)
      ).rejects.toMatchObject({ status: 403 });
      expect(calls.runs).toBe(0);

      expect(
        await tool.run(
          { automationId: automation.id },
          { ...context, orgRole: "admin" }
        )
      ).toMatchObject({ status: "completed" });
      expect(calls.runs).toBe(1);
    });

    test(`delete_automation refuses a member and deletes for an admin (${agent})`, async () => {
      const { automation, context, runner, service } = await setup(agent);
      const tool = getTool(service, runner, "delete_automation");

      await expect(
        tool.run({ automationId: automation.id }, context)
      ).rejects.toMatchObject({ status: 403 });
      expect(await service.get(automation.id, context.orgId)).not.toBeNull();

      expect(
        await tool.run(
          { automationId: automation.id },
          { ...context, orgRole: "admin" }
        )
      ).toEqual({ automationId: automation.id, deleted: true });
      expect(await service.get(automation.id, context.orgId)).toBeNull();
    });
  }
});
