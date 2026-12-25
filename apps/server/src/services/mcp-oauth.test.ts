import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { createInMemoryDatabaseAdapter } from "@nakama/db";
import { z } from "zod";
import { createMinimalHonoApp } from "../http/test-app-helpers";
import { asTestFetch } from "../providers/test-helpers";
import { setupTestConfigDir } from "../test-config-dir";
import { McpClientManager } from "./mcp-client-manager";
import { readMcpOAuthGrant } from "./mcp-oauth";
import { startOAuthProtectedMcpServer } from "./mcp-oauth-test-fixture";
import { McpService } from "./mcp-service";

const ACCESS_TOKEN = "fake-access-token";

const CALLBACK_BASE_URL = "http://127.0.0.1:4310";

test("stored OAuth grants reject malformed values and preserve valid tokens", () => {
  for (const config of [
    [],
    { oauth: "invalid" },
    { oauth: { state: 7 } },
    { oauth: { tokens: { access_token: 7 } } },
  ]) {
    expect(readMcpOAuthGrant(config)).toBeUndefined();
  }

  const grant = {
    callbackBaseUrl: CALLBACK_BASE_URL,
    codeVerifier: "verifier",
    state: "pending",
    tokens: { access_token: "token", token_type: "Bearer" },
  };

  expect(
    readMcpOAuthGrant({ oauth: grant, url: "https://mcp.example.com" })
  ).toEqual(grant);
});

const remote = startOAuthProtectedMcpServer();

afterAll(async () => {
  await remote.stop();
});

