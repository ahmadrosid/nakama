import { describe, expect, spyOn, test } from "bun:test";
import { ManagedSecrets } from "../../services/managed-secrets";
import { setupTestConfigDir } from "../../test-config-dir";
import { createFixture } from "./automation-route-test-fixtures";
import {
  createWebhookFixture,
  ORG_A,
  ORG_B,
  postWebhook,
  seedWebhookAutomation,
  waitUntilIdle,
} from "./automation-webhook-test-fixtures";

setupTestConfigDir("nakama-automation-webhook-routes-");

describe("automation webhook", () => {
  test("a signed request starts a run marked as a webhook run", async () => {
    const fixture = createWebhookFixture();
    const automation = await seedWebhookAutomation(fixture, ORG_A);

    const secret = await fixture.automationService.createWebhookSecret(
      automation.id,
      ORG_A,
      "user_a"
    );

    const response = await postWebhook(fixture, automation.id, { secret });

    expect(response.status).toBe(202);
    // SAFETY: The 202 response body is `{ runId }` per the route contract.
    const { runId } = (await response.json()) as { runId: string };
    await waitUntilIdle(fixture, automation.id);

    const runs = await fixture.automationService.listRuns(automation.id, ORG_A);
    expect(runs.map((run) => [run.id, run.source, run.status])).toEqual([
      [runId, "webhook", "completed"],
    ]);
    expect(fixture.prompts[0]).toContain('"number":7');
  });

  test("a bad, missing or foreign signature gets 401 and starts nothing", async () => {
    const fixture = createWebhookFixture();
    const automation = await seedWebhookAutomation(fixture, ORG_A);

    const secret = await fixture.automationService.createWebhookSecret(
      automation.id,
      ORG_A,
      "user_a"
    );

    const foreign = await seedWebhookAutomation(fixture, ORG_B);

    const foreignSecret = await fixture.automationService.createWebhookSecret(
      foreign.id,
      ORG_B,
      "user_a"
    );

    const deliveryId = "delivery-1";
    const runReads = spyOn(fixture.databaseAdapter, "listAutomationRuns");

    for (const options of [
      { signature: null },
      { signature: "sha256=" },
      { secret: "not-the-secret" },
      { secret: foreignSecret },
    ]) {
      expect(
        (await postWebhook(fixture, automation.id, { ...options, deliveryId }))
          .status
      ).toBe(401);
    }

    // Unsigned callers must not trigger the run-history reads of `get`.
    expect(runReads).not.toHaveBeenCalled();
    runReads.mockRestore();

    expect(
      await fixture.automationService.listRuns(automation.id)
    ).toHaveLength(0);

    // A rejected request must not use up the delivery id.
    expect(
      (await postWebhook(fixture, automation.id, { deliveryId, secret })).status
    ).toBe(202);
    await waitUntilIdle(fixture, automation.id);
  });

  test("unknown ids, other triggers, missing secrets and archived orgs get 401", async () => {
    const fixture = createWebhookFixture();
    const manual = await seedWebhookAutomation(fixture, ORG_A, "manual");
    const noSecret = await seedWebhookAutomation(fixture, ORG_A);
    const archived = await seedWebhookAutomation(fixture, ORG_B);

    const archivedSecret = await fixture.automationService.createWebhookSecret(
      archived.id,
      ORG_B,
      "user_a"
    );

    const org = await fixture.databaseAdapter.getOrganizationById(ORG_B);

    if (!org) {
      throw new Error("Missing org.");
    }

    await fixture.databaseAdapter.upsertOrganization({
      ...org,
      archivedAt: new Date().toISOString(),
    });

    expect((await postWebhook(fixture, "automation_missing")).status).toBe(401);
    expect((await postWebhook(fixture, "%25")).status).toBe(401);
    expect((await postWebhook(fixture, manual.id)).status).toBe(401);
    expect((await postWebhook(fixture, noSecret.id)).status).toBe(401);
    expect(
      (await postWebhook(fixture, archived.id, { secret: archivedSecret }))
        .status
    ).toBe(401);
    expect(await fixture.automationService.listRuns(archived.id)).toHaveLength(
      0
    );
  });

  test("a repeated delivery id starts no second run", async () => {
    const fixture = createWebhookFixture();
    const automation = await seedWebhookAutomation(fixture, ORG_A);

    const secret = await fixture.automationService.createWebhookSecret(
      automation.id,
      ORG_A,
      "user_a"
    );

    const first = await postWebhook(fixture, automation.id, {
      deliveryId: "delivery-1",
      secret,
    });

    expect(first.status).toBe(202);
    await waitUntilIdle(fixture, automation.id);

    const repeated = await postWebhook(fixture, automation.id, {
      deliveryId: "delivery-1",
      secret,
    });

    expect(repeated.status).toBe(409);
    expect(
      await fixture.automationService.listRuns(automation.id)
    ).toHaveLength(1);
  });

  test("a disabled automation or an active run gets 409", async () => {
    const fixture = createWebhookFixture({ blockRuns: true });
    const automation = await seedWebhookAutomation(fixture, ORG_A);

    const secret = await fixture.automationService.createWebhookSecret(
      automation.id,
      ORG_A,
      "user_a"
    );

    expect((await postWebhook(fixture, automation.id, { secret })).status).toBe(
      202
    );
    expect((await postWebhook(fixture, automation.id, { secret })).status).toBe(
      409
    );

    fixture.release();
    await waitUntilIdle(fixture, automation.id);
    await fixture.automationService.update(automation.id, ORG_A, {
      enabled: false,
    });

    expect((await postWebhook(fixture, automation.id, { secret })).status).toBe(
      409
    );
    expect(
      await fixture.automationService.listRuns(automation.id)
    ).toHaveLength(1);
  });

  test("a GitHub ping is accepted after the signature check and starts nothing", async () => {
    const fixture = createWebhookFixture();
    const automation = await seedWebhookAutomation(fixture, ORG_A);

    const secret = await fixture.automationService.createWebhookSecret(
      automation.id,
      ORG_A,
      "user_a"
    );

    const deliveryId = "delivery-1";

    expect(
      (
        await postWebhook(fixture, automation.id, {
          deliveryId,
          event: "ping",
          secret,
        })
      ).status
    ).toBe(200);
    expect(
      (
        await postWebhook(fixture, automation.id, {
          event: "ping",
          secret: "wrong",
        })
      ).status
    ).toBe(401);
    // GitHub defaults to form encoding; a ping must fail setup the same way
    // real events would.
    const form = "payload=%7B%7D";
    expect(
      (
        await postWebhook(fixture, automation.id, {
          body: form,
          contentType: "application/x-www-form-urlencoded",
          event: "ping",
          secret,
        })
      ).status
    ).toBe(415);
    expect(
      (
        await postWebhook(fixture, automation.id, {
          body: form,
          contentType: "application/x-www-form-urlencoded",
          event: "ping",
          secret: "wrong",
        })
      ).status
    ).toBe(401);
    expect(
      await fixture.automationService.listRuns(automation.id)
    ).toHaveLength(0);

    // A ping must not use up the delivery id.
    expect(
      (await postWebhook(fixture, automation.id, { deliveryId, secret })).status
    ).toBe(202);
    await waitUntilIdle(fixture, automation.id);
  });

  test("rejects bad delivery ids, bodies and content types", async () => {
    const fixture = createWebhookFixture();
    const automation = await seedWebhookAutomation(fixture, ORG_A);

    const secret = await fixture.automationService.createWebhookSecret(
      automation.id,
      ORG_A,
      "user_a"
    );

    const cases: Array<[Parameters<typeof postWebhook>[2], number]> = [
      [{ deliveryId: null, secret }, 400],
      [{ deliveryId: "d".repeat(129), secret }, 400],
      [{ body: "{not json", secret }, 400],
      [{ body: "", secret }, 400],
      [{ contentType: "application/x-www-form-urlencoded", secret }, 415],
      [{ body: JSON.stringify({ text: "x".repeat(256 * 1024) }), secret }, 413],
    ];

    // An unknown id gets the same 413, so the size check reveals nothing.
    expect(
      (
        await postWebhook(fixture, "automation_missing", {
          body: JSON.stringify({ text: "x".repeat(256 * 1024) }),
          secret,
        })
      ).status
    ).toBe(413);

    for (const [options, status] of cases) {
      expect((await postWebhook(fixture, automation.id, options)).status).toBe(
        status
      );
    }

    expect(
      await fixture.automationService.listRuns(automation.id)
    ).toHaveLength(0);
  });

  test("answers the same 401 as an unknown id when a saved secret cannot be read", async () => {
    const keyed = createWebhookFixture();
    const automation = await seedWebhookAutomation(keyed, ORG_A);

    const secret = await keyed.automationService.createWebhookSecret(
      automation.id,
      ORG_A,
      "user_a"
    );

    const keyless = createFixture({
      agent: () => ({ providerConfigured: true }),
      databaseAdapter: keyed.databaseAdapter,
      secrets: (db) => new ManagedSecrets(db, ""),
    });

    const logged = spyOn(console, "error").mockImplementation(() => {});

    const real = await postWebhook(keyless, automation.id, { secret });
    expect(logged).toHaveBeenCalledTimes(1);
    logged.mockRestore();

    const unknown = await postWebhook(keyless, "automation_unknown", {
      secret,
    });

    expect(real.status).toBe(401);
    expect(await real.json()).toEqual(await unknown.json());
  });
});
