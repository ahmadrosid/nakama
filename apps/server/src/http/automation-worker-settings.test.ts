import { describe, expect, test } from "bun:test";
import { loadLocalAuthToken } from "@nakama/core";
import {
  createInMemoryDatabaseAdapter,
  mergeWorkspaceSettings,
} from "@nakama/db";
import { AgentService } from "../services/agent-service";
import { setupTestConfigDir } from "../test-config-dir";
import { createMinimalHonoApp } from "./test-app-helpers";
import { seedLocalClientUser } from "./test-org-helpers";
import {
  loginUserSession,
  setupFreshInstallSession,
  type TestBrowserSession,
} from "./test-session-helpers";

setupTestConfigDir("nakama-automation-worker-settings-test-");

function createApp() {
  const databaseAdapter = createInMemoryDatabaseAdapter();

  const agent = new AgentService(null, null, databaseAdapter);

  return { ...createMinimalHonoApp({ agent, databaseAdapter }), agent };
}

describe("automation worker settings routes", () => {
  test("persists the workspace-global five-minute default and requires a platform admin to update it", async () => {
    const { app, databaseAdapter } = createApp();
    const admin = await setupFreshInstallSession(app, databaseAdapter);

    const getDefault = await app.fetch(
      new Request("http://localhost:4310/v1/settings/automation-worker", {
        headers: admin.headers(),
      })
    );

    expect(getDefault.status).toBe(200);
    expect(await getDefault.json()).toEqual({ pollIntervalMinutes: 5 });

    const orgId = admin.orgId!;

    const memberResponse = await app.fetch(
      new Request(`http://localhost:4310/v1/orgs/${orgId}/members`, {
        body: JSON.stringify({
          email: "member@example.com",
          name: "Member",
          role: "admin",
        }),
        headers: admin.headers({
          "Content-Type": "application/json",
          "X-CSRF-Token": admin.csrfToken,
        }),
        method: "POST",
      })
    );

    // SAFETY: The test checks this response against the endpoint contract asserted below.
    const { temporaryPassword } = (await memberResponse.json()) as {
      temporaryPassword: string;
    };

    const member = await loginUserSession(
      app,
      "member@example.com",
      temporaryPassword,
      orgId
    );

    const update = (session: TestBrowserSession, minutes?: number) =>
      app.fetch(
        new Request("http://localhost:4310/v1/settings/automation-worker", {
          body: JSON.stringify({ pollIntervalMinutes: minutes }),
          headers: session.headers({
            "Content-Type": "application/json",
            "X-CSRF-Token": session.csrfToken,
          }),
          method: "PUT",
        })
      );

    expect((await update(member, 10)).status).toBe(403);
    expect(await (await update(admin, 10)).json()).toEqual({
      pollIntervalMinutes: 10,
    });
    const stored = await databaseAdapter.getWorkspaceSettings();
    expect(stored?.automationWorkerPollIntervalMs).toBe(10 * 60 * 1000);

    const getSaved = await app.fetch(
      new Request("http://localhost:4310/v1/settings/automation-worker", {
        headers: admin.headers(),
      })
    );

    expect(await getSaved.json()).toEqual({ pollIntervalMinutes: 10 });

    for (const minutes of [undefined, 0, 1441, 1.5, Number.NaN]) {
      expect((await update(admin, minutes)).status).toBe(400);
      expect(await databaseAdapter.getWorkspaceSettings()).toEqual(stored);
    }
  });

  test("the worker's local token reads both settings with two orgs and no org header", async () => {
    const { agent, app, databaseAdapter } = createApp();
    const now = new Date().toISOString();

    await seedLocalClientUser(databaseAdapter);

    for (const id of ["org_one", "org_two"]) {
      await databaseAdapter.upsertOrganization({
        allowedInviteDomains: [],
        createdAt: now,
        id,
        name: id,
        slug: id,
        updatedAt: now,
      });
      await databaseAdapter.upsertOrgMember({
        createdAt: now,
        orgId: id,
        role: "admin",
        userId: "user_local_client",
      });
    }

    const Authorization = `Bearer ${await loadLocalAuthToken()}`;

    const call = (path: string, init?: RequestInit) =>
      app.fetch(new Request(`http://localhost:4310/v1/settings/${path}`, init));

    await databaseAdapter.upsertWorkspaceSettings(
      mergeWorkspaceSettings(null, {
        automationWorkerPollIntervalMs: 10 * 60 * 1000,
        updatedAt: now,
      })
    );
    await agent.setUserTimezone("Asia/Jakarta");

    for (const [path, value] of [
      ["automation-worker", { pollIntervalMinutes: 10 }],
      ["timezone", { timezone: "Asia/Jakarta" }],
    ] as const) {
      const read = await call(path, { headers: { Authorization } });

      expect(read.status).toBe(200);
      expect(await read.json()).toEqual(value);
      expect((await call(path)).status).toBe(401);
    }
  });
});
