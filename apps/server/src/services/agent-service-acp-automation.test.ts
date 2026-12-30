import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  getProfileSoulDir,
  type ToolDefinition,
  writeRuntimeServerUrl,
} from "@nakama/core";
import { createInMemoryDatabaseAdapter } from "@nakama/db";
import * as acpMcpTools from "../providers/acp/acp-mcp-tools";
import {
  acpMcpRequestSchema,
  handleAcpMcpRequest,
} from "../providers/acp/acp-mcp-tools";
import { stopAcpSession } from "../providers/acp/acp-provider";
import { setupTestConfigDir } from "../test-config-dir";
import { AgentService } from "./agent-service";
import { createDefaultProfile } from "./agent-service-test-fixtures";
import { McpClientManager } from "./mcp-client-manager";
import { McpService } from "./mcp-service";

const FAKE_AGENT = fileURLToPath(
  new URL("../testing/acp-fake-agent.ts", import.meta.url)
);

const tool = (name: string): ToolDefinition => ({
  description: name,
  name,
  parameters: { properties: {}, type: "object" },
  run: () => Promise.resolve({ ran: name }),
});

const servers: Array<{ stop(): void }> = [];

afterEach(() => {
  for (const server of servers.splice(0)) {
    server.stop();
  }
});

/** The server's /v1/acp-mcp route, reduced to what the agent calls. */
function serveAcpMcp(tokens: string[]): string {
  const server = Bun.serve({
    fetch: async (request) => {
      const token = new URL(request.url).pathname.split("/").pop() ?? "";
      const parsed = acpMcpRequestSchema.safeParse(await request.json());
      tokens.push(token);

      if (!parsed.success) {
        return new Response(null, { status: 400 });
      }

      const reply = await handleAcpMcpRequest(token, parsed.data);

      return reply.kind === "reply"
        ? Response.json(reply.body)
        : Response.json({ error: "Unknown ACP session." }, { status: 404 });
    },
    port: 0,
  });

  servers.push(server);

  return `http://127.0.0.1:${server.port}`;
}

/**
 * Asks the agent's MCP endpoint for a key's tools. A key still registered keeps
 * its token; a cleared one gets a new token that nothing answers for.
 */
function listToolsFor(sessionKey: string) {
  const server = acpMcpTools.acpMcpServerFor(sessionKey);
  const url = "env" in server ? (server.env[0]?.value ?? "") : "";

  return handleAcpMcpRequest(url.split("/").pop() ?? "", {
    id: 1,
    jsonrpc: "2.0",
    method: "tools/list",
  });
}

async function toolNamesFor(sessionKey: string): Promise<string[]> {
  const reply = await listToolsFor(sessionKey);
  const result = reply.kind === "reply" ? reply.body.result : undefined;

  return result && "tools" in result
    ? result.tools.map(({ name }) => name)
    : [];
}

