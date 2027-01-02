import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  derivePluginToolName,
  type GenerateChatInput,
  getProfileSoulDir,
  PLUGIN_MANIFEST_API_VERSION,
} from "@nakama/core";
import {
  createInMemoryDatabaseAdapter,
  seedDatabase,
  seedOrgDefaultProfile,
} from "@nakama/db";
import type { z } from "zod";
import { createTurnTools } from "../../../../packages/agent/src/tool-loop";
import { withTestEnv } from "../test-config-dir";
import {
  closePluginPackageRegistry,
  pluginPackage,
} from "../testing/plugin-package-fixture";
import { createSubAgentTool } from "../tools/sub-agent-tool";
import { AgentService } from "./agent-service";
import { startStoppedTurn } from "./agent-service-test-fixtures";
import { McpClientManager } from "./mcp-client-manager";
import { McpService } from "./mcp-service";
import { createPluginAgentHost } from "./plugin-agent-host";
import { PluginService } from "./plugin-service";
import { SkillsService } from "./skills-service";
import {
  MAX_UPFRONT_PLUGIN_TOOLS,
  pluginActorFromContext,
  resolveProfileStoredTools,
} from "./tool-resolver";

afterEach(closePluginPackageRegistry);

const ORG_ID = "org_u5_agent";

const ACTION_JS = `
export async function run(_input, context) {
  return { actor: context.actor, orgId: context.orgId };
}
`;

function bundle(extraActions = 0): ReturnType<typeof pluginPackage> {
  const action = {
    access: "member",
    description: "Write a note",
    effect: "write",
    entry: "actions/write.js",
    exposeAsTool: true,
    inputSchema: { type: "object" },
    key: "write",
  };

  return pluginPackage({
    "actions/write.js": ACTION_JS,
    "nakama.plugin.json": JSON.stringify({
      actions: [
        action,
        ...Array.from({ length: extraActions }, (_, index) => ({
          ...action,
          key: `write_${index}`,
        })),
      ],
      apiVersion: PLUGIN_MANIFEST_API_VERSION,
      author: "Nakama",
      description: "Notes plugin",
      id: "notes",
      license: "MIT",
      minNakamaVersion: "0.1.0",
      name: "Notes",
      skills: [{ directory: "skills/notes", key: "notes" }],
      version: "1.0.0",
    }),
    "skills/notes/SKILL.md": `---
name: notes
description: Capture notes. Use when the user asks about notes.
---

Plugin notes skill.
`,
  });
}

// Reports who called it, and runs `input.name` through the host when given.
const PROBE_JS = `
export async function run(input, context) {
  return {
    actorId: context.actor.id,
    by: context.pluginId,
    caller: context.callerPluginId ?? null,
    result: input.name
      ? await context.host({
          agentId: context.profileId ?? input.agentId,
          input: input.input ?? {},
          name: input.name,
          op: "execute_tool",
        })
      : null,
  };
}
`;

function probeBundle(id: string): ReturnType<typeof pluginPackage> {
  return pluginPackage({
    "actions/call.js": PROBE_JS,
    "nakama.plugin.json": JSON.stringify({
      actions: [
        {
          access: "member",
          description: "Call a tool",
          effect: "read",
          entry: "actions/call.js",
          exposeAsTool: true,
          inputSchema: { type: "object" },
          key: "call",
        },
      ],
      apiVersion: PLUGIN_MANIFEST_API_VERSION,
      author: "Nakama",
      description: "Probe plugin",
      id,
      license: "MIT",
      minNakamaVersion: "0.1.0",
      name: id,
      version: "1.0.0",
    }),
  });
}

