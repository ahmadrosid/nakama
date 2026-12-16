import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import type {
  ListProvidersResponse,
  ModelsResponse,
  OrgRole,
} from "@nakama/core";
import {
  getChannelConfigDir,
  withPairingConfigLock,
} from "@nakama/core/channel-config-shared";
import { ChannelSessionStore } from "@nakama/core/channel-session-store";
import { saveTelegramConfig } from "@nakama/core/telegram-config";
import {
  getWhatsAppConfigDir,
  loadWhatsAppConfigFile,
  syncWhatsAppOwnerPairing,
} from "@nakama/core/whatsapp-config";
import {
  getWhatsAppWorkerStatus,
  writeWhatsAppQrCode,
} from "@nakama/core/whatsapp-worker";
import { createInMemoryDatabaseAdapter } from "@nakama/db";
import { AgentService } from "../../services/agent-service";
import { setupTestConfigDir } from "../../test-config-dir";
import type { ServerOptions } from "../context";
import { createMinimalHonoApp } from "../test-app-helpers";
import {
  type AppFetch,
  loginUserSession,
  seedOrgAdmin,
} from "../test-session-helpers";

setupTestConfigDir("nakama-settings-rbac-test-");

test("a channel config request while the config is locked returns 503", async () => {
  const db = createInMemoryDatabaseAdapter();

  const { app, authService } = createMinimalHonoApp({
    agent: new AgentService(null, null, db),
    databaseAdapter: db,
  });

  await seedOrgAdmin(db, {
    authService,
    email: "busy@lock.test",
    orgId: "lock_org",
    password: "password123",
    profileId: "profile_lock",
    userId: "lock_user",
  });

  const session = await loginUserSession(
    app,
    "busy@lock.test",
    "password123",
    "lock_org"
  );

  const owner = { orgId: "lock_org", profileId: "profile_lock" };
  await saveTelegramConfig(owner, { botToken: "123456:lock-test-token" });

  const actions = {
    discord: ["handshake"],
    slack: ["handshake"],
    telegram: ["handshake", "requests/42/approve"],
  };

  const statuses = await Promise.all(
    (["telegram", "discord", "slack"] as const).map((channel) =>
      withPairingConfigLock(getChannelConfigDir(channel, owner), () =>
        Promise.all(
          actions[channel].map(
            async (action) =>
              (
                await callRoute(app, session, {
                  method: "POST",
                  path: `/v1/settings/${channel}/${action}?profileId=profile_lock`,
                })
              ).status
          )
        )
      )
    )
  );

  expect(statuses).toEqual([[503, 503], [503], [503]]);
}, 15_000);

type SystemStatusStub = Pick<ServerOptions["systemStatus"], "getStatus">;