describe("MCP browser authorization", () => {
  setupTestConfigDir("nakama-mcp-oauth-");
  test("never requests an authorization server on the metadata address", async () => {
    const serverUrl = "http://127.0.0.1:9/mcp";
    const seen: URL[] = [];

    using _fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      asTestFetch(async (input) => {
        const url = new URL(input instanceof Request ? input.url : input);
        seen.push(url);

        return url.pathname.startsWith("/.well-known/oauth-protected-resource")
          ? Response.json({
              authorization_servers: ["http://[::ffff:169.254.169.254]"],
              resource: serverUrl,
            })
          : new Response(null, { status: 401 });
      })
    );

    const service = new McpService(
      createInMemoryDatabaseAdapter(),
      new McpClientManager()
    );

    await expect(
      service.createServer(
        {
          config: { url: serverUrl },
          connect: true,
          name: "hostile-remote",
          transport: "http",
        },
        { callbackBaseUrl: CALLBACK_BASE_URL }
      )
    ).rejects.toMatchObject({ status: 422 });
    expect(new Set(seen.map((url) => url.hostname))).toEqual(
      new Set(["127.0.0.1"])
    );
  });

  test("hands back an authorization URL, then connects from the callback", async () => {
    const db = createInMemoryDatabaseAdapter();
    const manager = new McpClientManager();
    const service = new McpService(db, manager);

    const created = await service.createServer(
      {
        config: { url: remote.url },
        connect: true,
        name: "fake-remote",
        transport: "http",
      },
      { callbackBaseUrl: CALLBACK_BASE_URL }
    );

    const authorizationUrl = created.authorizationUrl;

    if (!authorizationUrl) {
      throw new Error("expected an authorization URL");
    }

    const redirectUri = `${CALLBACK_BASE_URL}/v1/mcp/oauth/callback/${created.server.id}`;
    const authorizeParams = new URL(authorizationUrl).searchParams;
    const state = authorizeParams.get("state");

    expect(created.server.status).toBe("needs_auth");
    expect(created.server.lastError).toBeNull();
    expect(created.server.toolCount).toBe(0);
    expect(authorizeParams.get("redirect_uri")).toBe(redirectUri);
    expect(authorizeParams.get("code_challenge")).toBeTruthy();
    expect(state).toBeTruthy();

    // The fake server is shared, and other tests may run first.
    const tokenRequestsBefore = remote.tokenRequests.length;

    await expect(
      service.completeOAuth(created.server.id, {
        callbackBaseUrl: CALLBACK_BASE_URL,
        code: "fake-auth-code",
        state: "not-the-state",
      })
    ).rejects.toThrow();
    // A refused state exchanges nothing.
    expect(remote.tokenRequests).toHaveLength(tokenRequestsBefore);

    const completed = await service.completeOAuth(created.server.id, {
      callbackBaseUrl: CALLBACK_BASE_URL,
      code: "fake-auth-code",
      state: z.string().parse(state),
    });

    expect(completed.server.status).toBe("connected");
    expect(completed.server.lastError).toBeNull();
    expect(completed.server.cachedTools.map((tool) => tool.name)).toContain(
      "echo"
    );
    // The grant is a secret: the API response only carries url and headers.
    expect(JSON.stringify(completed.server.config)).not.toContain(ACCESS_TOKEN);

    const exchange = remote.tokenRequests.at(-1);
    expect(exchange?.get("code")).toBe("fake-auth-code");
    expect(exchange?.get("redirect_uri")).toBe(redirectUri);
    expect(exchange?.get("code_verifier")).toBeTruthy();

    const stored = await db.getMcpServer(created.server.id);
    const grant = readMcpOAuthGrant(stored?.config);
    expect(grant?.tokens?.access_token).toBe(ACCESS_TOKEN);
    expect(remote.clients.has(grant?.clientInformation?.client_id ?? "")).toBe(
      true
    );
    // Single use: the callback spent the state and the verifier.
    expect(grant?.state).toBeUndefined();
    expect(grant?.codeVerifier).toBeUndefined();

    await manager.disconnectAll();
  });

  test("two callbacks with one state exchange the code once", async () => {
    const db = createInMemoryDatabaseAdapter();
    const manager = new McpClientManager();
    const service = new McpService(db, manager);

    const created = await service.createServer(
      {
        config: { url: remote.url },
        connect: true,
        name: "fake-remote-race",
        transport: "http",
      },
      { callbackBaseUrl: CALLBACK_BASE_URL }
    );

    const state = z
      .string()
      .parse(
        new URL(z.string().parse(created.authorizationUrl)).searchParams.get(
          "state"
        )
      );

    const before = remote.tokenRequests.length;

    const callback = () =>
      service.completeOAuth(created.server.id, {
        callbackBaseUrl: CALLBACK_BASE_URL,
        code: "fake-auth-code",
        state,
      });

    const results = await Promise.allSettled([callback(), callback()]);

    expect(results.map((result) => result.status).toSorted()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(remote.tokenRequests.length - before).toBe(1);

    await manager.disconnectAll();
  });

  test("starts the requested sign-in on a server that lists tools anonymously", async () => {
    const db = createInMemoryDatabaseAdapter();
    const manager = new McpClientManager();
    const service = new McpService(db, manager);

    // Without the request the anonymous connection still stands.
    const anonymous = await service.createServer(
      {
        config: { url: remote.openUrl },
        connect: true,
        name: "open-anonymous",
        transport: "http",
      },
      { callbackBaseUrl: CALLBACK_BASE_URL }
    );

    expect(anonymous.authorizationUrl).toBeUndefined();
    expect(anonymous.server.status).toBe("connected");

    const created = await service.createServer(
      {
        config: { url: remote.openUrl },
        connect: true,
        name: "open-sign-in",
        signIn: true,
        transport: "http",
      },
      { callbackBaseUrl: CALLBACK_BASE_URL }
    );

    expect(created.server.status).toBe("needs_auth");
    expect(created.authorizationUrl).toBeTruthy();

    await manager.disconnectAll();
  });

  test("resumes an unfinished sign-in instead of connecting anonymously", async () => {
    const db = createInMemoryDatabaseAdapter();
    const manager = new McpClientManager();
    const service = new McpService(db, manager);

    const created = await service.createServer(
      {
        config: { url: remote.openUrl },
        connect: true,
        name: "open-unfinished",
        signIn: true,
        transport: "http",
      },
      { callbackBaseUrl: CALLBACK_BASE_URL }
    );

    // An unattended reconnect must not cover the unfinished sign-in with an
    // anonymous connection.
    const unattended = await service.connectServer(created.server.id, {
      reauthorize: false,
    });

    expect(unattended.authorizationUrl).toBeUndefined();
    expect(unattended.server.status).toBe("needs_auth");

    // Sign in from the list again: still a sign-in, not an anonymous connect.
    const retried = await service.connectServer(created.server.id, {
      callbackBaseUrl: CALLBACK_BASE_URL,
    });

    expect(retried.server.status).toBe("needs_auth");

    const firstUrl = z.string().parse(created.authorizationUrl);
    const state = z.string().parse(new URL(firstUrl).searchParams.get("state"));
    const code = remote.issueCode(firstUrl);

    const { app } = createMinimalHonoApp({
      databaseAdapter: db,
      mcpService: service,
    });

    const callback = () =>
      app.fetch(
        new Request(
          `${CALLBACK_BASE_URL}/v1/mcp/oauth/callback/${created.server.id}?${new URLSearchParams({ code, state })}`
        )
      );

    const before = remote.tokenRequests.length;
    expect((await callback()).status).toBe(200);
    expect(retried.authorizationUrl).toBe(firstUrl);
    expect((await service.getServer(created.server.id)).server.status).toBe(
      "connected"
    );

    const grant = readMcpOAuthGrant(
      (await db.getMcpServer(created.server.id))?.config
    );

    expect(grant?.tokens?.access_token).toBe(ACCESS_TOKEN);
    expect(grant?.state).toBeUndefined();
    expect(grant?.codeVerifier).toBeUndefined();
    expect(grant?.authorizationUrl).toBeUndefined();
    expect(grant?.authorizationStartedAt).toBeUndefined();
    expect((await callback()).status).toBe(400);
    expect(remote.tokenRequests.length - before).toBe(1);

    await manager.disconnectAll();
  });

  test("registers a new client when sign-in starts from another origin", async () => {
    const db = createInMemoryDatabaseAdapter();
    const manager = new McpClientManager();
    const service = new McpService(db, manager);
    const otherBaseUrl = "https://nakama.example.com";

    const created = await service.createServer(
      {
        config: { url: remote.url },
        connect: true,
        name: "moved-origin",
        transport: "http",
      },
      { callbackBaseUrl: CALLBACK_BASE_URL }
    );

    const firstClientId = new URL(
      z.string().parse(created.authorizationUrl)
    ).searchParams.get("client_id");

    const restarted = await service.connectServer(created.server.id, {
      callbackBaseUrl: otherBaseUrl,
    });

    const authorizationUrl = z.string().parse(restarted.authorizationUrl);
    const authorizeParams = new URL(authorizationUrl).searchParams;
    const clientId = z.string().parse(authorizeParams.get("client_id"));
    const redirectUri = `${otherBaseUrl}/v1/mcp/oauth/callback/${created.server.id}`;

    expect(clientId).not.toBe(firstClientId);
    expect(remote.clients.get(clientId)).toEqual([redirectUri]);
    expect(authorizeParams.get("redirect_uri")).toBe(redirectUri);

    const completed = await service.completeOAuth(created.server.id, {
      callbackBaseUrl: otherBaseUrl,
      code: remote.issueCode(authorizationUrl),
      state: z.string().parse(authorizeParams.get("state")),
    });

    expect(completed.server.status).toBe("connected");
    expect(remote.tokenRequests.at(-1)?.get("client_id")).toBe(clientId);

    await manager.disconnectAll();
  });

  test("reports a sign-in requirement from a test instead of a failure", async () => {
    const service = new McpService(
      createInMemoryDatabaseAdapter(),
      new McpClientManager()
    );

    const needsSignIn = await service.testServer("http", { url: remote.url });
    expect(needsSignIn.ok).toBe(false);
    expect(needsSignIn.requiresAuthorization).toBe(true);

    // A server that is simply unreachable must not be dressed up as a sign-in.
    const broken = await service.testServer("http", {
      url: "http://127.0.0.1:1/mcp",
    });

    expect(broken.ok).toBe(false);
    expect(broken.requiresAuthorization).toBeUndefined();
  });

  test("keeps the grant while the endpoint is unchanged and drops it when it moves", async () => {
    const db = createInMemoryDatabaseAdapter();
    const service = new McpService(db, new McpClientManager());

    const created = await service.createServer({
      config: { url: "https://mcp.example.com/mcp" },
      connect: false,
      name: "stored-grant",
      transport: "http",
    });

    const stored = await db.getMcpServer(created.server.id);

    if (!stored) {
      throw new Error("expected a stored server");
    }

    const storedConfig = z.record(z.string(), z.json()).parse(stored.config);

    await db.upsertMcpServer({
      ...stored,
      config: {
        ...storedConfig,
        oauth: { tokens: { access_token: ACCESS_TOKEN, token_type: "Bearer" } },
      },
    });

    await service.updateServer(created.server.id, {
      config: {
        headers: { "X-Extra": "value" },
        url: "https://mcp.example.com/mcp",
      },
    });
    expect(
      readMcpOAuthGrant((await db.getMcpServer(created.server.id))?.config)
        ?.tokens?.access_token
    ).toBe(ACCESS_TOKEN);

    await service.updateServer(created.server.id, {
      config: { url: "https://other.example.com/mcp" },
    });
    expect(
      readMcpOAuthGrant((await db.getMcpServer(created.server.id))?.config)
    ).toBeUndefined();
  });

  test("slow consent still completes, a callback after thirty minutes does not", async () => {
    const now = Date.now();
    using clock = spyOn(Date, "now").mockReturnValue(now);
    const db = createInMemoryDatabaseAdapter();
    const manager = new McpClientManager();
    const service = new McpService(db, manager);

    const created = await service.createServer(
      { config: { url: remote.url }, name: "slow-consent", transport: "http" },
      { callbackBaseUrl: CALLBACK_BASE_URL }
    );

    const url = z.string().parse(created.authorizationUrl);

    const complete = () =>
      service.completeOAuth(created.server.id, {
        callbackBaseUrl: CALLBACK_BASE_URL,
        code: remote.issueCode(url),
        state: z.string().parse(new URL(url).searchParams.get("state")),
      });

    clock.mockReturnValue(now + 30 * 60_000);
    await expect(complete()).rejects.toMatchObject({ status: 400 });
    clock.mockReturnValue(now + 11 * 60_000);
    expect((await complete()).server.status).toBe("connected");
    await manager.disconnectAll();
  });

  test("a provider error or a refused code ends the flow, so the next sign-in is new", async () => {
    const db = createInMemoryDatabaseAdapter();
    const manager = new McpClientManager();
    const service = new McpService(db, manager);

    const { app } = createMinimalHonoApp({
      databaseAdapter: db,
      mcpService: service,
    });

    const created = await service.createServer(
      { config: { url: remote.url }, name: "denied", transport: "http" },
      { callbackBaseUrl: CALLBACK_BASE_URL }
    );

    const stateOf = (url: string | undefined) =>
      z
        .string()
        .parse(new URL(z.string().parse(url)).searchParams.get("state"));

    const reconnect = () =>
      service.connectServer(created.server.id, {
        callbackBaseUrl: CALLBACK_BASE_URL,
      });

    const denied = await app.fetch(
      new Request(
        `${CALLBACK_BASE_URL}/v1/mcp/oauth/callback/${created.server.id}?${new URLSearchParams({ error: "access_denied", state: stateOf(created.authorizationUrl) })}`
      )
    );

    expect(denied.status).toBe(400);
    const second = await reconnect();
    expect(second.authorizationUrl).not.toBe(created.authorizationUrl);

    await expect(
      service.completeOAuth(created.server.id, {
        callbackBaseUrl: CALLBACK_BASE_URL,
        code: "issued-never",
        state: stateOf(second.authorizationUrl),
      })
    ).rejects.toMatchObject({ status: 400 });
    expect((await reconnect()).authorizationUrl).not.toBe(
      second.authorizationUrl
    );
    await manager.disconnectAll();
  });

  test("background connects that queue behind one another connect once", async () => {
    const db = createInMemoryDatabaseAdapter();
    const manager = new McpClientManager();
    const service = new McpService(db, manager);

    const created = await service.createServer(
      { config: { url: remote.url }, name: "queued", transport: "http" },
      { callbackBaseUrl: CALLBACK_BASE_URL }
    );

    const url = z.string().parse(created.authorizationUrl);
    await service.completeOAuth(created.server.id, {
      callbackBaseUrl: CALLBACK_BASE_URL,
      code: remote.issueCode(url),
      state: z.string().parse(new URL(url).searchParams.get("state")),
    });
    await manager.disconnect(created.server.id);
    using connect = spyOn(manager, "connect");

    const results = await Promise.all(
      [0, 1, 2].map(() =>
        service.connectServer(created.server.id, { reauthorize: false })
      )
    );

    expect(results.map((result) => result.server.status)).toEqual([
      "connected",
      "connected",
      "connected",
    ]);
    expect(connect).toHaveBeenCalledTimes(1);
    await manager.disconnectAll();
  });

  test("preserves OAuth tokens refreshed during reconnect", async () => {
    const db = createInMemoryDatabaseAdapter();
    const manager = new McpClientManager();
    const service = new McpService(db, manager);

    const created = await service.createServer(
      { config: { url: remote.url }, name: "refreshed", transport: "http" },
      { callbackBaseUrl: CALLBACK_BASE_URL }
    );

    const url = z.string().parse(created.authorizationUrl);

    await service.completeOAuth(created.server.id, {
      callbackBaseUrl: CALLBACK_BASE_URL,
      code: remote.issueCode(url),
      state: z.string().parse(new URL(url).searchParams.get("state")),
    });

    await manager.disconnect(created.server.id);

    const live = await db.getMcpServer(created.server.id);

    if (!live) {
      throw new Error("Expected stored server");
    }

    // The remote rejects this access token, so the real connect must refresh.
    await db.upsertMcpServer({
      ...live,
      config: {
        ...z.record(z.string(), z.json()).parse(live.config),
        oauth: {
          ...readMcpOAuthGrant(live.config),
          tokens: {
            access_token: "expired-access-token",
            refresh_token: "old-refresh-token",
            token_type: "Bearer",
          },
        },
      },
    });

    const before = remote.tokenRequests.length;

    const reconnected = await service.connectServer(created.server.id, {
      reauthorize: false,
    });

    expect(reconnected.server.status).toBe("connected");

    const stored = await db.getMcpServer(created.server.id);
    const grant = readMcpOAuthGrant(stored?.config);
    expect(remote.tokenRequests.length - before).toBe(1);
    expect(remote.tokenRequests.at(-1)?.get("refresh_token")).toBe(
      "old-refresh-token"
    );
    expect(grant?.tokens?.access_token).toBe(ACCESS_TOKEN);
    expect(grant?.tokens?.refresh_token).toBe("fake-refresh-token");

    await manager.disconnectAll();
  });
});
