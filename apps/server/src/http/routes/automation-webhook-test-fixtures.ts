import { createHmac } from "node:crypto";
import { AutomationRunner } from "../../services/automation-runner";
import { ManagedSecrets } from "../../services/managed-secrets";
import {
  createFixture,
  type RouteTestFixture,
} from "./automation-route-test-fixtures";

const TEST_SECRETS_KEY = Buffer.alloc(32, 7).toString("base64");

export const ORG_A = "org_webhook_a";

export const ORG_B = "org_webhook_b";

interface WebhookFixture extends RouteTestFixture {
  prompts: string[];
  release: () => void;
  runner: () => AutomationRunner;
}

export function createWebhookFixture(
  options: { blockRuns?: boolean; secretsKey?: string } = {}
): WebhookFixture {
  const prompts: string[] = [];
  const gate = Promise.withResolvers<void>();
  let runner: AutomationRunner | undefined;

  if (!options.blockRuns) {
    gate.resolve();
  }

  const fixture = createFixture({
    agent: (automationService) => {
      // SAFETY: This test double supplies only the fields exercised by this test.
      runner = new AutomationRunner(automationService, {
        runAutomationPrompt: async (
          _orgId: string,
          _profileId: string,
          prompt: string
        ) => {
          prompts.push(prompt);
          await gate.promise;

          return "Reviewed";
        },
      } as never);
      const active = runner;

      return {
        providerConfigured: true,
        runAutomation: (id: string) => active.run(id),
        startAutomationFromWebhook: (
          ...args: Parameters<AutomationRunner["startFromWebhook"]>
        ) => active.startFromWebhook(...args),
      };
    },
    secrets: (db) =>
      new ManagedSecrets(db, options.secretsKey ?? TEST_SECRETS_KEY),
  });

  return {
    ...fixture,
    prompts,
    release: () => gate.resolve(),
    runner: () => {
      if (!runner) {
        throw new Error("Runner was not created.");
      }

      return runner;
    },
  };
}

export async function seedWebhookAutomation(
  fixture: RouteTestFixture,
  orgId: string,
  trigger: "manual" | "webhook" = "webhook"
) {
  const now = new Date().toISOString();
  const profileId = `profile_${orgId}`;

  if (!(await fixture.databaseAdapter.getOrganizationById(orgId))) {
    await fixture.databaseAdapter.upsertOrganization({
      createdAt: now,
      id: orgId,
      name: orgId,
      slug: orgId.replaceAll("_", "-"),
      updatedAt: now,
    });
    await fixture.databaseAdapter.upsertProfile({
      createdAt: now,
      id: profileId,
      isDefault: true,
      isSuper: false,
      model: null,
      name: "Reviewer",
      orgId,
      systemPrompt: "",
      updatedAt: now,
    });
  }

  return fixture.automationService.create(
    orgId,
    {
      description: "Review pull requests",
      name: "PR review",
      prompt: "Review the pull request.",
      trigger: { type: trigger },
    },
    profileId
  );
}

export function signWebhook(secret: string, body: string): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

export function postWebhook(
  fixture: RouteTestFixture,
  automationId: string,
  options: {
    body?: string;
    contentType?: string;
    deliveryId?: string | null;
    event?: string;
    secret?: string;
    signature?: string | null;
  } = {}
) {
  const body = options.body ?? '{"action":"opened","number":7}';

  const headers = new Headers({
    "Content-Type": options.contentType ?? "application/json",
    "X-GitHub-Event": options.event ?? "pull_request",
  });

  const deliveryId =
    options.deliveryId === undefined ? crypto.randomUUID() : options.deliveryId;

  if (deliveryId !== null) {
    headers.set("X-GitHub-Delivery", deliveryId);
  }

  const signature =
    options.signature === undefined
      ? signWebhook(options.secret ?? "", body)
      : options.signature;

  if (signature !== null) {
    headers.set("X-Hub-Signature-256", signature);
  }

  return fixture.app.fetch(
    new Request(
      `http://localhost:4310/v1/automations/${automationId}/webhook`,
      {
        body,
        headers,
        method: "POST",
      }
    )
  );
}

export async function waitUntilIdle(
  fixture: WebhookFixture,
  automationId: string
) {
  while (fixture.runner().isRunning(automationId)) {
    await Bun.sleep(1);
  }
}