test("WhatsApp HTTP settings, profiles, QR codes and reconnect are isolated by organization", async () => {
  const db = createInMemoryDatabaseAdapter();
  const service = new AgentService(null, null, db);
  const workerCalls: string[] = [];

  const { app, authService } = createMinimalHonoApp({
    databaseAdapter: db,
    agent: service,
    workerManager: {
      getWorkerStatus: async () => ({ managed: true, status: "online" }),
      saveChannelConfig: async <T>(
        _name: string,
        owner: { orgId: string; profileId: string },
        save: () => Promise<T>
      ) => {
        workerCalls.push("stop:" + owner.orgId + ":" + owner.profileId);
        const result = await save();
        workerCalls.push("start:" + owner.orgId + ":" + owner.profileId);

        return result;
      },
      stopWorker: async (
        _name: string,
        owner: { orgId: string; profileId: string }
      ) => {
        workerCalls.push("stop:" + owner.orgId + ":" + owner.profileId);
      },
      startWorker: async (
        _name: string,
        owner: { orgId: string; profileId: string }
      ) => {
        workerCalls.push("start:" + owner.orgId + ":" + owner.profileId);
      },
    },
  });

  for (const id of ["a", "b"]) {
    await seedOrgAdmin(db, {
      authService,
      orgId: "wa_" + id,
      userId: "wa_user_" + id,
      email: id + "@wa.test",
      password: "password123",
      profileId: "profile_wa_" + id,
    });
  }

  const a = await loginUserSession(app, "a@wa.test", "password123", "wa_a");
  const b = await loginUserSession(app, "b@wa.test", "password123", "wa_b");

  for (const [id, session] of [
    ["a", a],
    ["b", b],
  ] as const) {
    const saved = await callRoute(app, session, {
      method: "PUT",
      path: `/v1/settings/whatsapp?profileId=profile_wa_${id}`,
      body: {
        profileId: "profile_wa_" + id,
        allowedPhones: id === "a" ? "628111111111" : "628222222222",
      },
    });

    expect(saved.status).toBe(200);
  }

  const foreignProfile = await callRoute(app, a, {
    method: "PUT",
    path: "/v1/settings/whatsapp?profileId=profile_wa_b",
    body: { profileId: "profile_wa_b" },
  });

  expect(foreignProfile.status).toBe(404);

  const foreignOrg = await app.fetch(
    new Request("http://localhost:4310/v1/settings/whatsapp", {
      headers: a.headers({}, "wa_b"),
    })
  );

  expect(foreignOrg.status).toBe(404);
  await writeWhatsAppQrCode("qr-a", {
    orgId: "wa_a",
    profileId: "profile_wa_a",
  });
  await writeWhatsAppQrCode("qr-b", {
    orgId: "wa_b",
    profileId: "profile_wa_b",
  });
  expect(
    (
      await getWhatsAppWorkerStatus({
        orgId: "wa_a",
        profileId: "profile_wa_a",
      })
    ).qrCode
  ).toBe("qr-a");
  expect(
    (
      await getWhatsAppWorkerStatus({
        orgId: "wa_b",
        profileId: "profile_wa_b",
      })
    ).qrCode
  ).toBe("qr-b");
  await syncWhatsAppOwnerPairing(
    { ownerJid: "628222222222@s.whatsapp.net" },
    { orgId: "wa_b", profileId: "profile_wa_b" }
  );

  const reconnect = await callRoute(app, a, {
    method: "POST",
    path: "/v1/settings/whatsapp/reconnect?profileId=profile_wa_a",
  });

  expect(reconnect.status).toBe(200);
  expect(workerCalls).toEqual([
    "stop:wa_a:profile_wa_a",
    "start:wa_a:profile_wa_a",
  ]);
  expect(
    (
      await getWhatsAppWorkerStatus({
        orgId: "wa_b",
        profileId: "profile_wa_b",
      })
    ).qrCode
  ).toBe("qr-b");
  expect(
    (await loadWhatsAppConfigFile({ orgId: "wa_b", profileId: "profile_wa_b" }))
      ?.pairedJid
  ).toBe("628222222222@s.whatsapp.net");
  expect(
    (await loadWhatsAppConfigFile({ orgId: "wa_a", profileId: "profile_wa_a" }))
      ?.profileId
  ).toBe("profile_wa_a");

  const readB = await callRoute(app, b, {
    method: "GET",
    path: "/v1/settings/whatsapp?profileId=profile_wa_b",
  });

  expect(await readB.json()).toMatchObject({
    profileId: "profile_wa_b",
    allowedPhones: ["628222222222"],
  });

  const ownerA = { orgId: "wa_a", profileId: "profile_wa_a" };
  const first = await service.createSession("wa_a", "whatsapp", "profile_wa_a");

  const second = await service.createSession(
    "wa_a",
    "whatsapp",
    "profile_wa_a"
  );

  const hidden = await service.createSession(
    "wa_a",
    "whatsapp",
    "profile_wa_a"
  );

  const unbound = await service.createSession(
    "wa_a",
    "whatsapp",
    "profile_wa_a"
  );

  // A chat with no message is not listed.
  for (const sessionId of [first, second, hidden, unbound]) {
    await db.appendMessagesForSession(sessionId, [
      {
        createdAt: new Date().toISOString(),
        id: "message_" + sessionId,
        payload: { content: "hello", role: "user" },
        seq: 0,
        sessionId,
      },
    ]);
  }

  const chats = new ChannelSessionStore(
    join(getWhatsAppConfigDir(ownerA), "chat-sessions.json")
  );

  const updatedAt = new Date().toISOString();
  chats.set("628111111111@s.whatsapp.net", {
    profileId: "profile_wa_a",
    sessionId: second,
    sessionIds: [first, second],
    updatedAt,
  });
  chats.set("99887766@lid", {
    phone: "628333333333",
    profileId: "profile_wa_a",
    sessionId: hidden,
    updatedAt,
  });
  chats.set("5550001@lid", {
    profileId: "profile_wa_a",
    sessionId: "session_deleted",
    updatedAt,
  });
  await chats.save();

  const conversationsA = await callRoute(app, a, {
    method: "GET",
    path: "/v1/settings/whatsapp/conversations?profileId=profile_wa_a",
  });

  expect(conversationsA.status).toBe(200);

  // SAFETY: The route returns ListWhatsAppConversationsResponse; the assertions below check each field read.
  const { conversations } = (await conversationsA.json()) as {
    conversations: {
      name: string | null;
      phone: string | null;
      sessions: { id: string }[];
    }[];
  };

  const byPhone = new Map(
    conversations.map((conversation) => [
      conversation.phone,
      conversation.sessions.map((session) => session.id).sort(),
    ])
  );

  expect(byPhone).toEqual(
    new Map([
      ["628111111111", [first, second].sort()],
      ["628333333333", [hidden]],
    ])
  );
  expect(JSON.stringify(conversations)).not.toContain(unbound);

  // A closed chat stays in the number's history.
  expect(await service.closeSession(first, "wa_a", { orgRole: "admin" })).toBe(
    true
  );

  const afterClose = await callRoute(app, a, {
    method: "GET",
    path: "/v1/settings/whatsapp/conversations?profileId=profile_wa_a",
  });

  expect(JSON.stringify(await afterClose.json())).toContain(first);

  const conversationsForeign = await callRoute(app, b, {
    method: "GET",
    path: "/v1/settings/whatsapp/conversations?profileId=profile_wa_a",
  });

  expect(conversationsForeign.status).toBe(404);

  const conversationsB = await callRoute(app, b, {
    method: "GET",
    path: "/v1/settings/whatsapp/conversations?profileId=profile_wa_b",
  });

  expect(await conversationsB.json()).toEqual({
    conversations: [],
    truncated: false,
  });

  // A chat file that is not JSON gives a clear error, not a parse crash.
  await Bun.write(
    join(getWhatsAppConfigDir(ownerA), "chat-sessions.json"),
    '{"628111111111@s.whatsapp.net": {'
  );

  const conversationsBroken = await callRoute(app, a, {
    method: "GET",
    path: "/v1/settings/whatsapp/conversations?profileId=profile_wa_a",
  });

  expect(conversationsBroken.status).toBe(500);
  expect(await conversationsBroken.json()).not.toHaveProperty("stack");
});