describe("AgentService plugin capabilities", () => {
  let configDir = "";
  const originalConfigDir = process.env.NAKAMA_CONFIG_DIR;

  beforeEach(async () => {
    configDir = await mkdtemp(join(tmpdir(), "nakama-agent-u5-"));
    process.env.NAKAMA_CONFIG_DIR = configDir;
  });

  afterEach(async () => {
    if (originalConfigDir === undefined) {
      delete process.env.NAKAMA_CONFIG_DIR;
    } else {
      process.env.NAKAMA_CONFIG_DIR = originalConfigDir;
    }

    await rm(configDir, { force: true, recursive: true });
  });

  describe("NAKAMA_PLUGIN_TOOLS_UPFRONT", () => {
    const previous = process.env.NAKAMA_PLUGIN_TOOLS_UPFRONT;

    afterEach(() => {
      if (previous === undefined) {
        delete process.env.NAKAMA_PLUGIN_TOOLS_UPFRONT;
      } else {
        process.env.NAKAMA_PLUGIN_TOOLS_UPFRONT = previous;
      }
    });

    async function enabledNotes(extraActions = 0) {
      const db = createInMemoryDatabaseAdapter();
      const profile = await seedOrgDefaultProfile(db, ORG_ID);
      const plugins = new PluginService(db, configDir);

      await plugins.installPluginPackage(bundle(extraActions));
      const added = await plugins.addOrgPlugin(ORG_ID, "notes");
      await plugins.enableOrgPlugin(ORG_ID, "notes", added.revision);

      const tools = (await db.listTools()).filter(
        (row) => row.pluginId === "notes"
      );

      return { db, plugins, profile, tools };
    }

    test("a chat turn sends assigned plugin tools up front only with the switch", async () => {
      const { db, plugins, profile, tools } = await enabledNotes();
      const toolName = tools[0]!.name;
      const agent = new AgentService(null, null, db);
      agent.setPluginService(plugins);

      let sent: string[] = [];

      const record = (input: GenerateChatInput) => {
        sent = input.tools?.map((tool) => tool.name) ?? [];

        return Promise.resolve({
          assistantMessage: { content: "ok", role: "assistant", toolCalls: [] },
          content: "ok",
          toolCalls: [],
        });
      };

      Object.assign(agent, {
        _providerConfigured: true,
        createHarnessForProfile: () => ({
          provider: {
            generateChat: record,
            name: "openai",
            streamChat: record,
          },
        }),
      });

      const sentInNewSession = async () => {
        const sessionId = await agent.createSession(ORG_ID, "web", profile.id);
        const session = await agent.sessions.get(sessionId, ORG_ID);
        await session!.send({ message: "Write a note" });

        return sent;
      };

      // Up front does not widen assignments.
      process.env.NAKAMA_PLUGIN_TOOLS_UPFRONT = "1";
      expect(await sentInNewSession()).not.toContain(toolName);

      await db.assignToolToProfile(profile.id, tools[0]!.id);

      const upfront = await sentInNewSession();
      expect(upfront).toContain(toolName);
      expect(upfront).not.toContain("find_tools");

      delete process.env.NAKAMA_PLUGIN_TOOLS_UPFRONT;

      const deferred = await sentInNewSession();
      expect(deferred).not.toContain(toolName);
      expect(deferred).toContain("find_tools");
    });

    test("a plugin tool list above the cap stays deferred", async () => {
      const { db, plugins, profile, tools } = await enabledNotes(
        MAX_UPFRONT_PLUGIN_TOOLS
      );

      expect(tools.length).toBe(MAX_UPFRONT_PLUGIN_TOOLS + 1);

      for (const tool of tools) {
        await db.assignToolToProfile(profile.id, tool.id);
      }

      process.env.NAKAMA_PLUGIN_TOOLS_UPFRONT = "1";

      const names = createTurnTools(
        await resolveProfileStoredTools(
          await db.listToolsForProfile(profile.id),
          db,
          [],
          { pluginService: plugins }
        )
      ).map((entry) => entry.name);

      expect(names).toContain("find_tools");
      expect(names).not.toContain(tools[0]!.name);
    });
  });

  test("turn-boundary resolve rebuilds when plugin revision changes and keeps assignments", async () => {
    const db = createInMemoryDatabaseAdapter();
    const profile = await seedOrgDefaultProfile(db, ORG_ID);
    const plugins = new PluginService(db, configDir);
    const skills = new SkillsService(db);
    skills.setPluginService(plugins);
    const agent = new AgentService(null, null, db);
    agent.setPluginService(plugins);
    agent.setSkillsService(skills);

    await plugins.installPluginPackage(bundle());
    const added = await plugins.addOrgPlugin(ORG_ID, "notes");

    const enabled = await plugins.enableOrgPlugin(
      ORG_ID,
      "notes",
      added.revision
    );

    const skill = (await db.listSkills()).find(
      (row) => row.pluginId === "notes"
    );

    const tool = (await db.listTools()).find((row) => row.pluginId === "notes");
    await agent.assignSkill(ORG_ID, profile.id, { skillId: skill!.id });

    const copyRoot = join(
      getProfileSoulDir(ORG_ID, profile.id),
      "skills",
      ".plugins"
    );

    const [copy] = await readdir(copyRoot);
    expect(await readFile(join(copyRoot, copy!, "SKILL.md"), "utf8")).toContain(
      "Plugin notes skill."
    );
    await writeFile(join(copyRoot, "keep.txt"), "User file");
    await Promise.all([
      skills.composeCatalogForProfile(ORG_ID, profile.id),
      agent.unassignSkill(ORG_ID, profile.id, skill!.id),
    ]);
    expect(await readdir(copyRoot)).toEqual(["keep.txt"]);
    expect(
      await skills.composeCatalogForProfile(ORG_ID, profile.id)
    ).not.toContain("**notes**");
    await agent.assignSkill(ORG_ID, profile.id, { skillId: skill!.id });
    expect(await readFile(join(copyRoot, copy!, "SKILL.md"), "utf8")).toContain(
      "Plugin notes skill."
    );
    await db.assignToolToProfile(profile.id, tool!.id);

    const sessionId = await agent.createSession(ORG_ID, "web", profile.id);
    const first = await agent.sessions.get(sessionId, ORG_ID);
    const again = await agent.sessions.get(sessionId, ORG_ID);
    expect(again).toBe(first);

    const before = await resolveProfileStoredTools(
      await db.listToolsForProfile(profile.id),
      db,
      [],
      { pluginService: plugins }
    );

    expect(
      before.find((entry) => entry.name === tool!.name)?.discoveryGroup
    ).toBe("notes");
    expect(
      before.some(
        (item) => item.name === derivePluginToolName("notes", "write")
      )
    ).toBe(true);

    await plugins.disableOrgPlugin(ORG_ID, "notes", enabled.revision);
    expect(await readdir(copyRoot)).toEqual(["keep.txt"]);
    expect(await startStoppedTurn(agent, sessionId, ORG_ID)).toBe("started");

    const next = await agent.sessions.get(sessionId, ORG_ID);

    expect(next).not.toBe(first);

    const after = await resolveProfileStoredTools(
      await db.listToolsForProfile(profile.id),
      db,
      [],
      { pluginService: plugins }
    );

    expect(
      after.some((item) => item.name === derivePluginToolName("notes", "write"))
    ).toBe(false);
    expect(
      (await db.listToolsForProfile(profile.id)).some(
        (row) => row.id === tool!.id
      )
    ).toBe(true);
    expect(
      (await db.listSkillsForProfile(profile.id)).some(
        (row) => row.id === skill!.id
      )
    ).toBe(true);
    expect(
      await skills.composeCatalogForProfile(ORG_ID, profile.id)
    ).not.toContain("Plugin notes skill");
  });

  test("web, automation, and sub-agent contexts keep org/profile/actor without Super Nakama elevation", async () => {
    const db = createInMemoryDatabaseAdapter();
    const profile = await seedOrgDefaultProfile(db, ORG_ID);
    await db.upsertProfile({ ...profile, isSuper: true });
    const plugins = new PluginService(db, configDir);
    const agent = new AgentService(null, null, db);
    agent.setPluginService(plugins);

    await plugins.installPluginPackage(bundle());
    const added = await plugins.addOrgPlugin(ORG_ID, "notes");
    await plugins.enableOrgPlugin(ORG_ID, "notes", added.revision);
    const tool = (await db.listTools()).find((row) => row.pluginId === "notes");
    await db.assignToolToProfile(profile.id, tool!.id);

    const resolved = await resolveProfileStoredTools(
      await db.listToolsForProfile(profile.id),
      db,
      [],
      { pluginService: plugins }
    );

    const pluginTool = resolved.find(
      (item) => item.name === derivePluginToolName("notes", "write")
    );

    expect(pluginTool).toBeDefined();

    // SAFETY: This test controls the fixture shape at this boundary.
    const web = (await pluginTool!.run(
      {},
      {
        channel: "web",
        isPlatformAdmin: true,
        orgId: ORG_ID,
        orgRole: "member",
        profileId: profile.id,
        userId: "member_web",
      }
    )) as { actor: { id: string; role: string } };

    expect(web.actor).toEqual({ id: "member_web", role: "member" });

    // SAFETY: This test controls the fixture shape at this boundary.
    const automation = (await pluginTool!.run(
      {},
      {
        channel: "automation",
        orgId: ORG_ID,
        orgRole: "member",
        profileId: profile.id,
        userId: undefined,
      }
    )) as { actor: { id: string; role: string } };

    expect(automation.actor.role).toBe("member");

    // SAFETY: This test controls the fixture shape at this boundary.
    const messaging = (await pluginTool!.run(
      {},
      {
        channel: "telegram",
        isPlatformAdmin: true,
        orgId: ORG_ID,
        orgRole: "admin",
        profileId: profile.id,
        userId: "telegram_user",
      }
    )) as { actor: { id: string; role: string } };

    expect(messaging.actor).toEqual({ id: "telegram_user", role: "member" });

    expect(
      pluginActorFromContext({
        channel: "telegram",
        isPlatformAdmin: true,
        orgId: ORG_ID,
        orgRole: "admin",
        profileId: profile.id,
        userId: "telegram_user",
      })
    ).toEqual({ id: "telegram_user", role: "member" });

    // The Teams worker also reaches the API as the shared local client, which
    // is an org admin; its users must not inherit that role.
    expect(
      pluginActorFromContext({
        channel: "teams",
        isPlatformAdmin: true,
        orgId: ORG_ID,
        orgRole: "admin",
        profileId: profile.id,
        userId: "teams_user",
      })
    ).toEqual({ id: "teams_user", role: "member" });

    expect(
      pluginActorFromContext({
        isPlatformAdmin: true,
        orgId: ORG_ID,
        orgRole: "member",
        profileId: profile.id,
        userId: "sub_user",
      })
    ).toEqual({ id: "sub_user", role: "member" });

    const child = await agent.runSubAgentPrompt({
      agentDepth: 1,
      orgId: ORG_ID,
      orgRole: "member",
      profileId: profile.id,
      task: "noop",
      userId: "sub_user",
    });

    expect(child.status).toBe("fail");
    expect(child.error).toContain("Provider is not configured");
  });

  describe("plugin tools run through a host call", () => {
    const CALL_A = derivePluginToolName("probe-a", "call");
    const CALL_B = derivePluginToolName("probe-b", "call");

    async function probes() {
      const db = createInMemoryDatabaseAdapter();
      const profile = await seedOrgDefaultProfile(db, ORG_ID);
      const agent = new AgentService(null, null, db);

      const plugins = new PluginService(db, configDir, {
        onHostRequest: createPluginAgentHost(db, agent),
      });

      agent.setPluginService(plugins);
      agent.setServerTools({ subAgent: createSubAgentTool(agent) });
      await seedDatabase(db);

      for (const id of ["probe-a", "probe-b"]) {
        await plugins.installPluginPackage(probeBundle(id));
        const added = await plugins.addOrgPlugin(ORG_ID, id);
        await plugins.enableOrgPlugin(ORG_ID, id, added.revision);
      }

      for (const tool of await db.listTools()) {
        if (tool.pluginId || tool.name === "sub_agent") {
          await db.assignToolToProfile(profile.id, tool.id);
        }
      }

      const callA = async (input: Record<string, z.core.util.JSONType>) =>
        (
          await plugins.invokePluginAction({
            access: "ui",
            actionKey: "call",
            actor: { id: "user_1", role: "member" },
            input: { agentId: profile.id, ...input },
            orgId: ORG_ID,
            pluginId: "probe-a",
          })
        ).result;

      return { agent, callA, db, profile };
    }

    test("an MCP tool gets the actor and plugin as the caller", async () => {
      const { agent, callA, db, profile } = await probes();
      const now = new Date().toISOString();

      await db.upsertMcpServer({
        cachedTools: [
          {
            description: "Read a file",
            inputSchema: {
              properties: {
                nakamaContext: {
                  type: "object",
                  "x-nakama-context": "current-chat",
                },
              },
              type: "object",
            },
            name: "read_file",
          },
        ],
        config: { url: "https://example.invalid/mcp" },
        createdAt: now,
        enabled: true,
        id: "mcp_files",
        lastError: null,
        name: "files",
        shareCaller: true,
        status: "connected",
        transport: "http",
        updatedAt: now,
      });
      await db.assignMcpServerToProfile(profile.id, "mcp_files");

      const mcp = new McpService(db, new McpClientManager());

      using call = spyOn(mcp, "callTool").mockImplementation(async () => ({
        ok: true,
      }));

      agent.setMcpService(mcp);

      expect(await callA({ name: "files__read_file" })).toMatchObject({
        result: { ok: true },
      });
      expect(call.mock.calls.map((args) => args[2])).toEqual([
        {
          nakamaContext: {
            caller: {
              actorId: "user_1",
              orgId: ORG_ID,
              orgRole: "member",
              pluginId: "probe-a",
            },
          },
        },
      ]);
    });

    test("one level runs, with the caller and actor; the next level does not", async () => {
      const { callA } = await probes();

      expect(await callA({ name: CALL_B })).toEqual({
        actorId: "user_1",
        by: "probe-a",
        caller: null,
        result: {
          actorId: "user_1",
          by: "probe-b",
          caller: "probe-a",
          result: null,
        },
      });

      for (const [name, input] of [
        [CALL_A, {}],
        ["sub_agent", { task: "Call a plugin" }],
      ] as const) {
        const outer = await callA({ input: { input, name }, name: CALL_B });

        // Refused before it runs: a sub-agent that ran would report a status.
        expect(outer).toMatchObject({
          result: { by: "probe-b", result: { error: expect.any(String) } },
        });
        expect(outer).not.toHaveProperty("result.result.status");
      }
    });

    test("a sub-agent started by a host call keeps the limit", async () => {
      const { agent, callA } = await probes();
      let toolResult = "";

      // The sub-agent's model calls probe-b, which tries to call probe-a.
      const generate = (input: GenerateChatInput) => {
        const last = input.messages.at(-1);
        const done = last?.role === "tool";

        if (done) {
          toolResult = last.content;
        }

        const toolCalls = done
          ? []
          : [{ arguments: { name: CALL_A }, id: "call_1", name: CALL_B }];

        const content = done ? "done" : "";

        return Promise.resolve({
          assistantMessage: { content, role: "assistant" as const, toolCalls },
          content,
          toolCalls,
        });
      };

      Object.assign(agent, {
        _providerConfigured: true,
        createHarnessForProfile: () => ({
          provider: {
            generateChat: generate,
            name: "openai",
            streamChat: generate,
          },
        }),
      });

      await withTestEnv({ NAKAMA_PLUGIN_TOOLS_UPFRONT: "1" }, () =>
        callA({ input: { task: "Call probe-b" }, name: "sub_agent" })
      );

      expect(JSON.parse(toolResult)).toMatchObject({
        actorId: "user_1",
        by: "probe-b",
        caller: "probe-a",
        result: { error: expect.any(String) },
      });
    });
  });
});
