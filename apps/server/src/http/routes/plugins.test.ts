import { afterEach, describe, expect, mock, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { ListOrgPluginsResponse, OrgRole } from "@nakama/core";
import {
  getProfileSoulDir,
  getUserConfigDir,
  PLUGIN_MANIFEST_API_VERSION,
  readApiErrorMessage,
} from "@nakama/core";
import {
  createInMemoryDatabaseAdapter,
  type DatabaseAdapter,
} from "@nakama/db";
import type { AuthService } from "../../services/auth-service";
import { PluginService } from "../../services/plugin-service";
import { setupTestConfigDir } from "../../test-config-dir";
import {
  approvedPluginPackage,
  closePluginPackageRegistry,
  pluginPackage,
  publishPluginPackageVersion,
} from "../../testing/plugin-package-fixture";
import { createMinimalHonoApp } from "../test-app-helpers";
import {
  loginPlatformAdminSession,
  loginUserSession,
  setupFreshInstallSession,
  type TestBrowserSession,
} from "../test-session-helpers";

afterEach(closePluginPackageRegistry);

setupTestConfigDir("nakama-plugins-http-");

const PASSWORD = "password123";

const echoJs = `
export async function run(input) {
  return { ok: true, input };
}
`;

function pluginBundle(
  version = "1.0.0",
  extras: Record<string, string> = {}
): ReturnType<typeof pluginPackage> {
  const manifest = {
    actions: [
      {
        access: "member",
        description: "List notes",
        effect: "read",
        entry: "actions/list.js",
        exposeAsTool: true,
        inputSchema: { type: "object" },
        key: "list",
      },
      {
        access: "admin",
        description: "Wipe notes",
        effect: "write",
        entry: "actions/wipe.js",
        exposeAsTool: true,
        inputSchema: { type: "object" },
        key: "wipe",
      },
    ],
    apiVersion: PLUGIN_MANIFEST_API_VERSION,
    author: "Nakama",
    description: "Notes",
    id: "notes",
    license: "MIT",
    minNakamaVersion: "0.1.0",
    name: "Notes",
    skills: [],
    ui: {
      assetsDir: "ui/assets",
      entryModule: "ui/index.js",
      pageLabel: "Notes",
    },
    version,
  };

  return pluginPackage({
    "actions/list.js": Buffer.from(echoJs),
    "actions/wipe.js": Buffer.from(echoJs),
    "private.js": Buffer.from(echoJs),
    "migrations/001.sql": Buffer.from("SELECT 1;"),
    "nakama.plugin.json": Buffer.from(JSON.stringify(manifest)),
    "secret.txt": Buffer.from("backend-secret"),
    "ui/assets/app.js": Buffer.from("export {}"),
    "ui/index.js": Buffer.from(
      'export const inject = ["slots"]; export function apply(ctx) { ctx.slots.register("page", () => ctx.React.createElement("p", null, "Notes")); }'
    ),
    ...Object.fromEntries(
      Object.entries(extras).map(([key, value]) => [key, Buffer.from(value)])
    ),
  });
}

function createApp(
  options: ConstructorParameters<typeof PluginService>[2] = {}
) {
  const databaseAdapter = createInMemoryDatabaseAdapter();

  const pluginService = new PluginService(
    databaseAdapter,
    getUserConfigDir(),
    options
  );

  return {
    ...createMinimalHonoApp({ databaseAdapter, pluginService }),
    pluginService,
  };
}

async function seedUser(
  databaseAdapter: DatabaseAdapter,
  authService: AuthService,
  input: {
    email: string;
    isPlatformAdmin?: boolean;
    orgId?: string;
    role?: OrgRole;
    userId: string;
  }
) {
  const now = new Date().toISOString();
  await databaseAdapter.createUser({
    createdAt: now,
    email: input.email,
    id: input.userId,
    isPlatformAdmin: input.isPlatformAdmin,
    passwordHash: await authService.hashPassword(PASSWORD),
    updatedAt: now,
  });

  if (input.orgId && input.role) {
    await databaseAdapter.upsertOrgMember({
      createdAt: now,
      orgId: input.orgId,
      role: input.role,
      userId: input.userId,
    });
  }
}

async function jsonRequest(
  app: ReturnType<typeof createApp>["app"],
  path: string,
  session: TestBrowserSession | null,
  init: RequestInit = {},
  orgId?: string | ""
) {
  const headers = new Headers(init.headers);

  if (init.body) {
    headers.set("Content-Type", "application/json");
  }

  if (
    session &&
    init.method &&
    init.method !== "GET" &&
    !headers.has("X-CSRF-Token")
  ) {
    headers.set("X-CSRF-Token", session.csrfToken);
  }

  const requestHeaders = session
    ? session.headers(Object.fromEntries(headers.entries()), orgId)
    : Object.fromEntries(headers.entries());

  return app.fetch(
    new Request(`http://localhost:4310${path}`, {
      ...init,
      headers: requestHeaders,
    })
  );
}

async function installRelease(
  app: ReturnType<typeof createApp>["app"],
  platform: TestBrowserSession,
  archive = pluginBundle()
) {
  const response = await jsonRequest(
    app,
    "/v1/platform/plugins/releases",
    platform,
    {
      body: JSON.stringify(approvedPluginPackage(archive)),
      method: "POST",
    }
  );

  expect(response.status).toBe(200);

  // SAFETY: This test controls the fixture shape at this boundary.
  return response.json() as Promise<{ pluginId: string; version: string }>;
}

describe("plugin HTTP API", () => {
  test("local draft routes require platform approval and CSRF without organization middleware", async () => {
    const { app, authService, databaseAdapter } = createApp();
    const platform = await setupFreshInstallSession(app, databaseAdapter);
    const orgId = platform.orgId!;
    const now = new Date().toISOString();
    await databaseAdapter.upsertProfile({
      id: "local-super",
      orgId,
      name: "Super",
      isSuper: true,
      isDefault: false,
      model: null,
      systemPrompt: "",
      createdAt: now,
      updatedAt: now,
    });

    const directory = resolve(
      getProfileSoulDir(orgId, "local-super"),
      "plugin-drafts/local-notes"
    );

    await mkdir(resolve(directory, "actions"), { recursive: true });
    await writeFile(
      resolve(directory, "package.json"),
      JSON.stringify({ name: "@test/local-notes", version: "1.0.0" })
    );
    await writeFile(
      resolve(directory, "nakama.plugin.json"),
      JSON.stringify({
        id: "local-notes",
        version: "1.0.0",
        apiVersion: 1,
        minNakamaVersion: "0.1.0",
        name: "Local notes",
        description: "Local",
        author: "Test",
        license: "MIT",
        skills: [],
        actions: [
          {
            key: "list",
            entry: "actions/list.js",
            access: "member",
            effect: "read",
            exposeAsTool: true,
            description: "List",
            inputSchema: { type: "object" },
          },
        ],
      })
    );
    await writeFile(resolve(directory, "actions/list.js"), echoJs);
    const input = { orgId, profileId: "local-super", draftId: "local-notes" };
    await seedUser(databaseAdapter, authService, {
      email: "local-admin@example.com",
      userId: "local-admin",
      orgId,
      role: "admin",
    });

    const admin = await loginUserSession(
      app,
      "local-admin@example.com",
      PASSWORD,
      orgId
    );

    for (const path of ["preview-local", "local-file", "install-local"]) {
      const body = JSON.stringify({
        ...input,
        expectedDigest: "a".repeat(64),
        expectedRevision: null,
        path: "actions/list.js",
      });

      expect(
        (
          await jsonRequest(app, `/v1/platform/plugins/${path}`, admin, {
            method: "POST",
            body,
          })
        ).status
      ).toBe(403);
      expect(
        (
          await jsonRequest(app, `/v1/platform/plugins/${path}`, null, {
            method: "POST",
            body,
          })
        ).status
      ).toBe(401);
    }

    const noCsrf = await app.fetch(
      new Request("http://localhost:4310/v1/platform/plugins/preview-local", {
        method: "POST",
        headers: platform.headers({ "Content-Type": "application/json" }),
        body: JSON.stringify(input),
      })
    );

    expect(noCsrf.status).toBe(403);

    const response = await jsonRequest(
      app,
      "/v1/platform/plugins/preview-local",
      platform,
      { method: "POST", body: JSON.stringify(input) }
    );

    expect(response.status).toBe(200);

    // SAFETY: The authenticated test route returns the validated preview DTO.
    const preview = (await response.json()) as {
      digest: string;
      expectedRevision: null;
    };

    const file = await jsonRequest(
      app,
      "/v1/platform/plugins/local-file",
      platform,
      {
        method: "POST",
        body: JSON.stringify({
          ...input,
          expectedDigest: preview.digest,
          path: "actions/list.js",
        }),
      }
    );

    expect(file.status).toBe(200);
    expect(file.headers.get("content-type")).toContain("application/json");

    const installed = await jsonRequest(
      app,
      "/v1/platform/plugins/install-local",
      platform,
      {
        method: "POST",
        body: JSON.stringify({
          ...input,
          expectedDigest: preview.digest,
          expectedRevision: null,
        }),
      }
    );

    expect(installed.status).toBe(200);

    // SAFETY: The preceding successful install route returns an organization installation.
    const installBody = (await installed.json()) as {
      install: { lifecycleState: string; selectedVersion: string };
    };

    expect(installBody.install.lifecycleState).toBe("disabled");

    const exportPath = `/v1/platform/plugins/releases/local-notes/${encodeURIComponent(installBody.install.selectedVersion)}/export`;

    expect((await jsonRequest(app, exportPath, admin)).status).toBe(403);
    expect((await jsonRequest(app, exportPath, null)).status).toBe(401);

    const exported = await jsonRequest(app, exportPath, platform);

    expect(exported.status).toBe(200);
    expect(exported.headers.get("content-disposition")).toContain(
      "local-notes-1.0.0.tgz"
    );
    expect(
      (await new Bun.Archive(await exported.bytes()).files()).has(
        "package/actions/list.js"
      )
    ).toBe(true);
    expect(
      (
        await jsonRequest(
          app,
          "/v1/platform/plugins/releases/local-notes/9.9.9/export",
          platform
        )
      ).status
    ).toBe(404);

    for (const changes of [
      { orgId: "foreign" },
      { profileId: "foreign" },
      { draftId: "../local-notes" },
    ]) {
      expect(
        (
          await jsonRequest(
            app,
            "/v1/platform/plugins/preview-local",
            platform,
            {
              method: "POST",
              body: JSON.stringify({ ...input, ...changes }),
            }
          )
        ).status
      ).toBeGreaterThanOrEqual(400);
    }
  });
  // Fresh setup plus seven role logins can exceed 5s on Windows runners.
  test("AE6 authority matrix for platform, org roles, nonmember, and archived org", async () => {
    const { app, authService, databaseAdapter } = createApp();
    const installer = await setupFreshInstallSession(app, databaseAdapter);
    const orgId = installer.orgId!;

    await seedUser(databaseAdapter, authService, {
      email: "org-admin@example.com",
      orgId,
      role: "admin",
      userId: "user_org_admin",
    });
    await seedUser(databaseAdapter, authService, {
      email: "member@example.com",
      orgId,
      role: "member",
      userId: "user_member",
    });
    await seedUser(databaseAdapter, authService, {
      email: "outsider@example.com",
      userId: "user_outsider",
    });
    await seedUser(databaseAdapter, authService, {
      email: "archived@example.com",
      orgId: "org_archived",
      role: "admin",
      userId: "user_archived",
    });
    const now = new Date().toISOString();
    await databaseAdapter.upsertOrganization({
      archivedAt: now,
      createdAt: now,
      id: "org_archived",
      name: "Archived",
      slug: "archived",
      updatedAt: now,
    });

    const platform = await loginPlatformAdminSession(
      app,
      authService,
      databaseAdapter
    );

    const admin = await loginUserSession(
      app,
      "org-admin@example.com",
      PASSWORD,
      orgId
    );

    const member = await loginUserSession(
      app,
      "member@example.com",
      PASSWORD,
      orgId
    );

    const outsider = await loginUserSession(
      app,
      "outsider@example.com",
      PASSWORD
    );

    const archived = await loginUserSession(
      app,
      "archived@example.com",
      PASSWORD,
      "org_archived"
    );

    const previewBody = pluginBundle();

    expect(
      (
        await jsonRequest(
          app,
          "/v1/platform/plugins/releases/preview",
          platform,
          {
            body: JSON.stringify(previewBody),
            method: "POST",
          }
        )
      ).status
    ).toBe(200);
    expect(
      (
        await jsonRequest(app, "/v1/platform/plugins/releases/preview", admin, {
          body: JSON.stringify(previewBody),
          method: "POST",
        })
      ).status
    ).toBe(403);

    await installRelease(app, platform);

    expect((await jsonRequest(app, "/v1/plugins", admin)).status).toBe(200);
    expect((await jsonRequest(app, "/v1/plugins", member)).status).toBe(200);
    expect(
      (await jsonRequest(app, "/v1/plugins", outsider, {}, orgId)).status
    ).toBe(404);
    expect(
      (await jsonRequest(app, "/v1/plugins", archived, {}, "org_archived"))
        .status
    ).toBe(404);
    expect(
      (await jsonRequest(app, "/v1/plugins", platform, {}, orgId)).status
    ).toBe(403);

    const add = await jsonRequest(app, "/v1/plugins/notes/install", admin, {
      body: JSON.stringify({}),
      method: "POST",
    });

    expect(add.status).toBe(200);
    // SAFETY: This test controls the fixture shape at this boundary.
    const added = (await add.json()) as { revision: number };

    expect(
      (
        await jsonRequest(app, "/v1/plugins/notes/enable", member, {
          body: JSON.stringify({ expectedRevision: added.revision }),
          method: "POST",
        })
      ).status
    ).toBe(403);
    expect(
      (
        await jsonRequest(app, "/v1/plugins/notes/enable", member, {
          body: JSON.stringify({ expectedRevision: added.revision }),
          method: "POST",
        })
      ).status
    ).toBe(403);

    await seedUser(databaseAdapter, authService, {
      email: "platform-member@example.com",
      isPlatformAdmin: true,
      orgId,
      role: "member",
      userId: "user_platform_member",
    });

    const platformMember = await loginUserSession(
      app,
      "platform-member@example.com",
      PASSWORD,
      orgId
    );

    const enabled = await jsonRequest(
      app,
      "/v1/plugins/notes/enable",
      platformMember,
      {
        body: JSON.stringify({ expectedRevision: added.revision }),
        method: "POST",
      }
    );

    expect(enabled.status).toBe(200);

    expect(
      (await jsonRequest(app, `/v1/plugins/ui/${orgId}/notes/`, member)).status
    ).toBe(200);
    expect(
      (
        await jsonRequest(app, "/v1/plugins/notes/actions/list", member, {
          body: JSON.stringify({ input: {} }),
          method: "POST",
        })
      ).status
    ).toBe(200);
  }, 30_000);

  test("crafted UI paths cannot leave the enabled UI directory and require auth", async () => {
    const { app, authService, databaseAdapter, pluginService } = createApp();
    const admin = await setupFreshInstallSession(app, databaseAdapter);

    const platform = await loginPlatformAdminSession(
      app,
      authService,
      databaseAdapter
    );

    await installRelease(app, platform);
    await installRelease(app, platform, pluginBundle("1.0.1"));

    const added = await pluginService.addOrgPlugin(
      admin.orgId!,
      "notes",
      "1.0.0"
    );

    await pluginService.enableOrgPlugin(admin.orgId!, "notes", added.revision);

    const orgId = admin.orgId!;

    const redirect = await jsonRequest(
      app,
      `/v1/plugins/ui/${orgId}/notes?theme=dark`,
      admin
    );

    expect(redirect.status).toBe(302);
    expect(redirect.headers.get("location")).toBe(
      `/v1/plugins/ui/${orgId}/notes/?theme=dark`
    );

    const document = await jsonRequest(
      app,
      `/v1/plugins/ui/${orgId}/notes/`,
      admin
    );

    expect(document.status).toBe(200);
    expect(await document.text()).toContain("export function apply");

    const asset = await jsonRequest(
      app,
      `/v1/plugins/ui/${orgId}/notes/assets/app.js`,
      admin
    );

    expect(asset.status).toBe(200);

    const forbidden = [
      `/v1/plugins/ui/${orgId}/notes/secret.txt`,
      `/v1/plugins/ui/${orgId}/notes/private.js`,
      `/v1/plugins/ui/${orgId}/notes/migrations/001.sql`,
      `/v1/plugins/ui/${orgId}/notes/../1.0.1/ui/index.js`,
      `/v1/plugins/ui/${orgId}/notes/%2e%2e/secret.txt`,
      `/v1/plugins/ui/${orgId}/notes/assets/../../secret.txt`,
    ];

    for (const path of forbidden) {
      expect((await jsonRequest(app, path, admin)).status).toBe(404);
    }

    expect(
      (await jsonRequest(app, `/v1/plugins/ui/${orgId}/notes/`, null)).status
    ).toBe(401);
    expect(
      (
        await jsonRequest(
          app,
          `/v1/plugins/ui/${orgId}/notes/assets/app.js`,
          null
        )
      ).status
    ).toBe(401);
  });

  test("serves a release's icon file to members only, never as a page", async () => {
    const { app, authService, databaseAdapter } = createApp();
    const admin = await setupFreshInstallSession(app, databaseAdapter);

    const platform = await loginPlatformAdminSession(
      app,
      authService,
      databaseAdapter
    );

    await installRelease(
      app,
      platform,
      pluginPackage({
        "logo.svg": "<svg/>",
        "nakama.plugin.json": JSON.stringify({
          apiVersion: PLUGIN_MANIFEST_API_VERSION,
          author: "Nakama",
          description: "Notes",
          icon: "logo.svg",
          id: "notes",
          license: "MIT",
          minNakamaVersion: "0.1.0",
          name: "Notes",
          version: "1.0.0",
        }),
      })
    );

    const path = "/v1/plugins/notes/icon?version=1.0.0";
    const icon = await jsonRequest(app, path, admin);
    expect(icon.status).toBe(200);
    expect(icon.headers.get("content-type")).toBe("image/svg+xml");
    expect(icon.headers.get("content-disposition")).toBe("attachment");
    expect(await icon.text()).toBe("<svg/>");
    expect((await jsonRequest(app, path, null)).status).toBe(401);
    expect(
      (await jsonRequest(app, "/v1/plugins/notes/icon?version=9.9.9", admin))
        .status
    ).toBe(404);
  });

  test("plugin modules use JavaScript MIME and retain frame protection", async () => {
    const { app, authService, databaseAdapter, pluginService } = createApp();
    const admin = await setupFreshInstallSession(app, databaseAdapter);

    const platform = await loginPlatformAdminSession(
      app,
      authService,
      databaseAdapter
    );

    await installRelease(app, platform);
    const added = await pluginService.addOrgPlugin(admin.orgId!, "notes");
    await pluginService.enableOrgPlugin(admin.orgId!, "notes", added.revision);

    const document = await jsonRequest(
      app,
      `/v1/plugins/ui/${admin.orgId}/notes/`,
      admin
    );

    expect(document.headers.get("Content-Type")).toContain("javascript");
    expect(document.headers.get("X-Frame-Options")).toBe("DENY");
    expect(document.headers.get("Content-Security-Policy") ?? "").not.toContain(
      "frame-ancestors 'self'"
    );

    const list = await jsonRequest(app, "/v1/plugins", admin);
    expect(list.headers.get("X-Frame-Options")).toBe("DENY");
    expect(list.headers.get("Content-Security-Policy") ?? "").not.toContain(
      "frame-ancestors"
    );

    const login = await app.fetch(
      new Request("http://localhost:4310/v1/auth/login", {
        body: JSON.stringify({
          email: "admin@example.com",
          password: "password123",
        }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      })
    );

    expect(login.headers.get("X-Frame-Options")).toBe("DENY");

    const setup = await app.fetch(
      new Request("http://localhost:4310/v1/auth/setup", { method: "GET" })
    );

    expect(setup.headers.get("X-Frame-Options")).toBe("DENY");

    const health = await app.fetch(new Request("http://localhost:4310/health"));
    expect(health.headers.get("X-Frame-Options")).toBe("DENY");
  });

  test("module path org and action header org do not fall back to another cookie org", async () => {
    const { app, authService, databaseAdapter, pluginService } = createApp();
    const admin = await setupFreshInstallSession(app, databaseAdapter);
    const orgA = admin.orgId!;
    const now = new Date().toISOString();
    await databaseAdapter.upsertOrganization({
      createdAt: now,
      id: "org_b",
      name: "Org B",
      slug: "org-b",
      updatedAt: now,
    });
    const adminUser = await databaseAdapter.getUserByEmail("admin@example.com");
    await databaseAdapter.upsertOrgMember({
      createdAt: now,
      orgId: "org_b",
      role: "admin",
      userId: adminUser!.id,
    });

    const platform = await loginPlatformAdminSession(
      app,
      authService,
      databaseAdapter
    );

    await installRelease(app, platform);
    const added = await pluginService.addOrgPlugin(orgA, "notes");
    await pluginService.enableOrgPlugin(orgA, "notes", added.revision);

    const switched = await jsonRequest(app, "/v1/auth/active-org", admin, {
      body: JSON.stringify({ orgId: "org_b" }),
      method: "POST",
    });

    expect(switched.status).toBe(200);

    const pathOnly = await jsonRequest(
      app,
      `/v1/plugins/ui/${orgA}/notes/`,
      admin,
      {},
      ""
    );

    expect(pathOnly.status).toBe(200);

    const conflict = await jsonRequest(
      app,
      `/v1/plugins/ui/${orgA}/notes/`,
      admin,
      { headers: { "X-Org-Id": "org_b" } },
      ""
    );

    expect(conflict.status).toBe(400);

    const actionOnA = await jsonRequest(
      app,
      "/v1/plugins/notes/actions/list",
      admin,
      {
        body: JSON.stringify({ input: {} }),
        method: "POST",
      },
      orgA
    );

    expect(actionOnA.status).toBe(200);

    const actionOnCookieB = await jsonRequest(
      app,
      "/v1/plugins/notes/actions/list",
      admin,
      {
        body: JSON.stringify({ input: {} }),
        method: "POST",
      },
      ""
    );

    expect(actionOnCookieB.status).toBe(400);
  });

  test("unknown, disabled, and unauthorized actions fail before execution", async () => {
    const { app, authService, databaseAdapter, pluginService } = createApp();
    const admin = await setupFreshInstallSession(app, databaseAdapter);
    await seedUser(databaseAdapter, authService, {
      email: "member@example.com",
      orgId: admin.orgId,
      role: "member",
      userId: "user_member",
    });

    const member = await loginUserSession(
      app,
      "member@example.com",
      PASSWORD,
      admin.orgId
    );

    const platform = await loginPlatformAdminSession(
      app,
      authService,
      databaseAdapter
    );

    await installRelease(app, platform);
    await pluginService.addOrgPlugin(admin.orgId!, "notes");

    const disabled = await jsonRequest(
      app,
      "/v1/plugins/notes/actions/list",
      member,
      { body: JSON.stringify({ input: {} }), method: "POST" }
    );

    expect(disabled.status).toBe(409);

    const added = await pluginService.getOrgPluginDetail(admin.orgId!, "notes");
    await pluginService.enableOrgPlugin(admin.orgId!, "notes", added!.revision);

    const unknown = await jsonRequest(
      app,
      "/v1/plugins/notes/actions/missing",
      member,
      { body: JSON.stringify({ input: {} }), method: "POST" }
    );

    expect(unknown.status).toBe(404);

    const adminOnly = await jsonRequest(
      app,
      "/v1/plugins/notes/actions/wipe",
      member,
      { body: JSON.stringify({ input: {} }), method: "POST" }
    );

    expect(adminOnly.status).toBe(403);

    const allowed = await jsonRequest(
      app,
      "/v1/plugins/notes/actions/list",
      member,
      { body: JSON.stringify({ input: { q: "n" } }), method: "POST" }
    );

    expect(allowed.status).toBe(200);
    await expect(allowed.json()).resolves.toMatchObject({
      result: { input: { q: "n" }, ok: true },
    });
  });

  test("an action error reaches the caller while host failures stay generic", async () => {
    const { app, authService, databaseAdapter, pluginService } = createApp();
    const admin = await setupFreshInstallSession(app, databaseAdapter);

    const platform = await loginPlatformAdminSession(
      app,
      authService,
      databaseAdapter
    );

    await installRelease(
      app,
      platform,
      pluginBundle("1.0.0", {
        "actions/list.js":
          'export async function run() { throw new Error("contract_end must be an ISO-8601 date"); }',
        "actions/wipe.js":
          'export async function run(input, context) { await context.host({ type: "missing" }); return null; }',
      })
    );
    await pluginService.addOrgPlugin(admin.orgId!, "notes");
    const added = await pluginService.getOrgPluginDetail(admin.orgId!, "notes");
    await pluginService.enableOrgPlugin(admin.orgId!, "notes", added!.revision);

    const rejected = await jsonRequest(
      app,
      "/v1/plugins/notes/actions/list",
      admin,
      { body: JSON.stringify({ input: {} }), method: "POST" }
    );

    expect(rejected.status).toBe(422);
    expect(await readApiErrorMessage(rejected)).toBe(
      "contract_end must be an ISO-8601 date"
    );

    const hostFailure = await jsonRequest(
      app,
      "/v1/plugins/notes/actions/wipe",
      admin,
      { body: JSON.stringify({ input: {} }), method: "POST" }
    );

    expect(hostFailure.status).toBe(500);
    expect(await readApiErrorMessage(hostFailure)).toBe(
      "An unexpected server error occurred."
    );
  });

  test("an action that runs past its deadline fails like an action error unless the host held it up", async () => {
    const { app, authService, databaseAdapter, pluginService } = createApp({
      // A host call that answers only when the deadline cancels it.
      onHostRequest: (_request, _context, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener(
            "abort",
            () => reject(new Error("host call cancelled")),
            { once: true }
          );
        }),
    });

    const admin = await setupFreshInstallSession(app, databaseAdapter);

    const platform = await loginPlatformAdminSession(
      app,
      authService,
      databaseAdapter
    );

    await installRelease(
      app,
      platform,
      pluginBundle("1.0.0", {
        "actions/list.js":
          'export async function run() { console.error("stderr-secret-7f3a"); await new Promise((resolve) => setTimeout(resolve, 60_000)); }',
        "actions/wipe.js":
          'export async function run(input, context) { await context.host({ type: "slow" }); return null; }',
      })
    );
    await pluginService.addOrgPlugin(admin.orgId!, "notes");
    const added = await pluginService.getOrgPluginDetail(admin.orgId!, "notes");
    await pluginService.enableOrgPlugin(admin.orgId!, "notes", added!.revision);

    const previousTimeout = process.env.NAKAMA_CUSTOM_TOOL_TIMEOUT_MS;
    process.env.NAKAMA_CUSTOM_TOOL_TIMEOUT_MS = "1000";

    try {
      const timedOut = await jsonRequest(
        app,
        "/v1/plugins/notes/actions/list",
        admin,
        { body: JSON.stringify({ input: {} }), method: "POST" }
      );

      expect(timedOut.status).toBe(422);
      expect(await readApiErrorMessage(timedOut)).not.toContain(
        "stderr-secret-7f3a"
      );

      const hostHeldUp = await jsonRequest(
        app,
        "/v1/plugins/notes/actions/wipe",
        admin,
        { body: JSON.stringify({ input: {} }), method: "POST" }
      );

      expect(hostHeldUp.status).toBe(500);
    } finally {
      if (previousTimeout === undefined) {
        delete process.env.NAKAMA_CUSTOM_TOOL_TIMEOUT_MS;
      } else {
        process.env.NAKAMA_CUSTOM_TOOL_TIMEOUT_MS = previousTimeout;
      }
    }
  }, 30_000);

  test("cookie-authenticated mutations require CSRF including npm package installs", async () => {
    const { app, authService, databaseAdapter } = createApp();
    await setupFreshInstallSession(app, databaseAdapter);

    const platform = await loginPlatformAdminSession(
      app,
      authService,
      databaseAdapter
    );

    const source = pluginBundle();

    const missingCsrf = await app.fetch(
      new Request(
        "http://localhost:4310/v1/platform/plugins/releases/preview",
        {
          body: JSON.stringify(source),
          headers: platform.headers({ "Content-Type": "application/json" }),
          method: "POST",
        }
      )
    );

    expect(missingCsrf.status).toBe(403);

    const missingCsrfInstall = await app.fetch(
      new Request("http://localhost:4310/v1/platform/plugins/releases", {
        body: JSON.stringify(approvedPluginPackage(source)),
        headers: platform.headers({ "Content-Type": "application/json" }),
        method: "POST",
      })
    );

    expect(missingCsrfInstall.status).toBe(403);

    const missingApproval = await jsonRequest(
      app,
      "/v1/platform/plugins/releases",
      platform,
      {
        body: JSON.stringify(source),
        method: "POST",
      }
    );

    expect(missingApproval.status).toBe(400);

    const withCsrf = await jsonRequest(
      app,
      "/v1/platform/plugins/releases",
      platform,
      {
        body: JSON.stringify(approvedPluginPackage(source)),
        method: "POST",
      }
    );

    expect(withCsrf.status).toBe(200);
  });

  test("cannot remove a release while an installation or retained schema depends on it", async () => {
    const { app, authService, databaseAdapter, pluginService } = createApp();
    const admin = await setupFreshInstallSession(app, databaseAdapter);

    const platform = await loginPlatformAdminSession(
      app,
      authService,
      databaseAdapter
    );

    await installRelease(app, platform);
    const added = await pluginService.addOrgPlugin(admin.orgId!, "notes");

    const blocked = await jsonRequest(
      app,
      "/v1/platform/plugins/releases/notes/1.0.0",
      platform,
      { method: "DELETE" }
    );

    expect(blocked.status).toBe(409);

    await pluginService.uninstallOrgPlugin(
      admin.orgId!,
      "notes",
      added.revision
    );

    const stillBlocked = await jsonRequest(
      app,
      "/v1/platform/plugins/releases/notes/1.0.0",
      platform,
      { method: "DELETE" }
    );

    expect(stillBlocked.status).toBe(409);

    const retained = await pluginService.getOrgPluginDetail(
      admin.orgId!,
      "notes"
    );

    await pluginService.deleteRetainedPluginData(
      admin.orgId!,
      "notes",
      retained!.revision
    );

    const removed = await jsonRequest(
      app,
      "/v1/platform/plugins/releases/notes/1.0.0",
      platform,
      { method: "DELETE" }
    );

    expect(removed.status).toBe(204);
  });

  test("a newer registry version of an approved plugin is reported to platform admins only", async () => {
    const { app, authService, databaseAdapter } = createApp();
    const installer = await setupFreshInstallSession(app, databaseAdapter);

    await seedUser(databaseAdapter, authService, {
      email: "org-admin@example.com",
      orgId: installer.orgId!,
      role: "admin",
      userId: "user_org_admin",
    });

    const orgAdmin = await loginUserSession(
      app,
      "org-admin@example.com",
      PASSWORD,
      installer.orgId!
    );

    const platform = await loginPlatformAdminSession(
      app,
      authService,
      databaseAdapter
    );

    const source = pluginBundle();
    await installRelease(app, platform, source);

    const updates = async () => {
      const response = await jsonRequest(
        app,
        "/v1/platform/plugins/updates",
        platform
      );

      expect(response.status).toBe(200);

      return (await response.json()).updates;
    };

    expect(await updates()).toEqual([]);

    publishPluginPackageVersion(source.packageName, "1.1.0");

    expect(await updates()).toEqual([
      { packageName: source.packageName, pluginId: "notes", version: "1.1.0" },
    ]);

    const forbidden = await jsonRequest(
      app,
      "/v1/platform/plugins/updates",
      orgAdmin
    );

    expect(forbidden.status).toBe(403);
  });

  test("update preview includes lifecycle errors and removed contributions", async () => {
    const { app, authService, databaseAdapter, pluginService } = createApp();
    const admin = await setupFreshInstallSession(app, databaseAdapter);

    const platform = await loginPlatformAdminSession(
      app,
      authService,
      databaseAdapter
    );

    await installRelease(app, platform);
    await installRelease(
      app,
      platform,
      pluginBundle("1.1.0", {
        "nakama.plugin.json": JSON.stringify({
          actions: [],
          apiVersion: PLUGIN_MANIFEST_API_VERSION,
          author: "Nakama",
          description: "Notes",
          id: "notes",
          license: "MIT",
          minNakamaVersion: "0.1.0",
          name: "Notes",
          skills: [],
          version: "1.1.0",
        }),
      })
    );

    const added = await pluginService.addOrgPlugin(
      admin.orgId!,
      "notes",
      "1.0.0"
    );

    await pluginService.enableOrgPlugin(admin.orgId!, "notes", added.revision);

    const enabled = await pluginService.getOrgPluginDetail(
      admin.orgId!,
      "notes"
    );

    await pluginService.disableOrgPlugin(
      admin.orgId!,
      "notes",
      enabled!.revision
    );

    const preview = await jsonRequest(
      app,
      "/v1/plugins/notes/update/preview?targetVersion=1.1.0",
      admin
    );

    expect(preview.status).toBe(200);
    await expect(preview.json()).resolves.toMatchObject({
      lastLifecycleError: null,
      removedActionKeys: ["list", "wipe"],
    });
  });

  test.each(["workflows", "supermemory", "data-view"])(
    "org admin installs official %s; member and CSRF failures are blocked",
    async (pluginId) => {
      const workerManager = {
        registerPluginWorkers: mock(async () => {}),
        unregisterPluginWorkers: mock(async () => {}),
      };

      const { app, authService, databaseAdapter } = createApp({
        workerManager,
        officialPackagesDir: resolve(
          import.meta.dir,
          "../../../../../packages/plugins"
        ),
        onHostRequest: async () => [],
      });

      const admin = await setupFreshInstallSession(app, databaseAdapter);
      const orgId = admin.orgId!;
      const catalog = await jsonRequest(app, "/v1/plugins/official", admin);
      expect(catalog.status).toBe(200);
      expect((await catalog.json()).plugins[0].id).toBe("workflows");
      const path = `/v1/plugins/official/${pluginId}/install`;

      const denied = await jsonRequest(app, path, admin, {
        method: "POST",
        headers: { "X-CSRF-Token": "invalid" },
      });

      expect(denied.status).toBe(403);
      await seedUser(databaseAdapter, authService, {
        email: "official-member@example.com",
        orgId,
        role: "member",
        userId: "official_member",
      });

      const member = await loginUserSession(
        app,
        "official-member@example.com",
        PASSWORD,
        orgId
      );

      expect(
        (await jsonRequest(app, path, member, { method: "POST" })).status
      ).toBe(403);
      const installed = await jsonRequest(app, path, admin, { method: "POST" });
      expect(installed.status).toBe(200);

      if (pluginId === "supermemory") {
        expect(workerManager.registerPluginWorkers).toHaveBeenCalledWith(
          expect.objectContaining({ orgId, pluginId }),
          true
        );
      }

      const install = (await installed.json()).install;
      expect(install.lifecycleState).toBe("enabled");
      const reinstallPath = `/v1/plugins/official/${pluginId}/reinstall`;

      const reinstallRequest = {
        method: "POST",
        body: JSON.stringify({ expectedRevision: install.revision }),
      };

      expect(
        (await jsonRequest(app, reinstallPath, member, reinstallRequest)).status
      ).toBe(403);
      expect(
        (
          await jsonRequest(app, reinstallPath, admin, {
            ...reinstallRequest,
            headers: { "X-CSRF-Token": "invalid" },
          })
        ).status
      ).toBe(403);
      expect(
        (
          await jsonRequest(app, reinstallPath, admin, {
            method: "POST",
            body: "{}",
          })
        ).status
      ).toBe(400);

      const reinstalled = await jsonRequest(
        app,
        reinstallPath,
        admin,
        reinstallRequest
      );

      expect(reinstalled.status).toBe(200);
      const refreshed = (await reinstalled.json()).install;
      expect(refreshed.lifecycleState).toBe("enabled");
      expect(refreshed.selectedVersion).not.toBe(install.selectedVersion);
      expect(
        (await jsonRequest(app, reinstallPath, admin, reinstallRequest)).status
      ).toBe(409);

      const disabled = await jsonRequest(
        app,
        `/v1/plugins/${pluginId}/disable`,
        admin,
        {
          method: "POST",
          body: JSON.stringify({ expectedRevision: refreshed.revision }),
        }
      );

      expect(disabled.status).toBe(200);

      const removed = await jsonRequest(
        app,
        `/v1/plugins/${pluginId}/uninstall`,
        admin,
        {
          method: "POST",
          body: JSON.stringify({
            expectedRevision: (await disabled.json()).revision,
          }),
        }
      );

      expect(removed.status).toBe(200);
      const retained = await removed.json();
      expect(retained.lifecycleState).toBe("retained");

      const savedData = (await databaseAdapter.getOrgPlugin(orgId, pluginId))
        ?.databaseGeneration;

      const restored = await jsonRequest(app, reinstallPath, admin, {
        method: "POST",
        body: JSON.stringify({ expectedRevision: retained.revision }),
      });

      expect(restored.status).toBe(200);
      const restoredInstall = (await restored.json()).install;
      expect(restoredInstall.lifecycleState).toBe("enabled");
      expect(
        (await databaseAdapter.getOrgPlugin(orgId, pluginId))
          ?.databaseGeneration
      ).toBe(savedData);
      const listed = await jsonRequest(app, "/v1/plugins", member);
      expect(
        (await listed.json()).plugins.some(
          (plugin: ListOrgPluginsResponse["plugins"][number]) =>
            plugin.pluginId === pluginId && plugin.lifecycleState === "enabled"
        )
      ).toBe(true);
    }
  );
});