const ORG_ID = "org_settings_rbac";

const PASSWORD = "password123";

// These settings are install-wide: changing them affects every organization.
const INSTALL_WRITES: { body?: unknown; method: string; path: string }[] = [
  { method: "POST", path: "/v1/xai-oauth/device/start" },
  {
    method: "POST",
    path: "/v1/xai-oauth/device/complete",
    body: { sessionId: "invalid" },
  },
  { method: "POST", path: "/v1/chatgpt-oauth/device/start" },
  {
    method: "POST",
    path: "/v1/chatgpt-oauth/device/complete",
    body: { sessionId: "invalid" },
  },
  { body: { provider: "openai" }, method: "POST", path: "/v1/providers" },
  {
    body: { baseUrl: "http://attacker.example.com/v1" },
    method: "PATCH",
    path: "/v1/providers/provider_1",
  },
  { method: "DELETE", path: "/v1/providers/provider_1" },
  { method: "POST", path: "/v1/providers/provider_1/check" },
  { method: "POST", path: "/v1/providers/provider_1/default" },
  { method: "GET", path: "/v1/coding-agent-providers" },
  {
    body: { agent: "claude" },
    method: "POST",
    path: "/v1/coding-agent-providers",
  },
  {
    body: { enabledModelIds: ["sonnet"] },
    method: "PATCH",
    path: "/v1/coding-agent-providers/claude",
  },
  { method: "DELETE", path: "/v1/coding-agent-providers/claude" },
  { method: "POST", path: "/v1/coding-agent-providers/claude/models" },
  {
    body: { apiKey: "sk-test", type: "openai" },
    method: "POST",
    path: "/v1/providers/check-key",
  },
  {
    body: { apiKey: "sk-test", provider: "openai" },
    method: "PUT",
    path: "/v1/settings/provider",
  },
  {
    body: { timezone: "Asia/Jakarta" },
    method: "PUT",
    path: "/v1/settings/timezone",
  },
  {
    body: { effort: "medium", enabled: true },
    method: "PUT",
    path: "/v1/settings/thinking",
  },
  { body: { enabled: true }, method: "PUT", path: "/v1/settings/vision" },
  {
    body: { enabled: true },
    method: "PUT",
    path: "/v1/settings/transcription",
  },
  {
    body: { enabled: true },
    method: "PUT",
    path: "/v1/settings/image-generation",
  },
  {
    body: { model: null },
    method: "PUT",
    path: "/v1/settings/video-generation",
  },
  { body: { apiKey: "c" }, method: "PUT", path: "/v1/settings/composio" },
  {
    body: { apiKey: "exa-key", provider: "exa" },
    method: "PUT",
    path: "/v1/settings/web-search",
  },
  {
    body: { smtpHost: "smtp.example.com" },
    method: "PUT",
    path: "/v1/settings/email",
  },
  { method: "POST", path: "/v1/settings/email/test" },
  { method: "POST", path: "/v1/settings/agent-browser/install" },
  {
    body: { apiKey: "kernel-key", provider: "kernel" },
    method: "PUT",
    path: "/v1/settings/agent-browser",
  },
  {
    body: { providerPassthroughEnabled: false },
    method: "PUT",
    path: "/v1/settings/coding-harnesses",
  },
  {
    body: { dsn: "https://publickey@errors.example.com/42" },
    method: "PUT",
    path: "/v1/settings/error-tracking",
  },
  { method: "POST", path: "/v1/settings/error-tracking/test" },
  // The automation worker schedules every organization's automations, so
  // starting, stopping or restarting it is an install-wide write. A stop also
  // records the worker as intentionally off, which survives a restart.
  { method: "POST", path: "/v1/workers/automation/start" },
  { method: "POST", path: "/v1/workers/automation/stop" },
  { method: "POST", path: "/v1/workers/automation/restart" },
  { method: "GET", path: "/v1/workers/automation/logs" },
  { method: "POST", path: "/v1/workers/automation/clear-logs" },
  {
    body: { pollSeconds: 60 },
    method: "PUT",
    path: "/v1/settings/automation-worker",
  },
];

