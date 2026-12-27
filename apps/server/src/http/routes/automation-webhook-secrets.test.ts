import { describe, expect, test } from "bun:test";
import { seedTestMembers } from "../../services/automation-test-fixtures";
import { setupTestConfigDir } from "../../test-config-dir";
import { loginMember, PROFILE_ID } from "./automation-route-test-fixtures";
import {
  createWebhookFixture,
  ORG_A,
  ORG_B,
  postWebhook,
  seedWebhookAutomation,
  signWebhook,
  waitUntilIdle,
} from "./automation-webhook-test-fixtures";

setupTestConfigDir("nakama-automation-webhook-secrets-");

describe("automation webhook secrets", () => {
  test("a secret whose maker no longer runs the automation gets 401", async () => {
    const fixture = createWebhookFixture();
    const automation = await seedWebhookAutomation(fixture, ORG_A);

    await seedTestMembers(fixture.databaseAdapter, ORG_A, ["user_b"]);

    const secret = await fixture.automationService.createWebhookSecret(
      automation.id,
      ORG_A,
      "user_a"
    );

    await fixture.automationService.update(
      automation.id,
      ORG_A,
      { prompt: "Summarize it." },
      { orgRole: "member", userId: "user_b" }
    );

    const response = await postWebhook(fixture, automation.id, { secret });

    expect(response.status).toBe(401);
    expect(
      await fixture.automationService.listRuns(automation.id, ORG_A)
    ).toEqual([]);
    expect(fixture.prompts).toEqual([]);
  });

  test("a role without automations.manage stops a member's webhook, not a platform admin's", async () => {
    const fixture = createWebhookFixture();
    const automation = await seedWebhookAutomation(fixture, ORG_A);
    const db = fixture.databaseAdapter;
    const now = new Date().toISOString();

    await db.createOrgRole({
      createdAt: now,
      id: "role_none",
      name: "None",
      orgId: ORG_A,
      permissions: [],
      updatedAt: now,
    });

    for (const [userId, isPlatformAdmin, status] of [
      ["user_plain", false, 401],
      ["user_platform_admin", true, 202],
    ] as const) {
      await db.createUser({
        createdAt: now,
        email: `${userId}@example.com`,
        id: userId,
        isPlatformAdmin,
        passwordHash: "x",
        updatedAt: now,
      });
      await db.upsertOrgMember({
        createdAt: now,
        orgId: ORG_A,
        role: "member",
        userId,
      });

      const secret = await fixture.automationService.createWebhookSecret(
        automation.id,
        ORG_A,
        userId
      );

      await db.updateOrgMemberRole(ORG_A, userId, "member", "role_none");

      expect([
        userId,
        (await postWebhook(fixture, automation.id, { secret })).status,
      ]).toEqual([userId, status]);
    }
  });

  test("a member creates a secret shown once for a webhook automation", async () => {
    const fixture = createWebhookFixture();
    const { orgId, session } = await loginMember(fixture);
    await seedTestMembers(fixture.databaseAdapter, orgId, ["user_other"]);

    const call = (automationId: string) =>
      fixture.app.fetch(
        new Request(
          `http://localhost:4310/v1/automations/${automationId}/webhook-secret`,
          {
            headers: {
              "X-CSRF-Token": session.csrfToken,
              ...session.headers(),
            },
            method: "POST",
          }
        )
      );

    const automation = await fixture.automationService.create(
      orgId,
      {
        description: "",
        name: "PR review",
        prompt: "Review the pull request.",
        trigger: { type: "webhook" },
      },
      PROFILE_ID,
      { orgRole: "admin", userId: "user_other" }
    );

    const runAsUserId = async () =>
      (await fixture.automationService.get(automation.id, orgId))?.runAsUserId;

    expect(await runAsUserId()).toBe("user_other");

    const response = await call(automation.id);
    expect(response.status).toBe(200);
    expect(await runAsUserId()).toBe("user_route_member");
    // SAFETY: The 200 response body is `{ secret }` per the route contract.
    const { secret } = (await response.json()) as { secret: string };

    expect((await postWebhook(fixture, automation.id, { secret })).status).toBe(
      202
    );
    await waitUntilIdle(fixture, automation.id);

    const manual = await fixture.automationService.create(
      orgId,
      {
        description: "",
        name: "Manual",
        prompt: "Say hi",
        trigger: { type: "manual" },
      },
      PROFILE_ID
    );

    expect((await call(manual.id)).status).toBe(400);

    const foreign = await seedWebhookAutomation(fixture, ORG_B);
    expect((await call(foreign.id)).status).toBe(404);
    // `%25` decodes to `%`, which must not be decoded a second time.
    expect((await call("%25")).status).toBe(404);
  });

  test("an id with a slash resolves on the public and the member route", async () => {
    const fixture = createWebhookFixture();
    const { orgId, session } = await loginMember(fixture);

    const created = await fixture.automationService.create(
      orgId,
      {
        description: "",
        name: "PR review",
        prompt: "Review the pull request.",
        trigger: { type: "webhook" },
      },
      PROFILE_ID
    );

    const id = "automation/with slash";
    const stored = await fixture.databaseAdapter.getAutomation(created.id);
    await fixture.databaseAdapter.upsertAutomation({ ...stored!, id });
    const encodedId = encodeURIComponent(id);

    const secretResponse = await fixture.app.fetch(
      new Request(
        `http://localhost:4310/v1/automations/${encodedId}/webhook-secret`,
        {
          headers: {
            "X-CSRF-Token": session.csrfToken,
            ...session.headers(),
          },
          method: "POST",
        }
      )
    );

    expect(secretResponse.status).toBe(200);
    // SAFETY: The 200 response body is `{ secret }` per the route contract.
    const { secret } = (await secretResponse.json()) as { secret: string };

    const body = '{"action":"opened"}';

    const response = await fixture.app.fetch(
      new Request(`http://localhost:4310/v1/automations/${encodedId}/webhook`, {
        body,
        headers: {
          "Content-Type": "application/json",
          "X-GitHub-Delivery": crypto.randomUUID(),
          "X-GitHub-Event": "pull_request",
          "X-Hub-Signature-256": signWebhook(secret, body),
        },
        method: "POST",
      })
    );

    expect(response.status).toBe(202);
    await waitUntilIdle(fixture, id);
  });

  test("creating a secret without NAKAMA_SECRETS_KEY gets 400", async () => {
    const fixture = createWebhookFixture({ secretsKey: "" });
    const { orgId, session } = await loginMember(fixture);

    const automation = await fixture.automationService.create(
      orgId,
      {
        description: "",
        name: "PR review",
        prompt: "Review the pull request.",
        trigger: { type: "webhook" },
      },
      PROFILE_ID
    );

    const response = await fixture.app.fetch(
      new Request(
        `http://localhost:4310/v1/automations/${automation.id}/webhook-secret`,
        {
          headers: {
            "X-CSRF-Token": session.csrfToken,
            ...session.headers(),
          },
          method: "POST",
        }
      )
    );

    expect(response.status).toBe(400);
  });
});
