import { afterAll, describe, expect, test } from "bun:test";
import { createInMemoryDatabaseAdapter } from "@nakama/db";
import { z } from "zod";
import { createMinimalHonoApp } from "../http/test-app-helpers";
import { setupTestConfigDir } from "../test-config-dir";
import { McpClientManager } from "./mcp-client-manager";
import { startOAuthProtectedMcpServer } from "./mcp-oauth-test-fixture";
import { McpService } from "./mcp-service";

const publishedDocument = z
  .object({ client_id: z.string(), redirect_uris: z.array(z.string()) })
  .parse(
    await Bun.file(
      new URL(
        "../../../../docs/website/public/oauth/client-metadata.json",
        import.meta.url
      )
    ).json()
  );

const remote = startOAuthProtectedMcpServer({
  clientMetadataDocuments: "only",
});

afterAll(async () => {
  await remote.stop();
});

function setup() {
  const db = createInMemoryDatabaseAdapter();
  const manager = new McpClientManager();
  const service = new McpService(db, manager);

  const { app } = createMinimalHonoApp({
    databaseAdapter: db,
    mcpService: service,
  });

  return { app, manager, service };
}

async function startSignIn(service: McpService, callbackBaseUrl: string) {
  const created = await service.createServer(
    {
      config: { url: remote.url },
      // A caller may pick an id with dots; the state still names it.
      serverId: "luma.events",
      name: "luma",
      transport: "http",
    },
    { callbackBaseUrl }
  );

  const url = z.string().parse(created.authorizationUrl);

  return { params: new URL(url).searchParams, server: created.server, url };
}

describe("MCP sign-in with a client metadata document", () => {
  setupTestConfigDir("nakama-mcp-client-metadata-");

  test("a local install signs in with the published document", async () => {
    const { app, manager, service } = setup();
    const base = "http://localhost:3003";
    const { params, server, url } = await startSignIn(service, base);

    expect(params.get("client_id")).toBe(publishedDocument.client_id);
    const redirectUri = z.string().parse(params.get("redirect_uri"));
    expect(publishedDocument.redirect_uris).toContain(redirectUri);
    remote.clients.set(
      publishedDocument.client_id,
      publishedDocument.redirect_uris
    );

    const callback = (state: string) =>
      app.fetch(
        new Request(
          `${redirectUri}?${new URLSearchParams({ code: remote.issueCode(url), state })}`
        )
      );

    expect((await callback(`${server.id}.wrong`)).status).toBe(400);
    expect((await callback("no-server")).status).toBe(400);
    expect((await callback(z.string().parse(params.get("state")))).status).toBe(
      200
    );
    expect((await service.getServer(server.id)).server.status).toBe(
      "connected"
    );
    expect(remote.tokenRequests.at(-1)?.get("client_id")).toBe(
      publishedDocument.client_id
    );

    await manager.disconnectAll();
  });

  test("a public install serves the document its client id names", async () => {
    const { app, manager, service } = setup();
    const base = "https://nakama.example.com";
    const previous = process.env.NAKAMA_WEB_PUBLIC_URL;
    process.env.NAKAMA_WEB_PUBLIC_URL = base;

    try {
      const { params } = await startSignIn(service, base);
      const clientId = z.string().parse(params.get("client_id"));
      const response = await app.fetch(new Request(clientId));
      expect(response.status).toBe(200);

      const document = z
        .object({ client_id: z.string(), redirect_uris: z.array(z.string()) })
        .parse(await response.json());

      expect(document.client_id).toBe(clientId);
      expect(document.redirect_uris).toEqual([
        z.string().parse(params.get("redirect_uri")),
      ]);
    } finally {
      if (previous === undefined) {
        delete process.env.NAKAMA_WEB_PUBLIC_URL;
      } else {
        process.env.NAKAMA_WEB_PUBLIC_URL = previous;
      }

      await manager.disconnectAll();
    }
  });

  test("a provider that also registers clients still registers this one", async () => {
    const both = startOAuthProtectedMcpServer({
      clientMetadataDocuments: "also",
    });

    const { manager, service } = setup();

    try {
      const created = await service.createServer(
        { config: { url: both.url }, name: "both", transport: "http" },
        { callbackBaseUrl: "https://nakama.internal" }
      );

      const url = z.string().parse(created.authorizationUrl);
      const params = new URL(url).searchParams;
      const clientId = z.string().parse(params.get("client_id"));
      expect(both.clients.get(clientId)).toEqual([
        z.string().parse(params.get("redirect_uri")),
      ]);

      const completed = await service.completeOAuth(created.server.id, {
        callbackBaseUrl: "https://nakama.internal",
        code: both.issueCode(url),
        state: z.string().parse(params.get("state")),
      });

      expect(completed.server.status).toBe("connected");
    } finally {
      await manager.disconnectAll();
      await both.stop();
    }
  });

  test("a proxy that omits X-Forwarded-Proto still gets the https document", async () => {
    const { app } = setup();
    const previous = process.env.NAKAMA_TRUST_PROXY;
    process.env.NAKAMA_TRUST_PROXY = "true";

    try {
      const response = await app.fetch(
        new Request("http://127.0.0.1:4310/v1/mcp/oauth/client", {
          headers: { "x-forwarded-host": "nakama.example.com" },
        })
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        client_id: "https://nakama.example.com/v1/mcp/oauth/client",
        redirect_uris: [
          "https://nakama.example.com/v1/mcp/oauth/client/callback",
        ],
      });
    } finally {
      if (previous === undefined) {
        delete process.env.NAKAMA_TRUST_PROXY;
      } else {
        process.env.NAKAMA_TRUST_PROXY = previous;
      }
    }
  });

  test("an install no provider can read serves no document", async () => {
    const { app } = setup();

    const response = await app.fetch(
      new Request("http://localhost:4310/v1/mcp/oauth/client")
    );

    expect(response.status).toBe(404);
  });
});
