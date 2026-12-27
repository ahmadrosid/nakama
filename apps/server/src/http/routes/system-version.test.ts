import { afterEach, describe, expect, mock, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getNakamaVersion } from "@nakama/core";
import { createInMemoryDatabaseAdapter } from "@nakama/db";
import { asTestFetch } from "../../providers/test-helpers";
import { checkNakamaVersion } from "../../services/system-status-service";
import { setupTestConfigDir } from "../../test-config-dir";
import { createMinimalHonoApp } from "../test-app-helpers";
import {
  loginUserSession,
  seedOrgAdmin,
  setupFreshInstallSession,
} from "../test-session-helpers";

setupTestConfigDir("nakama-system-version-routes-test-");

describe("GET /v1/system/version", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    delete process.env.NAKAMA_DISABLE_UPDATE_CHECK;
  });

  test("compares the running version with the newest release, platform admins only", async () => {
    const { app, authService, databaseAdapter } = createMinimalHonoApp({
      agent: {
        profiles: { listProfiles: async () => ({ profiles: [] }) },
      },
      databaseAdapter: createInMemoryDatabaseAdapter(),
    });

    const admin = await setupFreshInstallSession(
      app,
      databaseAdapter,
      "admin-version@org.com"
    );

    const check = (session: typeof admin, orgId: string) =>
      app.fetch(
        new Request("http://localhost:4310/v1/system/version", {
          headers: session.headers({}, orgId),
        })
      );

    globalThis.fetch = asTestFetch(mock(async () => new Response("999.0.0\n")));

    const response = await check(admin, admin.orgId!);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      current: getNakamaVersion(),
      latest: "999.0.0",
      releaseUrl: "https://github.com/ahmadrosid/nakama/releases/tag/v999.0.0",
      updateAvailable: true,
    });

    const tenantAdmin = await seedOrgAdmin(databaseAdapter, {
      authService,
      email: "tenant-version@example.com",
      orgId: "version-tenant",
      userId: "user_version_tenant",
    });

    const tenantSession = await loginUserSession(
      app,
      tenantAdmin.email,
      tenantAdmin.password,
      tenantAdmin.orgId
    );

    expect((await check(tenantSession, tenantAdmin.orgId)).status).toBe(403);
  });

  test("NAKAMA_DISABLE_UPDATE_CHECK answers 404 without fetching the latest version", async () => {
    process.env.NAKAMA_DISABLE_UPDATE_CHECK = "true";

    const { app, databaseAdapter } = createMinimalHonoApp({
      agent: {
        profiles: { listProfiles: async () => ({ profiles: [] }) },
      },
      databaseAdapter: createInMemoryDatabaseAdapter(),
    });

    const admin = await setupFreshInstallSession(
      app,
      databaseAdapter,
      "admin-version-off@org.com"
    );

    const latest = mock(async () => new Response("999.0.0"));
    globalThis.fetch = asTestFetch(latest);

    const response = await app.fetch(
      new Request("http://localhost:4310/v1/system/version", {
        headers: admin.headers({}, admin.orgId!),
      })
    );

    expect(response.status).toBe(404);
    expect(latest).not.toHaveBeenCalled();

    const health = await app.fetch(new Request("http://localhost:4310/health"));
    expect((await health.json()).updateCheckEnabled).toBe(false);
  });

  test("only a higher X.Y.Z release counts as an update", async () => {
    globalThis.fetch = asTestFetch(mock(async () => new Response("0.4.60")));

    // A later clock skips the cached release left by the test above.
    const later = Date.now() + 2 * 60 * 60 * 1000;

    const updates = await Promise.all(
      ["0.4.60", "0.4.59", "0.3.99", "0.4.61", "dev"].map(
        async (current) =>
          (await checkNakamaVersion(current, later)).updateAvailable
      )
    );

    expect(updates).toEqual([false, true, true, false, false]);
  });

  test("a failed lookup answers 502 and is retried after one minute", async () => {
    // Later than every clock above, so no cached release is used.
    const start = Date.now() + 6 * 60 * 60 * 1000;

    const down = mock(async () => new Response("down", { status: 503 }));
    globalThis.fetch = asTestFetch(down);

    await expect(checkNakamaVersion("0.4.59", start)).rejects.toMatchObject({
      status: 502,
    });
    await expect(
      checkNakamaVersion("0.4.59", start + 30_000)
    ).rejects.toMatchObject({ status: 502 });

    expect(down).toHaveBeenCalledTimes(1);

    const broken = new ReadableStream({
      start(controller) {
        controller.error(new Error("connection reset"));
      },
    });

    globalThis.fetch = asTestFetch(mock(async () => new Response(broken)));

    await expect(
      checkNakamaVersion("0.4.59", start + 2 * 60_000)
    ).rejects.toMatchObject({ status: 502 });

    globalThis.fetch = asTestFetch(mock(async () => new Response("v0.4.60\n")));

    expect(await checkNakamaVersion("0.4.59", start + 4 * 60_000)).toEqual({
      current: "0.4.59",
      latest: "0.4.60",
      releaseUrl: "https://github.com/ahmadrosid/nakama/releases/tag/v0.4.60",
      updateAvailable: true,
    });
  });

  test("a clock that moved back does not keep an old release cached", async () => {
    const later = Date.now() + 48 * 60 * 60 * 1000;

    globalThis.fetch = asTestFetch(mock(async () => new Response("0.5.1\n")));
    await checkNakamaVersion("0.5.0", later);

    globalThis.fetch = asTestFetch(mock(async () => new Response("0.5.2\n")));

    const { latest } = await checkNakamaVersion("0.5.0", later - 60 * 60_000);

    expect(latest).toBe("0.5.2");
  });

  test("the Update button hands a newer version to a running updater, platform admins only, not org admins or members", async () => {
    const { app, authService, databaseAdapter } = createMinimalHonoApp({
      agent: {
        profiles: { listProfiles: async () => ({ profiles: [] }) },
      },
      databaseAdapter: createInMemoryDatabaseAdapter(),
    });

    const admin = await setupFreshInstallSession(
      app,
      databaseAdapter,
      "admin-upgrade@org.com"
    );

    const upgrade = (
      session: typeof admin,
      orgId: string,
      version: string,
      rollback?: boolean
    ) =>
      app.fetch(
        new Request("http://localhost:4310/v1/system/upgrade", {
          body: JSON.stringify({ rollback, version }),
          headers: session.headers(
            {
              "Content-Type": "application/json",
              "X-CSRF-Token": session.csrfToken,
            },
            orgId
          ),
          method: "POST",
        })
      );

    const dir = mkdtempSync(join(tmpdir(), "nakama-updates-"));
    const backups = mkdtempSync(join(tmpdir(), "nakama-backups-"));

    for (const name of [
      "pre-upgrade-0.4.59-20261020T010000Z.tar.gz",
      "pre-upgrade-0.4.59-20261027T033509Z.tar.gz",
      `pre-upgrade-${getNakamaVersion()}-20261027T040000Z.tar.gz`,
      "nakama-2026-10-27T033320Z.zip.enc",
    ]) {
      writeFileSync(join(backups, name), "");
    }

    process.env.NAKAMA_UPDATER_DIR = dir;
    process.env.NAKAMA_BACKUP_DIR = backups;

    try {
      expect((await upgrade(admin, admin.orgId!, "999.0.0")).status).toBe(409);

      writeFileSync(join(dir, "heartbeat"), "");

      expect((await upgrade(admin, admin.orgId!, "latest")).status).toBe(400);
      expect((await upgrade(admin, admin.orgId!, "0.0.1")).status).toBe(400);
      expect((await upgrade(admin, admin.orgId!, "999.0.0")).status).toBe(202);
      expect(readFileSync(join(dir, "request"), "utf8")).toBe(
        "upgrade 999.0.0\n"
      );

      const state = await app.fetch(
        new Request("http://localhost:4310/v1/system/upgrade", {
          headers: admin.headers({}, admin.orgId!),
        })
      );

      const body = await state.json();

      // Running from the click on, before the updater has taken the request.
      expect(body.status).toMatchObject({
        state: "running",
        version: "999.0.0",
      });
      expect((await upgrade(admin, admin.orgId!, "999.0.0")).status).toBe(409);

      // Newest archive per version, and never the running one.
      expect(body.rollbacks).toEqual([
        { at: "2026-10-27T03:35:09Z", version: "0.4.59" },
      ]);
      rmSync(join(dir, "request"));
      expect((await upgrade(admin, admin.orgId!, "0.4.58", true)).status).toBe(
        400
      );
      expect((await upgrade(admin, admin.orgId!, "0.4.59", true)).status).toBe(
        202
      );
      expect(readFileSync(join(dir, "request"), "utf8")).toBe(
        "rollback 0.4.59\n"
      );

      rmSync(join(dir, "request"));
      writeFileSync(
        join(dir, "status.json"),
        JSON.stringify({
          at: "2026-10-27T00:00:00Z",
          message: "Starting 999.0.0.",
          state: "running",
          version: "999.0.0",
        })
      );

      expect((await upgrade(admin, admin.orgId!, "999.0.0")).status).toBe(409);

      for (const role of ["admin", "member"] as const) {
        const tenant = await seedOrgAdmin(databaseAdapter, {
          authService,
          email: `tenant-${role}-upgrade@example.com`,
          orgId: "upgrade-tenant",
          role,
          userId: `user_upgrade_${role}`,
        });

        const session = await loginUserSession(
          app,
          tenant.email,
          tenant.password,
          tenant.orgId
        );

        expect((await upgrade(session, tenant.orgId, "999.0.0")).status).toBe(
          403
        );
      }
    } finally {
      delete process.env.NAKAMA_UPDATER_DIR;
      delete process.env.NAKAMA_BACKUP_DIR;
    }
  });

  test("previous versions list the newest archive first, also past a version with more digits", async () => {
    const { app, databaseAdapter } = createMinimalHonoApp({
      agent: {
        profiles: { listProfiles: async () => ({ profiles: [] }) },
      },
      databaseAdapter: createInMemoryDatabaseAdapter(),
    });

    const admin = await setupFreshInstallSession(
      app,
      databaseAdapter,
      "admin-rollback-order@org.com"
    );

    const dir = mkdtempSync(join(tmpdir(), "nakama-updates-"));
    const backups = mkdtempSync(join(tmpdir(), "nakama-backups-"));

    for (const name of [
      "pre-upgrade-0.4.9-20261001T000000Z.tar.gz",
      "pre-upgrade-0.4.99-20261101T000000Z.tar.gz",
      "pre-upgrade-0.4.100-20261201T000000Z.tar.gz",
    ]) {
      writeFileSync(join(backups, name), "");
    }

    process.env.NAKAMA_UPDATER_DIR = dir;
    process.env.NAKAMA_BACKUP_DIR = backups;

    try {
      const response = await app.fetch(
        new Request("http://localhost:4310/v1/system/upgrade", {
          headers: admin.headers({}, admin.orgId!),
        })
      );

      const body = await response.json();

      expect(
        body.rollbacks.map((entry: { version: string }) => entry.version)
      ).toEqual(["0.4.100", "0.4.99", "0.4.9"]);
    } finally {
      delete process.env.NAKAMA_UPDATER_DIR;
      delete process.env.NAKAMA_BACKUP_DIR;
      rmSync(dir, { force: true, recursive: true });
      rmSync(backups, { force: true, recursive: true });
    }
  });
});