describe("ACP profile in an automation run", () => {
  setupTestConfigDir("nakama-acp-automation-");

  // An endpoint with no tools registered answered "Unknown ACP session", and
  // the agent's MCP client waited on that until its 30 second connect timeout.
  test("the agent lists the run's tools, web tools included, and they go when the run ends", async () => {
    const tokens: string[] = [];
    writeRuntimeServerUrl(serveAcpMcp(tokens));

    // The agent runs in the profile folder, so it has to exist.
    await mkdir(getProfileSoulDir("org_test", "profile_default"), {
      recursive: true,
    });

    const db = createInMemoryDatabaseAdapter();
    await db.upsertProfile({
      ...createDefaultProfile(),
      acpAgent: { args: [FAKE_AGENT], command: "bun" },
    });

    const service = new AgentService(null, null, db);
    Object.assign(service, {
      _providerConfigured: true,
      resolveProfileSystemPrompt: () =>
        Promise.resolve({ soulActive: false, systemPrompt: "Test" }),
      resolveProfileTools: () =>
        Promise.resolve([
          tool("plugin_x__status"),
          tool("web_search"),
          tool("web_fetch"),
          tool("read_file"),
        ]),
    });

    const output = await service.runAutomationPrompt(
      "org_test",
      "profile_default",
      "mcp-tools"
    );

    // read_file stays hidden: the agent reads files itself. Its own web tools
    // are refused by the permission handler, so Nakama's must stay listed.
    expect(output).toBe("mcp tools: plugin_x__status,web_search,web_fetch");

    const afterRun = await handleAcpMcpRequest(tokens[0] ?? "", {
      id: 2,
      jsonrpc: "2.0",
      method: "tools/list",
    });

    expect(afterRun).toEqual({ kind: "unknown" });
  });

  test("a sub-agent run that fails before it sends leaves no tool access", async () => {
    await mkdir(getProfileSoulDir("org_test", "profile_default"), {
      recursive: true,
    });

    const db = createInMemoryDatabaseAdapter();
    await db.upsertProfile({
      ...createDefaultProfile(),
      acpAgent: { args: [FAKE_AGENT], command: "bun" },
    });

    const service = new AgentService(null, null, db);
    Object.assign(service, {
      _providerConfigured: true,
      resolveProfileSystemPrompt: () =>
        Promise.resolve({ soulActive: false, systemPrompt: "Test" }),
      resolveProfileTools: () => Promise.resolve([tool("plugin_x__status")]),
    });

    using registered = spyOn(acpMcpTools, "setAcpToolAccess");
    const failure = new Error("activity listener failed");

    await expect(
      service.runSubAgentPrompt({
        agentDepth: 1,
        onActivity: () => {
          throw failure;
        },
        orgId: "org_test",
        profileId: "profile_default",
        task: "Do it",
      })
    ).rejects.toBe(failure);

    const sessionKey = registered.mock.calls[0]?.[0] ?? "";
    expect(sessionKey).not.toBe("");

    expect(await listToolsFor(sessionKey)).toEqual({ kind: "unknown" });

    acpMcpTools.clearAcpToolAccess(sessionKey);
  });

  test("a run whose chat setup throws after the tools are registered leaves no tool access", async () => {
    await mkdir(getProfileSoulDir("org_test", "profile_default"), {
      recursive: true,
    });

    const db = createInMemoryDatabaseAdapter();
    await db.upsertProfile({
      ...createDefaultProfile(),
      acpAgent: { args: [FAKE_AGENT], command: "bun" },
    });

    const failure = new Error("harness setup failed");
    const service = new AgentService(null, null, db);
    Object.assign(service, {
      _providerConfigured: true,
      createHarness: () => {
        throw failure;
      },
      resolveProfileSystemPrompt: () =>
        Promise.resolve({ soulActive: false, systemPrompt: "Test" }),
      resolveProfileTools: () => Promise.resolve([tool("plugin_x__status")]),
    });

    using registered = spyOn(acpMcpTools, "setAcpToolAccess");

    await expect(
      service.runSubAgentPrompt({
        agentDepth: 1,
        orgId: "org_test",
        profileId: "profile_default",
        task: "Do it",
      })
    ).rejects.toBe(failure);

    const sessionKey = registered.mock.calls[0]?.[0] ?? "";

    try {
      expect(sessionKey).not.toBe("");

      expect(await listToolsFor(sessionKey)).toEqual({ kind: "unknown" });
    } finally {
      acpMcpTools.clearAcpToolAccess(sessionKey);
    }
  });
});