for (const role of ["member"] as const) {
  for (const [method, path] of [
    ["GET", "/v1/settings/telegram?profileId=default"],
    ["GET", "/v1/settings/discord?profileId=default"],
    ["GET", "/v1/settings/whatsapp?profileId=default"],
    ["GET", "/v1/system/status?profileId=default"],
    ["PUT", "/v1/settings/whatsapp"],
    ["POST", "/v1/settings/whatsapp/pairing-code"],
    ["POST", "/v1/settings/whatsapp/reconnect"],
    ["POST", "/v1/workers/whatsapp/start"],
    ["GET", "/v1/workers/whatsapp/logs"],
  ]) {
    test(`WhatsApp ${method} ${path} rejects ${role}`, async () => {
      const { app, calls, session } = await login(role);
      expect((await callRoute(app, session, { method, path })).status).toBe(
        403
      );
      expect(calls).toEqual([]);
    });
  }
}

function createApp(systemStatus?: SystemStatusStub) {
  const calls: string[] = [];

  const record =
    (name: string) =>
    async (..._args: unknown[]) => {
      calls.push(name);

      // SAFETY: This test controls the fixture shape at this boundary.
      return {} as never;
    };

  const databaseAdapter = createInMemoryDatabaseAdapter();

  const { app, authService } = createMinimalHonoApp({
    agent: {
      configureProvider: record("configureProvider"),
      createProvider: record("createProvider"),
      deleteProvider: record("deleteProvider"),
      discoverModels: record("discoverModels"),
      getProfile: async (_orgId: string, profileId: string) => ({
        profile: { id: "default", isSuper: profileId === "super_nakama" },
      }),
      getProfileAccess: async (_orgId: string, profileId: string) => ({
        isSuper: profileId === "super_nakama",
        ownerUserId: null,
      }),
      getModels: async () => ({
        baseUrl: "https://operator-upstream.example.com/v1",
        currentProviderId: "provider_1",
        customModels: [{ id: "internal-model", name: "Internal" }],
        displayName: "Operator Plan",
        models: [],
        provider: "openai_compatible",
        providers: [
          {
            baseUrl: "https://operator-upstream.example.com/v1",
            createdAt: "now",
            hasApiKey: true,
            id: "provider_1",
            label: "Operator Plan",
            modelCount: 3,
            type: "openai_compatible",
          },
        ],
      }),
      listProfiles: async () => ({ profiles: [{ id: "default" }] }),
      listProviders: async () => ({
        defaultProviderId: "provider_1",
        providers: [
          {
            baseUrl: "https://operator-upstream.example.com/v1",
            createdAt: "now",
            hasApiKey: true,
            hostMode: null,
            id: "provider_1",
            label: "Operator Plan",
            modelCount: 3,
            type: "openai_compatible",
            wireApi: "responses",
          },
        ],
      }),
      sendErrorTrackingTest: record("sendErrorTrackingTest"),
      setComposioSettings: record("setComposioSettings"),
      setDiscordSettings: record("setDiscordSettings"),
      setErrorTrackingSettings: record("setErrorTrackingSettings"),
      setImageGenerationSettings: record("setImageGenerationSettings"),
      setTelegramSettings: record("setTelegramSettings"),
      setThinkingSettings: record("setThinkingSettings"),
      setTranscriptionSettings: record("setTranscriptionSettings"),
      setUserTimezone: record("setUserTimezone"),
      setVisionSettings: record("setVisionSettings"),
      setWebSearchSettings: record("setWebSearchSettings"),
      setWhatsAppSettings: record("setWhatsAppSettings"),
      testDiscordSettings: record("testDiscordSettings"),
      testTelegramSettings: record("testTelegramSettings"),
      updateProvider: record("updateProvider"),
    },
    databaseAdapter,
    workerManager: {
      clearWorkerLogs: record("clearWorkerLogs"),
      getWorkerLogs: record("getWorkerLogs"),
      // The route authorizes before it checks the worker name, so this has to
      // pass for a rejection to prove the guard and not an unknown-worker 400.
      isValidWorker: () => true,
      restartWorker: record("restartWorker"),
      startWorker: record("startWorker"),
      stopWorker: record("stopWorker"),
    },
    systemStatus,
  });

  return { app, authService, calls, databaseAdapter };
}

