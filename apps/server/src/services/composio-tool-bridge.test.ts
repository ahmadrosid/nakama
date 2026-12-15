import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { COMPOSIO_CUSTOM_AUTH_REQUIRED, NakamaApiError } from "@nakama/core";
import {
  buildComposioConnectTools,
  buildComposioToolDefinitions,
} from "./composio-tool-bridge";
import { McpClientManager } from "./mcp-client-manager";

interface EmailActionArguments {
  action_slug: string;
  toolkit_slug: string;
}

describe("composio-tool-bridge", () => {
  const previous = {
    configDir: process.env.NAKAMA_CONFIG_DIR,
    publicUrl: process.env.NAKAMA_PUBLIC_URL,
    webPublicUrl: process.env.NAKAMA_WEB_PUBLIC_URL,
  };

  let isolatedConfigDir = "";

  beforeEach(() => {
    isolatedConfigDir = join(
      tmpdir(),
      `nakama-composio-bridge-${crypto.randomUUID()}`
    );
    mkdirSync(isolatedConfigDir, { recursive: true });
    process.env.NAKAMA_CONFIG_DIR = isolatedConfigDir;
    delete process.env.NAKAMA_PUBLIC_URL;
    delete process.env.NAKAMA_WEB_PUBLIC_URL;
  });

  afterEach(() => {
    rmSync(isolatedConfigDir, { force: true, recursive: true });

    if (previous.configDir === undefined) {
      delete process.env.NAKAMA_CONFIG_DIR;
    } else {
      process.env.NAKAMA_CONFIG_DIR = previous.configDir;
    }

    if (previous.publicUrl === undefined) {
      delete process.env.NAKAMA_PUBLIC_URL;
    } else {
      process.env.NAKAMA_PUBLIC_URL = previous.publicUrl;
    }

    if (previous.webPublicUrl === undefined) {
      delete process.env.NAKAMA_WEB_PUBLIC_URL;
    } else {
      process.env.NAKAMA_WEB_PUBLIC_URL = previous.webPublicUrl;
    }
  });

  test("runs the turn without Composio tools when the session cannot open", async () => {
    const composioService: Parameters<typeof buildComposioToolDefinitions>[3] =
      {
        async getAssignedToolkitRecords() {
          return [
            {
              allowedActions: null,
              orgToolkit: {
                cachedTools: [
                  {
                    description: "Send an email",
                    inputSchema: { properties: {}, type: "object" },
                    name: "Send Email",
                    slug: "GMAIL_SEND_EMAIL",
                  },
                ],
                createdAt: "2026-01-01T00:00:00.000Z",
                displayName: "Gmail",
                id: "ctk_1",
                lastError: null,
                orgId: "org_1",
                status: "enabled",
                toolkitSlug: "gmail",
                updatedAt: "2026-01-01T00:00:00.000Z",
              },
              userConnection: {
                connectedAccountId: "ca_1",
                createdAt: "2026-01-01T00:00:00.000Z",
                id: "cuc_1",
                lastError: null,
                oauthStateHash: null,
                orgId: "org_1",
                sessionIdEnc: null,
                status: "connected",
                toolkitId: "ctk_1",
                updatedAt: "2026-01-01T00:00:00.000Z",
                userId: "usr_1",
              },
            },
          ];
        },
        async getProfileSessionEndpoint() {
          throw new Error("Composio is down");
        },
        isAvailable: async () => true,
      };

    expect(
      await buildComposioToolDefinitions(
        "org_1",
        "usr_1",
        "profile_1",
        composioService,
        new McpClientManager()
      )
    ).toEqual([]);
  });

  type ComposioServiceStub = Parameters<typeof buildComposioToolDefinitions>[3];

  function gmailService(
    getProfileSessionEndpoint: ComposioServiceStub["getProfileSessionEndpoint"]
  ): ComposioServiceStub {
    return {
      async getAssignedToolkitRecords() {
        return [
          {
            allowedActions: null,
            orgToolkit: {
              cachedTools: [
                {
                  description: "Send an email",
                  inputSchema: { properties: {}, type: "object" },
                  name: "Send Email",
                  slug: "GMAIL_SEND_EMAIL",
                },
              ],
              createdAt: "2026-01-01T00:00:00.000Z",
              displayName: "Gmail",
              id: "ctk_1",
              lastError: null,
              orgId: "org_1",
              status: "enabled",
              toolkitSlug: "gmail",
              updatedAt: "2026-01-01T00:00:00.000Z",
            },
            userConnection: {
              connectedAccountId: "ca_1",
              createdAt: "2026-01-01T00:00:00.000Z",
              id: "cuc_1",
              lastError: null,
              oauthStateHash: null,
              orgId: "org_1",
              sessionIdEnc: null,
              status: "connected",
              toolkitId: "ctk_1",
              updatedAt: "2026-01-01T00:00:00.000Z",
              userId: "usr_1",
            },
          },
        ];
      },
      getProfileSessionEndpoint,
      isAvailable: async () => true,
    };
  }

  const sendEmail = { action_slug: "GMAIL_SEND_EMAIL", toolkit_slug: "gmail" };

  test("keeps Composio tools when the MCP connection fails while the turn starts", async () => {
    let freshSessions = 0;

    const composioService = gmailService(
      async (_org, _user, _profile, options) => {
        if (options?.fresh) {
          freshSessions += 1;
        }

        return {
          headers: {},
          sessionId: "sess_1",
          url: options?.fresh
            ? `https://fresh-${freshSessions}.example.com`
            : "https://dead.example.com",
        };
      }
    );

    const connectedUrls: string[] = [];
    let openUrl = "";
    let freshEndpointUp = false;
    const manager = new McpClientManager();

    manager.connectHttpEndpoint = async (_key, url) => {
      connectedUrls.push(url);
      // Let a parallel caller start before this connect ends.
      await Promise.resolve();

      // The text has "connect" in it, as a real network failure does.
      if (!(freshEndpointUp && url.startsWith("https://fresh-"))) {
        throw new Error("Unable to connect to the endpoint");
      }

      openUrl = url;

      return [];
    };

    manager.isHttpEndpointConnected = () => openUrl !== "";

    manager.callHttpEndpointTool = async () => {
      if (openUrl === "") {
        throw new Error("no open connection");
      }

      return { ok: true };
    };

    const tools = await buildComposioToolDefinitions(
      "org_1",
      "usr_1",
      "profile_mcp_handshake",
      composioService,
      manager
    );

    expect(tools.map((tool) => tool.name)).toEqual([
      "composio__search_actions",
      "composio__invoke_action",
    ]);

    // An endpoint that cannot be reached is not a missing account.
    expect(await tools[1]?.run(sendEmail, {})).toMatchObject({
      code: "COMPOSIO_TRANSIENT",
    });

    freshEndpointUp = true;

    // Parallel action calls open one new session and share one connection.
    expect(
      await Promise.all([
        tools[1]?.run(sendEmail, {}),
        tools[1]?.run(sendEmail, {}),
      ])
    ).toEqual([{ ok: true }, { ok: true }]);

    expect(freshSessions).toBe(2);
    expect(connectedUrls).toEqual([
      "https://dead.example.com",
      "https://fresh-1.example.com",
      "https://fresh-2.example.com",
    ]);
  });

  test("asks the user to connect again when Composio refuses the MCP handshake", async () => {
    const composioService = gmailService(async () => ({
      headers: {},
      sessionId: "sess_1",
      url: "https://refused.example.com",
    }));

    const manager = new McpClientManager();

    manager.connectHttpEndpoint = async () => {
      throw new StreamableHTTPError(401, "Unauthorized");
    };

    manager.isHttpEndpointConnected = () => false;

    const tools = await buildComposioToolDefinitions(
      "org_1",
      "usr_1",
      "profile_mcp_refused",
      composioService,
      manager
    );

    expect(await tools[1]?.run(sendEmail, {})).toMatchObject({
      code: "COMPOSIO_NOT_CONNECTED",
    });
  });

  test("retries once on a new session when Composio no longer knows the session", async () => {
    let freshSessions = 0;

    const composioService = gmailService(
      async (_org, _user, _profile, options) => {
        if (options?.fresh) {
          freshSessions += 1;
        }

        return {
          headers: {},
          sessionId: "sess_1",
          url: options?.fresh
            ? "https://fresh.example.com"
            : "https://expired.example.com",
        };
      }
    );

    let openUrl = "";
    const manager = new McpClientManager();

    manager.connectHttpEndpoint = async (_key, url) => {
      openUrl = url;

      return [];
    };

    manager.disconnectHttpEndpoint = async () => {
      openUrl = "";
    };

    manager.isHttpEndpointConnected = () => openUrl !== "";

    manager.callHttpEndpointTool = async () => {
      if (openUrl === "https://expired.example.com") {
        throw new StreamableHTTPError(404, "Session not found");
      }

      return { ok: true };
    };

    const tools = await buildComposioToolDefinitions(
      "org_1",
      "usr_1",
      "profile_mcp_expired",
      composioService,
      manager
    );

    expect(await tools[1]?.run(sendEmail, {})).toEqual({ ok: true });
    expect(freshSessions).toBe(1);
    expect(openUrl).toBe("https://fresh.example.com");
  });

  test("a connect to a new URL waits for the pending connect instead of joining it", async () => {
    const urls = ["https://first.example.com", "https://second.example.com"];
    let sessions = 0;

    const composioService = gmailService(async () => {
      const url = urls[sessions] ?? "";
      sessions += 1;

      return { headers: {}, sessionId: `sess_${sessions}`, url };
    });

    const connectedUrls: string[] = [];
    let openUrl = "";
    const manager = new McpClientManager();

    manager.connectHttpEndpoint = async (_key, url) => {
      connectedUrls.push(url);
      await new Promise((resolve) => setTimeout(resolve, 5));
      openUrl = url;

      return [];
    };

    manager.disconnectHttpEndpoint = async () => {
      openUrl = "";
    };

    manager.isHttpEndpointConnected = () => openUrl !== "";

    await Promise.all([
      buildComposioToolDefinitions(
        "org_1",
        "usr_1",
        "profile_mcp_two_chats",
        composioService,
        manager
      ),
      buildComposioToolDefinitions(
        "org_1",
        "usr_1",
        "profile_mcp_two_chats",
        composioService,
        manager
      ),
    ]);

    expect(connectedUrls).toEqual(urls);
    expect(openUrl).toBe("https://second.example.com");
  });

  test("exposes search + invoke meta-tools for connected assignments", async () => {
    const composioService: Parameters<typeof buildComposioToolDefinitions>[3] =
      {
        async getAssignedToolkitRecords() {
          return [
            {
              allowedActions: null,
              orgToolkit: {
                cachedTools: [
                  {
                    description: "Send an email",
                    inputSchema: { properties: {}, type: "object" },
                    name: "Send Email",
                    slug: "GMAIL_SEND_EMAIL",
                  },
                  {
                    description: "Manage",
                    inputSchema: { properties: {}, type: "object" },
                    name: "Manage",
                    slug: "COMPOSIO_MANAGE_CONNECTIONS",
                  },
                ],
                createdAt: "2026-01-01T00:00:00.000Z",
                displayName: "Gmail",
                id: "ctk_1",
                lastError: null,
                orgId: "org_1",
                status: "enabled",
                toolkitSlug: "gmail",
                updatedAt: "2026-01-01T00:00:00.000Z",
              },
              userConnection: {
                connectedAccountId: "ca_1",
                createdAt: "2026-01-01T00:00:00.000Z",
                id: "cuc_1",
                lastError: null,
                oauthStateHash: null,
                orgId: "org_1",
                sessionIdEnc: null,
                status: "connected",
                toolkitId: "ctk_1",
                updatedAt: "2026-01-01T00:00:00.000Z",
                userId: "usr_1",
              },
            },
          ];
        },
        async getProfileSessionEndpoint() {
          return {
            headers: {},
            sessionId: "sess_1",
            url: "https://mcp.example.com",
          };
        },
        isAvailable: async () => true,
      };

    const manager = new McpClientManager();
    manager.connectHttpEndpoint = async () => [];
    manager.isHttpEndpointConnected = () => true;
    manager.callHttpEndpointTool = async () => ({ ok: true });

    const tools = await buildComposioToolDefinitions(
      "org_1",
      "usr_1",
      "profile_1",
      composioService,
      manager
    );

    expect(tools.map((tool) => tool.name)).toEqual([
      "composio__search_actions",
      "composio__invoke_action",
    ]);

    const searchResult = await tools[0]?.run({ query: "send" }, {});
    expect(searchResult).toMatchObject({ count: 1 });
    expect(
      // SAFETY: The test fixture matches the contract used by this test.
      (searchResult as { actions: Array<{ action_slug: string }> }).actions[0]
    ).toMatchObject({
      action_slug: "GMAIL_SEND_EMAIL",
      toolkit_slug: "gmail",
    });
  });

  test("search returns all actions for empty query and filters by toolkit_slug", async () => {
    const composioService: Parameters<typeof buildComposioToolDefinitions>[3] =
      {
        async getAssignedToolkitRecords() {
          return [
            {
              allowedActions: null,
              orgToolkit: {
                cachedTools: [
                  {
                    description: "send",
                    inputSchema: {},
                    name: "Send",
                    slug: "GMAIL_SEND_EMAIL",
                  },
                  {
                    description: "fetch",
                    inputSchema: {},
                    name: "Fetch",
                    slug: "GMAIL_FETCH_EMAILS",
                  },
                ],
                createdAt: "2026-01-01T00:00:00.000Z",
                displayName: "Gmail",
                id: "ctk_1",
                lastError: null,
                orgId: "org_1",
                status: "enabled",
                toolkitSlug: "gmail",
                updatedAt: "2026-01-01T00:00:00.000Z",
              },
              userConnection: {
                connectedAccountId: "ca_1",
                createdAt: "2026-01-01T00:00:00.000Z",
                id: "cuc_1",
                lastError: null,
                oauthStateHash: null,
                orgId: "org_1",
                sessionIdEnc: null,
                status: "connected",
                toolkitId: "ctk_1",
                updatedAt: "2026-01-01T00:00:00.000Z",
                userId: "usr_1",
              },
            },
          ];
        },
        async getProfileSessionEndpoint() {
          return {
            headers: {},
            sessionId: "sess_1",
            url: "https://mcp.example.com",
          };
        },
        isAvailable: async () => true,
      };

    const manager = new McpClientManager();
    manager.connectHttpEndpoint = async () => [];
    manager.isHttpEndpointConnected = () => true;
    manager.callHttpEndpointTool = async () => ({ ok: true });

    const tools = await buildComposioToolDefinitions(
      "org_1",
      "usr_1",
      "profile_1",
      composioService,
      manager
    );

    const allResult = await tools[0]?.run({ query: "" }, {});
    // SAFETY: The test fixture matches the contract used by this test.
    expect((allResult as { count: number }).count).toBe(2);

    const scopedResult = await tools[0]?.run(
      { query: "", toolkit_slug: "gmail" },
      {}
    );

    // SAFETY: The test fixture matches the contract used by this test.
    expect((scopedResult as { count: number }).count).toBe(2);

    const noneResult = await tools[0]?.run(
      { query: "", toolkit_slug: "slack" },
      {}
    );

    // SAFETY: The test fixture matches the contract used by this test.
    expect((noneResult as { count: number }).count).toBe(0);
  });

  test("invoke rejects actions not in allowedActions", async () => {
    const composioService: Parameters<typeof buildComposioToolDefinitions>[3] =
      {
        async getAssignedToolkitRecords() {
          return [
            {
              allowedActions: ["GMAIL_SEND_EMAIL"],
              orgToolkit: {
                cachedTools: [
                  {
                    description: "send",
                    inputSchema: {},
                    name: "Send",
                    slug: "GMAIL_SEND_EMAIL",
                  },
                  {
                    description: "delete",
                    inputSchema: {},
                    name: "Delete",
                    slug: "GMAIL_DELETE_EMAIL",
                  },
                ],
                createdAt: "2026-01-01T00:00:00.000Z",
                displayName: "Gmail",
                id: "ctk_1",
                lastError: null,
                orgId: "org_1",
                status: "enabled",
                toolkitSlug: "gmail",
                updatedAt: "2026-01-01T00:00:00.000Z",
              },
              userConnection: {
                connectedAccountId: "ca_1",
                createdAt: "2026-01-01T00:00:00.000Z",
                id: "cuc_1",
                lastError: null,
                oauthStateHash: null,
                orgId: "org_1",
                sessionIdEnc: null,
                status: "connected",
                toolkitId: "ctk_1",
                updatedAt: "2026-01-01T00:00:00.000Z",
                userId: "usr_1",
              },
            },
          ];
        },
        async getProfileSessionEndpoint() {
          return {
            headers: {},
            sessionId: "sess_1",
            url: "https://mcp.example.com",
          };
        },
        isAvailable: async () => true,
      };

    const manager = new McpClientManager();
    manager.connectHttpEndpoint = async () => [];
    manager.isHttpEndpointConnected = () => true;
    manager.callHttpEndpointTool = async () => ({ ok: true });

    const tools = await buildComposioToolDefinitions(
      "org_1",
      "usr_1",
      "profile_1",
      composioService,
      manager
    );

    const allowed = await tools[1]?.run(
      { action_slug: "GMAIL_SEND_EMAIL", arguments: {}, toolkit_slug: "gmail" },
      {}
    );

    expect(allowed).toEqual({ ok: true });

    const blocked = await tools[1]?.run(
      {
        action_slug: "GMAIL_DELETE_EMAIL",
        arguments: {},
        toolkit_slug: "gmail",
      },
      {}
    );

    expect(blocked).toMatchObject({
      code: "COMPOSIO_POLICY",
      toolkitSlug: "gmail",
    });
  });

  test("invoke truncates large tool results", async () => {
    const composioService: Parameters<typeof buildComposioToolDefinitions>[3] =
      {
        async getAssignedToolkitRecords() {
          return [
            {
              allowedActions: null,
              orgToolkit: {
                cachedTools: [
                  {
                    description: "fetch",
                    inputSchema: {},
                    name: "Fetch",
                    slug: "GMAIL_FETCH_EMAILS",
                  },
                ],
                createdAt: "2026-01-01T00:00:00.000Z",
                displayName: "Gmail",
                id: "ctk_1",
                lastError: null,
                orgId: "org_1",
                status: "enabled",
                toolkitSlug: "gmail",
                updatedAt: "2026-01-01T00:00:00.000Z",
              },
              userConnection: {
                connectedAccountId: "ca_1",
                createdAt: "2026-01-01T00:00:00.000Z",
                id: "cuc_1",
                lastError: null,
                oauthStateHash: null,
                orgId: "org_1",
                sessionIdEnc: null,
                status: "connected",
                toolkitId: "ctk_1",
                updatedAt: "2026-01-01T00:00:00.000Z",
                userId: "usr_1",
              },
            },
          ];
        },
        async getProfileSessionEndpoint() {
          return {
            headers: {},
            sessionId: "sess_1",
            url: "https://mcp.example.com",
          };
        },
        isAvailable: async () => true,
      };

    const bigPayload = {
      messages: Array.from({ length: 5000 }, (_, i) => ({
        body: "x".repeat(50),
        id: i,
      })),
    };

    const manager = new McpClientManager();
    manager.connectHttpEndpoint = async () => [];
    manager.isHttpEndpointConnected = () => true;
    manager.callHttpEndpointTool = async () => bigPayload;

    const tools = await buildComposioToolDefinitions(
      "org_1",
      "usr_1",
      "profile_1",
      composioService,
      manager
    );

    // SAFETY: The test fixture matches the contract used by this test.
    const result = (await tools[1]?.run(
      {
        action_slug: "GMAIL_FETCH_EMAILS",
        arguments: {},
        toolkit_slug: "gmail",
      },
      {}
    )) as { truncated?: boolean; content?: string };

    expect(result.truncated).toBe(true);
    expect(result.content).toContain("[truncated]");
  });

  test("invoke matches action slug case-insensitively", async () => {
    const composioService: Parameters<typeof buildComposioToolDefinitions>[3] =
      {
        async getAssignedToolkitRecords() {
          return [
            {
              allowedActions: null,
              orgToolkit: {
                cachedTools: [
                  {
                    description: "send",
                    inputSchema: {},
                    name: "Send",
                    slug: "GMAIL_SEND_EMAIL",
                  },
                ],
                createdAt: "2026-01-01T00:00:00.000Z",
                displayName: "Gmail",
                id: "ctk_1",
                lastError: null,
                orgId: "org_1",
                status: "enabled",
                toolkitSlug: "gmail",
                updatedAt: "2026-01-01T00:00:00.000Z",
              },
              userConnection: {
                connectedAccountId: "ca_1",
                createdAt: "2026-01-01T00:00:00.000Z",
                id: "cuc_1",
                lastError: null,
                oauthStateHash: null,
                orgId: "org_1",
                sessionIdEnc: null,
                status: "connected",
                toolkitId: "ctk_1",
                updatedAt: "2026-01-01T00:00:00.000Z",
                userId: "usr_1",
              },
            },
          ];
        },
        async getProfileSessionEndpoint() {
          return {
            headers: {},
            sessionId: "sess_1",
            url: "https://mcp.example.com",
          };
        },
        isAvailable: async () => true,
      };

    const manager = new McpClientManager();
    manager.connectHttpEndpoint = async () => [];
    manager.isHttpEndpointConnected = () => true;
    manager.callHttpEndpointTool = async (key, slug) => ({ invoked: slug });

    const tools = await buildComposioToolDefinitions(
      "org_1",
      "usr_1",
      "profile_1",
      composioService,
      manager
    );

    // SAFETY: The test fixture matches the contract used by this test.
    const lowerSlug = (await tools[1]?.run(
      { action_slug: "gmail_send_email", arguments: {}, toolkit_slug: "Gmail" },
      {}
    )) as { invoked?: string };

    expect(lowerSlug.invoked).toBe("GMAIL_SEND_EMAIL");
  });

  test("invoke defaults missing arguments to empty object", async () => {
    const composioService: Parameters<typeof buildComposioToolDefinitions>[3] =
      {
        async getAssignedToolkitRecords() {
          return [
            {
              allowedActions: null,
              orgToolkit: {
                cachedTools: [
                  {
                    description: "send",
                    inputSchema: {},
                    name: "Send",
                    slug: "GMAIL_SEND_EMAIL",
                  },
                ],
                createdAt: "2026-01-01T00:00:00.000Z",
                displayName: "Gmail",
                id: "ctk_1",
                lastError: null,
                orgId: "org_1",
                status: "enabled",
                toolkitSlug: "gmail",
                updatedAt: "2026-01-01T00:00:00.000Z",
              },
              userConnection: {
                connectedAccountId: "ca_1",
                createdAt: "2026-01-01T00:00:00.000Z",
                id: "cuc_1",
                lastError: null,
                oauthStateHash: null,
                orgId: "org_1",
                sessionIdEnc: null,
                status: "connected",
                toolkitId: "ctk_1",
                updatedAt: "2026-01-01T00:00:00.000Z",
                userId: "usr_1",
              },
            },
          ];
        },
        async getProfileSessionEndpoint() {
          return {
            headers: {},
            sessionId: "sess_1",
            url: "https://mcp.example.com",
          };
        },
        isAvailable: async () => true,
      };

    const manager = new McpClientManager();
    manager.connectHttpEndpoint = async () => [];
    manager.isHttpEndpointConnected = () => true;
    manager.callHttpEndpointTool = async (_key, _slug, args) => ({
      receivedArgs: args,
    });

    const tools = await buildComposioToolDefinitions(
      "org_1",
      "usr_1",
      "profile_1",
      composioService,
      manager
    );

    const args = {
      action_slug: "GMAIL_SEND_EMAIL",
      toolkit_slug: "gmail",
    } satisfies EmailActionArguments;

    // SAFETY: The bridge returns the captured invocation args from this fixture.
    const result = (await tools[1]?.run(args, {})) as {
      receivedArgs?: Record<string, string>;
    };

    expect(result.receivedArgs).toEqual({});
  });

  test("returns no tools when an assigned toolkit is not connected", async () => {
    const composioService: Parameters<typeof buildComposioToolDefinitions>[3] =
      {
        async getAssignedToolkitRecords() {
          return [
            {
              allowedActions: null,
              orgToolkit: {
                cachedTools: [
                  {
                    description: "send",
                    inputSchema: {},
                    name: "Send",
                    slug: "GMAIL_SEND_EMAIL",
                  },
                ],
                createdAt: "2026-01-01T00:00:00.000Z",
                displayName: "Gmail",
                id: "ctk_1",
                lastError: null,
                orgId: "org_1",
                status: "enabled",
                toolkitSlug: "gmail",
                updatedAt: "2026-01-01T00:00:00.000Z",
              },
              userConnection: null,
            },
          ];
        },
        async getProfileSessionEndpoint() {
          return {
            headers: {},
            sessionId: "sess_1",
            url: "https://mcp.example.com",
          };
        },
        isAvailable: async () => true,
      };

    const manager = new McpClientManager();
    manager.connectHttpEndpoint = async () => [];
    manager.isHttpEndpointConnected = () => true;
    manager.callHttpEndpointTool = async () => ({ ok: true });

    const tools = await buildComposioToolDefinitions(
      "org_1",
      "usr_1",
      "profile_1",
      composioService,
      manager
    );

    // The toolkit is assigned but not connected, so buildComposioToolDefinitions returns []
    // (connectedAssignments filter excludes it). Verify no tools are exposed.
    expect(tools).toEqual([]);
  });

  test("returns no tools when user id is missing", async () => {
    const composioService: Parameters<typeof buildComposioToolDefinitions>[3] =
      {
        async getAssignedToolkitRecords() {
          throw new Error("Missing user must not load assignments");
        },
        async getProfileSessionEndpoint() {
          throw new Error("Missing user must not create a session");
        },
        isAvailable: async () => true,
      };

    const manager = new McpClientManager();

    const tools = await buildComposioToolDefinitions(
      "org_1",
      "",
      "profile_1",
      composioService,
      manager
    );

    expect(tools).toEqual([]);

    await expect(
      buildComposioConnectTools("org_1", "", "profile_1", {
        ...composioService,
        async connectToolkit() {
          throw new Error("Missing user must not start OAuth");
        },
      })
    ).resolves.toEqual([]);
  });

  test("exposes connect tool when assigned toolkit is not connected", async () => {
    const composioService: Parameters<typeof buildComposioConnectTools>[3] = {
      async connectToolkit() {
        return { redirectUrl: "https://oauth.example.com/authorize" };
      },
      async getAssignedToolkitRecords() {
        return [
          {
            allowedActions: null,
            orgToolkit: {
              cachedTools: [
                {
                  description: "Send",
                  inputSchema: { properties: {}, type: "object" },
                  name: "Send Email",
                  slug: "GMAIL_SEND_EMAIL",
                },
              ],
              createdAt: "2026-01-01T00:00:00.000Z",
              displayName: "Gmail",
              id: "ctk_1",
              lastError: null,
              orgId: "org_1",
              status: "enabled",
              toolkitSlug: "gmail",
              updatedAt: "2026-01-01T00:00:00.000Z",
            },
            userConnection: null,
          },
        ];
      },
      isAvailable: async () => true,
    };

    const tools = await buildComposioConnectTools(
      "org_1",
      "usr_1",
      "profile_1",
      composioService
    );

    expect(tools).toHaveLength(1);
    expect(tools[0]?.name).toBe("composio__connect_account");

    const result = await tools[0]?.run(
      { toolkit_slug: "gmail" },
      { clientOrigin: "https://nakama.example.com" }
    );

    expect(result).toMatchObject({
      displayName: "Gmail",
      redirectUrl: "https://oauth.example.com/authorize",
      toolkitSlug: "gmail",
    });
  });

  /** Runs the channel connect tool for Gmail while connect throws `error`. */
  async function runConnectToolWhenConnectFails(error: Error) {
    const composioService: Parameters<typeof buildComposioConnectTools>[3] = {
      async connectToolkit() {
        throw error;
      },
      async getAssignedToolkitRecords() {
        return [
          {
            allowedActions: null,
            orgToolkit: {
              cachedTools: [
                {
                  description: "Send",
                  inputSchema: { properties: {}, type: "object" },
                  name: "Send Email",
                  slug: "GMAIL_SEND_EMAIL",
                },
              ],
              createdAt: "2026-01-01T00:00:00.000Z",
              displayName: "Gmail",
              id: "ctk_1",
              lastError: null,
              orgId: "org_1",
              status: "enabled",
              toolkitSlug: "gmail",
              updatedAt: "2026-01-01T00:00:00.000Z",
            },
            userConnection: null,
          },
        ];
      },
      isAvailable: async () => true,
    };

    const tools = await buildComposioConnectTools(
      "org_1",
      "usr_1",
      "profile_1",
      composioService
    );

    return await tools[0]?.run(
      { toolkit_slug: "gmail" },
      { clientOrigin: "https://nakama.example.com" }
    );
  }

  test("connect tool reports a missing auth config as its own code", async () => {
    const result = await runConnectToolWhenConnectFails(
      new NakamaApiError("No managed auth.", 422, undefined, undefined, {
        code: COMPOSIO_CUSTOM_AUTH_REQUIRED,
      })
    );

    expect(result).toMatchObject({
      code: COMPOSIO_CUSTOM_AUTH_REQUIRED,
      toolkitSlug: "gmail",
    });
  });

  test("connect tool keeps raw Composio errors out of the reply", async () => {
    const result = await runConnectToolWhenConnectFails(
      new Error('400 {"error":{"slug":"Some_Other_Error"}}')
    );

    expect(result).toMatchObject({
      code: "COMPOSIO_TRANSIENT",
      toolkitSlug: "gmail",
    });
    expect(JSON.stringify(result)).not.toContain("Some_Other_Error");
  });

  test("web chat offers a connect button for any app without starting OAuth", async () => {
    const composioService: Parameters<typeof buildComposioConnectTools>[3] = {
      async connectToolkit() {
        throw new Error("Web chat must not start OAuth on the server");
      },
      async getAssignedToolkitRecords() {
        return [];
      },
      isAvailable: async () => true,
    };

    const tools = await buildComposioConnectTools(
      "org_1",
      "usr_1",
      "profile_1",
      composioService,
      { channel: "web" }
    );

    expect(tools.map((tool) => tool.name)).toEqual([
      "composio__connect_account",
    ]);

    await expect(
      tools[0]?.run(
        { toolkit_slug: "GoogleCalendar" },
        { clientOrigin: "http://localhost:3003" }
      )
    ).resolves.toEqual(
      expect.objectContaining({
        onAgent: false,
        toolkitSlug: "googlecalendar",
        type: "composio_connect",
      })
    );

    await expect(
      tools[0]?.run({ toolkit_slug: "google calendar" }, {})
    ).resolves.toMatchObject({ code: "COMPOSIO_POLICY" });
  });

  test("web chat reports an app that is already connected", async () => {
    const composioService: Parameters<typeof buildComposioConnectTools>[3] = {
      async connectToolkit() {
        throw new Error("should not be called");
      },
      async getAssignedToolkitRecords() {
        return [
          {
            allowedActions: null,
            orgToolkit: {
              cachedTools: [],
              createdAt: "2026-01-01T00:00:00.000Z",
              displayName: "Gmail",
              id: "ctk_1",
              lastError: null,
              orgId: "org_1",
              status: "enabled",
              toolkitSlug: "gmail",
              updatedAt: "2026-01-01T00:00:00.000Z",
            },
            userConnection: {
              connectedAccountId: "ca_1",
              createdAt: "2026-01-01T00:00:00.000Z",
              id: "cuc_1",
              lastError: null,
              oauthStateHash: null,
              orgId: "org_1",
              sessionIdEnc: null,
              status: "connected",
              toolkitId: "ctk_1",
              updatedAt: "2026-01-01T00:00:00.000Z",
              userId: "usr_1",
            },
          },
        ];
      },
      isAvailable: async () => true,
    };

    const tools = await buildComposioConnectTools(
      "org_1",
      "usr_1",
      "profile_1",
      composioService,
      { channel: "web" }
    );

    const result = await tools[0]?.run({ toolkit_slug: "gmail" }, {});

    expect(result).toMatchObject({ connected: true, toolkitSlug: "gmail" });
    expect(result).not.toHaveProperty("type");
  });

  test("connect tool rejects loopback callback URLs", async () => {
    const composioService: Parameters<typeof buildComposioConnectTools>[3] = {
      async connectToolkit() {
        throw new Error("should not be called");
      },
      async getAssignedToolkitRecords() {
        return [
          {
            allowedActions: null,
            orgToolkit: {
              cachedTools: [],
              createdAt: "2026-01-01T00:00:00.000Z",
              displayName: "Gmail",
              id: "ctk_1",
              lastError: null,
              orgId: "org_1",
              status: "enabled",
              toolkitSlug: "gmail",
              updatedAt: "2026-01-01T00:00:00.000Z",
            },
            userConnection: null,
          },
        ];
      },
      isAvailable: async () => true,
    };

    const tools = await buildComposioConnectTools(
      "org_1",
      "usr_1",
      "profile_1",
      composioService
    );

    const result = await tools[0]?.run(
      { toolkit_slug: "gmail" },
      { clientOrigin: "http://127.0.0.1:3003" }
    );

    expect(result).toMatchObject({
      code: "COMPOSIO_POLICY",
      toolkitSlug: "gmail",
    });
    // SAFETY: The test fixture matches the contract used by this test.
    expect(String((result as { error?: string }).error)).toContain("localhost");
  });
});