describe("ACP chat settings", () => {
  setupTestConfigDir("nakama-acp-chat-settings-");

  async function chatOnAcpProfile() {
    await mkdir(getProfileSoulDir("org_test", "profile_default"), {
      recursive: true,
    });

    const db = createInMemoryDatabaseAdapter();
    await db.upsertProfile({
      ...createDefaultProfile(),
      acpAgent: { args: [FAKE_AGENT], command: "bun" },
    });

    const service = new AgentService(null, null, db);
    Object.assign(service, {
      resolveProfileTools: () => Promise.resolve([tool("plugin_x__status")]),
    });

    const sessionId = await service.createSession(
      "org_test",
      "web",
      "profile_default"
    );

    return { service, sessionId, sessionKey: `org_test:${sessionId}` };
  }

  // The agent lists its MCP tools once, when it starts. Opening a chat after a
  // restart reads its settings first, and that read starts the agent.
  test("a settings read that starts the chat's agent registers the profile's tools first", async () => {
    const { service, sessionId, sessionKey } = await chatOnAcpProfile();

    try {
      await service.getAcpSessionSettings(sessionId, "org_test");

      expect(await toolNamesFor(sessionKey)).toEqual([
        "plugin_x__status",
        "read_session_history",
      ]);
    } finally {
      stopAcpSession(sessionKey);
      acpMcpTools.clearAcpToolAccess(sessionKey);
    }
  });

  test("a chat that adopts a draft agent has the list the agent already read", async () => {
    const { service, sessionId, sessionKey } = await chatOnAcpProfile();

    try {
      // Registers the same list as a draft, before the chat is built.
      await service.getAcpSessionSettings(sessionId, "org_test");
      const before = await listToolsFor(sessionKey);

      await service.sessions.get(sessionId, "org_test", { forNewTurn: true });

      expect(await listToolsFor(sessionKey)).toEqual(before);
    } finally {
      stopAcpSession(sessionKey);
      acpMcpTools.clearAcpToolAccess(sessionKey);
    }
  });

  test("an MCP server assigned to the profile reaches its open chat", async () => {
    await mkdir(getProfileSoulDir("org_test", "profile_default"), {
      recursive: true,
    });

    const db = createInMemoryDatabaseAdapter();
    await db.upsertProfile({
      ...createDefaultProfile(),
      acpAgent: { args: [FAKE_AGENT], command: "bun" },
    });

    const now = new Date().toISOString();
    await db.upsertMcpServer({
      cachedTools: [{ description: "Search", name: "search_screens" }],
      config: { url: "https://mcp.example.com" },
      createdAt: now,
      enabled: true,
      id: "mcp_mobbin",
      lastError: null,
      name: "mobbin",
      status: "connected",
      transport: "http",
      updatedAt: now,
    });

    const service = new AgentService(null, null, db);
    service.setMcpService(new McpService(db, new McpClientManager()));

    const sessionId = await service.createSession(
      "org_test",
      "web",
      "profile_default"
    );

    const sessionKey = `org_test:${sessionId}`;

    const mcpTools = async () => {
      await service.sessions.get(sessionId, "org_test", { forNewTurn: true });

      return JSON.stringify(await listToolsFor(sessionKey)).match(
        /mobbin__\w+/g
      );
    };

    try {
      expect(await mcpTools()).toBeNull();

      await service.profiles.assignMcpServer("org_test", "profile_default", {
        serverId: "mcp_mobbin",
      });
      expect(await mcpTools()).toEqual(["mobbin__search_screens"]);

      await service.profiles.unassignMcpServer(
        "org_test",
        "profile_default",
        "mcp_mobbin"
      );
      expect(await mcpTools()).toBeNull();
    } finally {
      acpMcpTools.clearAcpToolAccess(sessionKey);
    }
  });

  test("a settings read keeps the tools a running chat already set", async () => {
    const { service, sessionId, sessionKey } = await chatOnAcpProfile();
    acpMcpTools.setAcpToolAccess(sessionKey, [tool("chat_tool")], {});

    try {
      await service.getAcpSessionSettings(sessionId, "org_test");

      expect(await toolNamesFor(sessionKey)).toEqual(["chat_tool"]);
    } finally {
      stopAcpSession(sessionKey);
      acpMcpTools.clearAcpToolAccess(sessionKey);
    }
  });
});