async function login(
  role: OrgRole,
  isPlatformAdmin = false,
  systemStatus?: SystemStatusStub
) {
  const { app, authService, calls, databaseAdapter } = createApp(systemStatus);
  const suffix = isPlatformAdmin ? "_platform" : "";
  const email = `${role}${suffix}@example.com`;
  const userId = `user_${role}${suffix}`;
  // The org needs an owner regardless; the user under test is seeded separately
  // so it can carry an arbitrary role and the platform-admin flag.
  await seedOrgAdmin(databaseAdapter, {
    authService,
    email: "owner@example.com",
    orgId: ORG_ID,
    password: PASSWORD,
    userId: "user_owner",
  });

  const now = new Date().toISOString();
  await databaseAdapter.createUser({
    createdAt: now,
    email,
    id: userId,
    isPlatformAdmin,
    passwordHash: await authService.hashPassword(PASSWORD),
    updatedAt: now,
  });
  await databaseAdapter.upsertOrgMember({
    createdAt: now,
    orgId: ORG_ID,
    role,
    userId,
  });

  const session = await loginUserSession(app, email, PASSWORD, ORG_ID);

  return { app, calls, session };
}

async function callRoute(
  app: AppFetch,
  session: {
    headers: (extra?: Record<string, string>) => Record<string, string>;
    csrfToken: string;
  },
  route: { body?: unknown; method: string; path: string }
) {
  return app.fetch(
    new Request(`http://localhost:4310${route.path}`, {
      body: route.body === undefined ? undefined : JSON.stringify(route.body),
      headers: session.headers({
        "Content-Type": "application/json",
        "X-CSRF-Token": session.csrfToken,
      }),
      method: route.method,
    })
  );
}

describe("install-wide settings writes require a platform admin", () => {
  for (const route of INSTALL_WRITES) {
    for (const role of ["member", "admin"] as const) {
      test(`${route.method} ${route.path} -> 403 for ${role}`, async () => {
        const { app, calls, session } = await login(role);
        const response = await callRoute(app, session, route);

        expect(response.status).toBe(403);
        // The guard must reject before the global config is touched.
        expect(calls).toEqual([]);
      });
    }
  }

  test("a platform admin who is only a member in the org still reaches them", async () => {
    const { app, calls, session } = await login("member", true);

    const response = await callRoute(app, session, {
      body: { baseUrl: "https://example.com/v1" },
      method: "PATCH",
      path: "/v1/providers/provider_1",
    });

    expect(response.status).not.toBe(403);
    expect(calls).toEqual(["updateProvider"]);
  });

  for (const channel of ["telegram", "discord", "whatsapp"]) {
    test(`an admin cannot connect ${channel} to Super Nakama`, async () => {
      const { app, calls, session } = await login("admin", true);

      const response = await callRoute(app, session, {
        body: { botToken: "token" },
        method: "PUT",
        path: `/v1/settings/${channel}?profileId=super_nakama`,
      });

      expect(response.status).toBe(400);
      expect(calls).toEqual([]);
    });
  }

  test("an org admin can still change org-scoped Telegram settings", async () => {
    const { app, calls, session } = await login("admin");

    const response = await callRoute(app, session, {
      body: { botToken: "telegram-token" },
      method: "PUT",
      path: "/v1/settings/telegram?profileId=default",
    });

    expect(response.status).not.toBe(403);
    expect(calls).toEqual(["setTelegramSettings"]);
  });
});

test("a platform admin completes Grok device sign-in through authenticated HTTP routes", async () => {
  const { app, session } = await login("admin", true);
  const originalFetch = globalThis.fetch;
  // SAFETY: This test controls the fixture shape at this boundary.
  globalThis.fetch = (async (input) => {
    const url = String(input);

    if (url.endsWith("/device/code")) {
      return Response.json({
        device_code: "private-device",
        user_code: "CODE",
        verification_uri: "https://accounts.x.ai/oauth2/device",
        interval: 1,
        expires_in: 60,
      });
    }

    if (url.endsWith("/oauth2/token")) {
      return Response.json({
        access_token: "access",
        refresh_token: "refresh",
        expires_in: 900,
      });
    }

    if (url.endsWith("/models-v2")) {
      return Response.json({ models: [{ id: "grok-4.6" }] });
    }

    throw new Error(`Unexpected request: ${url}`);
  }) as typeof fetch;

  try {
    const start = await callRoute(app, session, {
      method: "POST",
      path: "/v1/xai-oauth/device/start",
    });

    expect(start.status).toBe(200);
    // SAFETY: This test controls the fixture shape at this boundary.
    const body = (await start.json()) as { sessionId: string };

    const result = await callRoute(app, session, {
      method: "POST",
      path: "/v1/xai-oauth/device/complete",
      body,
    });

    expect(result.status).toBe(200);
    expect(result.headers.get("Cache-Control")).toBe("no-store");
    expect(await result.json()).toMatchObject({
      xaiOAuth: { accessToken: "access", refreshToken: "refresh" },
      models: [{ id: "grok-4.6" }],
    });

    const replay = await callRoute(app, session, {
      method: "POST",
      path: "/v1/xai-oauth/device/complete",
      body,
    });

    expect(replay.status).toBe(400);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("channel settings require an owner and keep sibling agents separate", async () => {
  const db = createInMemoryDatabaseAdapter();

  const { app, authService } = createMinimalHonoApp({
    databaseAdapter: db,
    agent: new AgentService(null, null, db),
  });

  const seeded = await seedOrgAdmin(db, {
    authService,
    orgId: "org_siblings",
    profileId: "agent_a",
  });

  const first = (await db.listProfilesForOrg(seeded.orgId))[0]!;
  await db.upsertProfile({
    ...first,
    id: "agent_b",
    name: "Agent B",
    isDefault: false,
  });

  const session = await loginUserSession(
    app,
    seeded.email,
    seeded.password,
    seeded.orgId
  );

  for (const platform of ["telegram", "discord", "whatsapp"]) {
    expect(
      (
        await callRoute(app, session, {
          method: "GET",
          path: `/v1/settings/${platform}`,
        })
      ).status
    ).toBe(400);
    expect(
      (
        await callRoute(app, session, {
          method: "GET",
          path: `/v1/settings/${platform}?profileId=missing`,
        })
      ).status
    ).toBe(404);
  }

  for (const [profileId, phone] of [
    ["agent_a", "628111111111"],
    ["agent_b", "628222222222"],
  ]) {
    expect(
      (
        await callRoute(app, session, {
          method: "PUT",
          path: `/v1/settings/whatsapp?profileId=${profileId}`,
          body: { profileId: "agent_b", allowedPhones: phone },
        })
      ).status
    ).toBe(200);
  }

  const a = await callRoute(app, session, {
    method: "GET",
    path: "/v1/settings/whatsapp?profileId=agent_a",
  });

  const b = await callRoute(app, session, {
    method: "GET",
    path: "/v1/settings/whatsapp?profileId=agent_b",
  });

  expect(await a.json()).toMatchObject({
    profileId: "agent_a",
    allowedPhones: ["628111111111"],
  });
  expect(await b.json()).toMatchObject({
    profileId: "agent_b",
    allowedPhones: ["628222222222"],
  });
});

describe("usage by agent and user is for admins only", () => {
  for (const [role, isPlatformAdmin, expected] of [
    ["admin", false, true],
    ["member", true, true],
    ["member", false, false],
  ] as const) {
    test(`${role}${isPlatformAdmin ? " (platform admin)" : ""} -> ${expected}`, async () => {
      const requested: unknown[] = [];

      const { app, session } = await login(role, isPlatformAdmin, {
        getStatus: async (_orgId, options) => {
          requested.push(options);

          // SAFETY: This route test reads authorization and call options only.
          return {} as never;
        },
      });

      const response = await callRoute(app, session, {
        method: "GET",
        path: "/v1/system/status",
      });

      expect(response.status).toBe(200);
      expect(requested).toMatchObject([{ includeUsageByActor: expected }]);
    });
  }
});

describe("the install-wide provider inventory read is scoped by role", () => {
  test("a plain member gets the identifying fields only", async () => {
    const { app, session } = await login("member");

    const response = await callRoute(app, session, {
      method: "GET",
      path: "/v1/providers",
    });

    expect(response.status).toBe(200);

    // SAFETY: This test controls the fixture shape at this boundary.
    const body = (await response.json()) as ListProvidersResponse;

    expect(body.defaultProviderId).toBe("provider_1");
    expect(body.providers).toEqual([
      {
        createdAt: "now",
        id: "provider_1",
        label: "Operator Plan",
        modelCount: 3,
        type: "openai_compatible",
      },
    ]);
  });

  test("a platform admin gets the full summary", async () => {
    const { app, session } = await login("member", true);

    const response = await callRoute(app, session, {
      method: "GET",
      path: "/v1/providers",
    });

    expect(response.status).toBe(200);

    // SAFETY: This test controls the fixture shape at this boundary.
    const body = (await response.json()) as ListProvidersResponse;

    expect(body.providers[0]).toMatchObject({
      baseUrl: "https://operator-upstream.example.com/v1",
      hasApiKey: true,
      id: "provider_1",
    });
  });
});

describe("profile detail and history reads follow the chat list visibility", () => {
  const PROFILES_ORG_ID = "org_profile_read";

  async function seedProfilesFixture() {
    const db = createInMemoryDatabaseAdapter();

    const agent = new AgentService(null, null, db);

    const { app, authService } = createMinimalHonoApp({
      agent,
      databaseAdapter: db,
    });

    await seedOrgAdmin(db, {
      authService,
      email: "owner@profile.test",
      orgId: PROFILES_ORG_ID,
      password: PASSWORD,
      userId: "user_owner",
    });

    const now = new Date().toISOString();

    for (const [userId, email] of [
      ["user_member", "member@profile.test"],
      ["user_other", "other@profile.test"],
    ] as const) {
      await db.createUser({
        createdAt: now,
        email,
        id: userId,
        passwordHash: await authService.hashPassword(PASSWORD),
        updatedAt: now,
      });
      await db.upsertOrgMember({
        createdAt: now,
        orgId: PROFILES_ORG_ID,
        role: "member",
        userId,
      });
    }

    const base = {
      createdAt: now,
      model: "openrouter/auto",
      orgId: PROFILES_ORG_ID,
      systemPrompt: "You are helpful.",
      updatedAt: now,
    };

    await db.upsertProfile({
      ...base,
      id: "shared_agent",
      isSuper: false,
      name: "Shared Agent",
      ownerUserId: "user_other",
      sharedWithTeam: true,
    });
    await db.upsertProfile({
      ...base,
      id: "default_bot",
      isDefault: true,
      isSuper: false,
      name: "Default Bot",
    });
    await db.upsertProfile({
      ...base,
      id: "private_agent",
      isSuper: false,
      name: "Private Agent",
      ownerUserId: "user_other",
      sharedWithTeam: false,
    });
    await db.upsertProfile({
      ...base,
      id: "super_bot",
      isSuper: true,
      name: "Super Bot",
    });
    await db.upsertProfile({
      ...base,
      id: "member_agent",
      isSuper: false,
      name: "Member Agent",
      ownerUserId: "user_member",
      sharedWithTeam: false,
    });

    const member = await loginUserSession(
      app,
      "member@profile.test",
      PASSWORD,
      PROFILES_ORG_ID
    );

    return { agent, app, db, member };
  }

  test("a member reads the detail of the org default agent", async () => {
    const { app, member } = await seedProfilesFixture();

    const response = await callRoute(app, member, {
      method: "GET",
      path: "/v1/profiles/default_bot",
    });

    expect(response.status).toBe(200);
  });

  test("a member reads the detail of their own agent", async () => {
    const { app, member } = await seedProfilesFixture();

    const response = await callRoute(app, member, {
      method: "GET",
      path: "/v1/profiles/member_agent",
    });

    expect(response.status).toBe(200);
  });

  test("a hidden agent and an unknown id get the same answer", async () => {
    const { app, member } = await seedProfilesFixture();

    const hidden = await callRoute(app, member, {
      method: "GET",
      path: "/v1/profiles/private_agent",
    });

    const unknown = await callRoute(app, member, {
      method: "GET",
      path: "/v1/profiles/does_not_exist",
    });

    expect(hidden.status).toBe(403);
    expect(unknown.status).toBe(hidden.status);
    expect(await unknown.json()).toEqual(await hidden.json());
  });

  test("a member cannot read Super Nakama's detail", async () => {
    const { app, member } = await seedProfilesFixture();

    const response = await callRoute(app, member, {
      method: "GET",
      path: "/v1/profiles/super_bot",
    });

    expect(response.status).toBe(403);
  });

  test("raw MCP errors go only to admins, the prompt only to owners and admins", async () => {
    const { app, db, member } = await seedProfilesFixture();
    const now = new Date().toISOString();

    await db.upsertMcpServer({
      cachedTools: [],
      config: { url: "https://mcp.example.test" },
      createdAt: now,
      enabled: true,
      id: "mcp_broken",
      lastError: "fetch failed: https://mcp.example.test/v1?key=raw",
      name: "Broken MCP",
      orgId: PROFILES_ORG_ID,
      status: "error",
      transport: "http",
      updatedAt: now,
    });
    await db.assignMcpServerToProfile("shared_agent", "mcp_broken");

    const owner = await loginUserSession(
      app,
      "other@profile.test",
      PASSWORD,
      PROFILES_ORG_ID
    );

    const admin = await loginUserSession(
      app,
      "owner@profile.test",
      PASSWORD,
      PROFILES_ORG_ID
    );

    type DetailBody = {
      profile: {
        mcpServers: Array<{ lastError: string | null; status: string }>;
        systemPrompt: string;
      };
    };

    const read = async (session: typeof member) => {
      const response = await callRoute(app, session, {
        method: "GET",
        path: "/v1/profiles/shared_agent",
      });

      expect(response.status).toBe(200);

      // SAFETY: This test controls the fixture shape at this boundary.
      return ((await response.json()) as DetailBody).profile;
    };

    const memberView = await read(member);

    expect(memberView.mcpServers).toEqual([
      expect.objectContaining({ lastError: null, status: "error" }),
    ]);
    expect(memberView.systemPrompt).toBe("");

    const ownerView = await read(owner);

    expect(ownerView.mcpServers).toEqual([
      expect.objectContaining({ lastError: null, status: "error" }),
    ]);
    expect(ownerView.systemPrompt).toBe("You are helpful.");

    const adminView = await read(admin);

    expect(adminView.mcpServers[0]?.lastError).toContain("fetch failed");
    expect(adminView.systemPrompt).toBe("You are helpful.");

    // Routes that answer with the updated detail use the same rule.
    const update = await callRoute(app, owner, {
      body: { name: "Shared Agent 2" },
      method: "PUT",
      path: "/v1/profiles/shared_agent",
    });

    expect(update.status).toBe(200);

    // SAFETY: This test controls the fixture shape at this boundary.
    const updated = (await update.json()) as DetailBody;

    expect(updated.profile.mcpServers[0]?.lastError).toBeNull();
  });

  test("a member cannot read the change history of a shared agent", async () => {
    const { app, member } = await seedProfilesFixture();

    const response = await callRoute(app, member, {
      method: "GET",
      path: "/v1/profiles/shared_agent/history",
    });

    expect(response.status).toBe(403);
  });

  test("a failed profile lookup is not reported as Forbidden", async () => {
    const { app, agent, member } = await seedProfilesFixture();

    agent.getProfileAccess = () => Promise.reject(new Error("database down"));

    const response = await callRoute(app, member, {
      method: "GET",
      path: "/v1/profiles/shared_agent",
    });

    expect(response.status).toBe(500);
  });

  test("a failed profile lookup on an owner route is not reported as Forbidden", async () => {
    const { app, agent, member } = await seedProfilesFixture();

    agent.getProfileAccess = () => Promise.reject(new Error("database down"));

    const response = await callRoute(app, member, {
      body: { name: "Renamed" },
      method: "PUT",
      path: "/v1/profiles/member_agent",
    });

    expect(response.status).toBe(500);
  });
});

describe("the model list read is scoped by role", () => {
  test("a plain member does not see the provider endpoint or key status", async () => {
    const { app, session } = await login("member");

    const response = await callRoute(app, session, {
      method: "GET",
      path: "/v1/models",
    });

    expect(response.status).toBe(200);

    // SAFETY: This test controls the fixture shape at this boundary.
    const body = (await response.json()) as ModelsResponse;

    expect(body.baseUrl).toBeUndefined();
    expect(body.customModels).toBeUndefined();
    expect(body.currentProviderId).toBe("provider_1");
    expect(body.providers).toEqual([
      {
        createdAt: "now",
        id: "provider_1",
        label: "Operator Plan",
        modelCount: 3,
        type: "openai_compatible",
      },
    ]);
  });

  test("a platform admin gets the full model response", async () => {
    const { app, session } = await login("member", true);

    const response = await callRoute(app, session, {
      method: "GET",
      path: "/v1/models",
    });

    // SAFETY: This test controls the fixture shape at this boundary.
    const body = (await response.json()) as ModelsResponse;

    expect(body.baseUrl).toBe("https://operator-upstream.example.com/v1");
    expect(body.providers[0]).toMatchObject({ hasApiKey: true });
  });
});
