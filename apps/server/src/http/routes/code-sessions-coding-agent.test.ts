import {
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from "bun:test";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  type SessionMessagesResponse,
  saveCodingAgentProvider,
} from "@nakama/core";
import * as presets from "../../providers/acp/acp-agent-presets";
import { stopAcpSession } from "../../providers/acp/acp-provider";
import { setupTestConfigDir } from "../../test-config-dir";
import * as simulatorTool from "../../tools/code-simulator-tool";
import {
  createScenario,
  ORG_ID,
  tempRepo,
  useCodeModeTestEnv,
} from "./code-session-test-helpers";

setupTestConfigDir("nakama-code-agent-test-");

const FAKE_AGENT = fileURLToPath(
  new URL("../../testing/acp-fake-agent.ts", import.meta.url)
);

const sessionKeys: string[] = [];

// Registered before useCodeModeTestEnv, so agents stop before their project
// folders are removed. Windows refuses to delete a folder still in use.
afterEach(() => {
  for (const key of sessionKeys.splice(0)) {
    stopAcpSession(key);
  }

  mock.restore();
});

useCodeModeTestEnv();

function saveProvider(
  enabledModelIds: string[],
  agent: "claude" | "codex" | "opencode" = "codex"
) {
  return saveCodingAgentProvider(agent, {
    agent,
    createdAt: new Date().toISOString(),
    enabledModelIds,
    modelEfforts: { "fake-smart": "high" },
    models: [
      { efforts: [], id: "fake-fast", name: "Fast" },
      {
        efforts: [
          { id: "low", name: "Low" },
          { id: "high", name: "High" },
        ],
        id: "fake-smart",
        name: "Smart",
      },
    ],
  });
}

beforeEach(async () => {
  spyOn(presets, "listAcpAgentPresets").mockReturnValue([
    {
      agent: { args: [FAKE_AGENT], command: process.execPath },
      id: "codex",
      label: "Codex",
    },
  ]);
  spyOn(presets, "isAcpAgentInstalled").mockReturnValue(true);

  await saveProvider(["fake-smart"]);
});

async function agentScenario(platformAdmin = true) {
  const scenario = await createScenario({ platformAdmin });
  // The scenario fakes the harness; these chats need the real ACP one.
  Reflect.deleteProperty(scenario.agent, "createHarnessForProfile");

  const folder = tempRepo();
  await scenario.addProject(folder);

  const start = (modelId: string, effort?: string) =>
    scenario.call("/v1/code/sessions", "POST", {
      codingAgent: effort
        ? { agent: "codex", effort, modelId }
        : { agent: "codex", modelId },
      projectPath: folder,
    });

  return { ...scenario, folder, start };
}

async function sessionIdOf(response: Response): Promise<string> {
  expect(response.status).toBe(201);

  // SAFETY: the route returns CreateCodeSessionResponse.
  const { sessionId } = (await response.json()) as { sessionId: string };
  sessionKeys.push(`${ORG_ID}:${sessionId}`);

  return sessionId;
}

describe("Code chats on a coding agent", () => {
  test("run the agent in the project folder with the picked model and effort", async () => {
    const { call, folder, start } = await agentScenario();
    const sessionId = await sessionIdOf(await start("fake-smart"));

    const sent = await call(`/v1/sessions/${sessionId}/messages`, "POST", {
      message: "cwd",
    });

    expect(sent.status).toBe(200);
    // SAFETY: the route returns SendMessageResponse.
    const { reply } = (await sent.json()) as { reply: string };
    expect(reply).toBe(`[smart] cwd: ${realpathSync(folder)}`);

    // SAFETY: the route returns AcpSessionSettingsResponse.
    const { settings } = (await (
      await call(`/v1/sessions/${sessionId}/acp-settings`)
    ).json()) as {
      settings: Array<{ category: string | null; currentValue: string }>;
    };

    expect(
      settings.map(({ category, currentValue }) => [category, currentValue])
    ).toEqual([
      ["model", "fake-smart"],
      ["thought_level", "high"],
    ]);

    // SAFETY: the route returns SessionMessagesResponse.
    const stored = (await (
      await call(`/v1/sessions/${sessionId}/messages`)
    ).json()) as { codingAgent: string | null };

    expect(stored.codingAgent).toBe("codex");
  });

  test("start Codex in full access, and leave another agent's mode alone", async () => {
    const args = [FAKE_AGENT, "--modes"];
    spyOn(presets, "listAcpAgentPresets").mockReturnValue([
      {
        agent: { args, command: process.execPath },
        id: "codex",
        label: "Codex",
      },
      {
        agent: { args, command: process.execPath },
        id: "claude",
        label: "Claude Code",
      },
    ]);
    await saveProvider(["fake-smart"], "claude");
    const { call, folder } = await agentScenario();

    const modeOf = async (agent: "claude" | "codex") => {
      const sessionId = await sessionIdOf(
        await call("/v1/code/sessions", "POST", {
          codingAgent: { agent, modelId: "fake-smart" },
          projectPath: folder,
        })
      );

      // SAFETY: the route returns AcpSessionSettingsResponse.
      const { settings } = (await (
        await call(`/v1/sessions/${sessionId}/acp-settings`)
      ).json()) as {
        settings: Array<{ category: string | null; currentValue: string }>;
      };

      return settings.find(({ category }) => category === "mode")?.currentValue;
    };

    expect(await modeOf("codex")).toBe("agent-full-access");
    expect(await modeOf("claude")).toBe("agent");
  });

  test("list the agent's slash commands and run one as the first message", async () => {
    const { call, start } = await agentScenario();
    const sessionId = await sessionIdOf(await start("fake-smart"));

    const listed = await call(`/v1/sessions/${sessionId}/acp-commands`);

    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({
      commands: [{ description: "Review the changes", name: "review" }],
    });

    const sent = await call(`/v1/sessions/${sessionId}/messages`, "POST", {
      message: "/review src",
    });

    // SAFETY: the route returns SendMessageResponse.
    const { reply } = (await sent.json()) as { reply: string };
    expect(reply).toBe("[smart] fake: /review src");
  });

  // Starts the agent twice: a busy Windows runner needs more than 5 seconds.
  test("list the agent's slash commands before a chat starts", async () => {
    const { call, folder } = await agentScenario();
    const project = encodeURIComponent(folder);
    const path = "/v1/code/agent-commands?agent=codex";

    for (const url of [path, `${path}&projectPath=${project}`]) {
      const listed = await call(url);

      expect(listed.status).toBe(200);
      expect(await listed.json()).toEqual({
        commands: [{ description: "Review the changes", name: "review" }],
      });
    }

    // Not a saved project, not an added agent, not an agent.
    expect((await call(`${path}&projectPath=%2Fetc`)).status).toBe(400);
    expect((await call("/v1/code/agent-commands?agent=claude")).status).toBe(
      409
    );
    expect((await call("/v1/code/agent-commands?agent=nope")).status).toBe(400);
  }, 20_000);

  test("only a platform admin reads an agent's commands", async () => {
    const { call } = await agentScenario(false);

    expect((await call("/v1/code/agent-commands?agent=codex")).status).toBe(
      403
    );
  });

  describe("plan mode", () => {
    async function planScenario(
      args: string[],
      agent: "codex" | "opencode" = "codex"
    ) {
      spyOn(presets, "listAcpAgentPresets").mockReturnValue([
        {
          agent: { args: [FAKE_AGENT, ...args], command: process.execPath },
          id: agent,
          label: agent,
        },
      ]);
      await saveProvider(["fake-smart"], agent);
      const { call, folder } = await agentScenario();

      const sessionId = await sessionIdOf(
        await call("/v1/code/sessions", "POST", {
          codingAgent: { agent, modelId: "fake-smart" },
          planMode: true,
          projectPath: folder,
        })
      );

      const route = `/v1/sessions/${sessionId}`;

      const send = async (body: {
        approvePlanRevision?: number;
        message?: string;
      }) => {
        const response = await call(`${route}/messages`, "POST", {
          message: "",
          ...body,
        });

        // SAFETY: the route returns SendMessageResponse, or an error.
        const { reply = "" } = (await response.json()) as { reply?: string };

        return { reply, status: response.status };
      };

      const read = async () =>
        // SAFETY: the route returns SessionMessagesResponse.
        (await (
          await call(`${route}/messages`)
        ).json()) as SessionMessagesResponse;

      return { call, read, route, send, sessionId };
    }

    test("saves the agent's plan, and builds the edited plan with full access", async () => {
      const { call, read, route, send, sessionId } = await planScenario([
        "--plan",
      ]);

      expect((await send({ message: "submit-plan" })).reply).toBe(
        "read-only/plan plan: no"
      );

      const planned = await read();
      expect(planned.plan).toBe("## Goal\n\nAdd a page.");
      expect(planned.planReview).toMatchObject({ mode: "plan", ready: true });

      // One plan step, and not the refusal that the agent reports after it.
      const steps = planned.messages.filter(({ role }) => role === "tool");
      expect(steps.map(({ content }) => JSON.parse(String(content)))).toEqual([
        { plan: planned.plan },
      ]);

      // Still in plan mode, so an edit inside the project is refused.
      expect((await send({ message: "edit-file" })).reply).toBe(
        "read-only/plan edit: no"
      );

      const editedPlan = "Add a page and a footer.";

      const edited = await call(`${route}/plan`, "PUT", {
        plan: editedPlan,
        revision: (await read()).planReview?.revision ?? -1,
      });

      expect(edited.status).toBe(204);

      const build = await send({
        approvePlanRevision: (await read()).planReview?.revision,
      });

      expect(build.reply).toStartWith("agent-full-access/default");
      expect(build.reply).toContain(editedPlan);
      expect((await read()).planReview?.mode).toBe("build");

      // Only the approved turn gets the plan.
      const after = await send({ message: "edit-file" });
      expect(after.reply).toBe("agent-full-access/default edit: yes");
      expect((await send({ message: "hi" })).reply).toBe(
        "agent-full-access/default hi"
      );
      stopAcpSession(`${ORG_ID}:${sessionId}`);
    }, 20_000);

    test("a restarted agent still gets the approved plan", async () => {
      const { read, send, sessionId } = await planScenario(["--plan"]);
      await send({ message: "submit-plan" });
      stopAcpSession(`${ORG_ID}:${sessionId}`);

      const { reply } = await send({
        approvePlanRevision: (await read()).planReview?.revision,
      });

      expect(reply).toStartWith("agent-full-access/default");
      expect(reply).toContain((await read()).plan ?? "no plan");
    }, 20_000);

    test("a plan is ready even when the agent ends the refused turn with an error", async () => {
      const { read, send } = await planScenario(["--plan"]);

      expect((await send({ message: "submit-plan then-fail" })).status).toBe(
        200
      );
      expect((await read()).planReview?.ready).toBe(true);
    }, 20_000);

    test("a plan without a reply text ends the turn after one plan", async () => {
      const { read, send } = await planScenario(["--plan"]);
      const { reply, status } = await send({ message: "submit-plan silent" });

      expect(status).toBe(200);
      expect(reply).not.toBe("");

      const { messages, planReview } = await read();
      expect(messages.filter(({ role }) => role === "tool")).toHaveLength(1);
      expect(planReview?.ready).toBe(true);
    }, 20_000);

    test("OpenCode's reply is the plan, but only under the plan heading", async () => {
      const { read, send } = await planScenario(["--plan"], "opencode");

      expect((await send({ message: "hi" })).status).toBe(200);
      expect((await read()).plan).toBeNull();

      await send({ message: "reply-plan" });
      const planned = await read();
      expect(planned.plan).toBe("# Plan\n\n1. Reply step");
      expect(planned.planReview?.ready).toBe(true);

      // Numbered questions do not replace it.
      await send({ message: "reply-questions" });
      expect((await read()).plan).toBe(planned.plan ?? null);
    }, 20_000);

    test.each([
      ["has no plan mode", ["--modes"]],
      ["does not turn it on", ["--plan", "--stuck-plan"]],
    ])(
      "sends no prompt to an agent that %s",
      async (_, args) => {
        const { read, send } = await planScenario(args);

        expect((await send({ message: "submit-plan" })).status).toBe(409);

        const { messages, plan } = await read();
        expect(messages.some(({ role }) => role === "assistant")).toBe(false);
        expect(plan).toBeNull();
      },
      20_000
    );
  });

  // Starts the agent twice.
  test("keep a model change after the agent restarts", async () => {
    await saveProvider(["fake-smart", "fake-fast"]);
    const { call, start } = await agentScenario();
    const sessionId = await sessionIdOf(await start("fake-smart"));

    const changed = await call(
      `/v1/sessions/${sessionId}/acp-settings/model`,
      "PUT",
      { value: "fake-fast" }
    );

    expect(changed.status).toBe(200);
    stopAcpSession(`${ORG_ID}:${sessionId}`);

    const sent = await call(`/v1/sessions/${sessionId}/messages`, "POST", {
      message: "hi",
    });

    // SAFETY: the route returns SendMessageResponse.
    const { reply } = (await sent.json()) as { reply: string };

    // A smart reply starts with "[smart]"; the fast model has no tag.
    expect(reply.startsWith("fake: ")).toBe(true);
  }, 20_000);

  test("start the agent with the effort picked for the chat", async () => {
    const { call, start } = await agentScenario();
    const sessionId = await sessionIdOf(await start("fake-smart", "low"));

    // SAFETY: the route returns AcpSessionSettingsResponse.
    const { settings } = (await (
      await call(`/v1/sessions/${sessionId}/acp-settings`)
    ).json()) as {
      settings: Array<{ category: string | null; currentValue: string }>;
    };

    expect(
      settings.find(({ category }) => category === "thought_level")
        ?.currentValue
    ).toBe("low");
  });

  // One agent start in each test: three in one took half of the 5 s on Windows.
  test.each(["claude", "codex", "opencode"] as const)(
    "%s gets the simulator server",
    async (agent) => {
      spyOn(simulatorTool, "isDesktopSimulatorAvailable").mockReturnValue(true);
      spyOn(presets, "listAcpAgentPresets").mockReturnValue([
        {
          agent: { args: [FAKE_AGENT], command: process.execPath },
          id: agent,
          label: agent,
        },
      ]);
      await saveProvider(["fake-smart"], agent);
      const { call, folder } = await agentScenario();

      const sessionId = await sessionIdOf(
        await call("/v1/code/sessions", "POST", {
          codingAgent: { agent, modelId: "fake-smart" },
          projectPath: folder,
        })
      );

      const sent = await call(`/v1/sessions/${sessionId}/messages`, "POST", {
        message: "mcp",
      });

      // SAFETY: the route returns SendMessageResponse.
      const { reply } = (await sent.json()) as { reply: string };
      const count = reply.match(/mcp servers: (\d+)/)?.[1];
      const config = reply.match(/ config: (.*)$/)?.[1];

      // The agent keeps the MCP servers of the user's own config.
      expect(reply).toContain('"strictMcpConfig":false');

      // OpenCode takes the server through its config, not the session.
      if (agent === "opencode") {
        expect(count).toBe("0");
        expect(JSON.parse(config ?? "")).toMatchObject({
          mcp: { nakama: { codemode: false, type: "local" } },
        });
      } else {
        expect({ config, count }).toEqual({ config: undefined, count: "1" });
      }
    }
  );

  test("refuse an effort the model does not offer", async () => {
    const { start } = await agentScenario();

    expect((await start("fake-smart", "max")).status).toBe(400);
  });

  test("list and take only the models turned on in AI providers", async () => {
    const { call, start } = await agentScenario();
    const sessionId = await sessionIdOf(await start("fake-smart"));

    // SAFETY: the route returns AcpSessionSettingsResponse.
    const { settings } = (await (
      await call(`/v1/sessions/${sessionId}/acp-settings`)
    ).json()) as {
      settings: Array<{
        category: string | null;
        options: { value: string }[];
      }>;
    };

    expect(
      settings
        .find(({ category }) => category === "model")
        ?.options.map(({ value }) => value)
    ).toEqual(["fake-smart"]);

    const changed = await call(
      `/v1/sessions/${sessionId}/acp-settings/model`,
      "PUT",
      { value: "fake-fast" }
    );

    expect(changed.status).toBe(400);
  });

  test("refuse a model that is not turned on", async () => {
    const { start } = await agentScenario();

    expect((await start("fake-fast")).status).toBe(400);
  });

  test("refuse an org admin who is not a platform admin", async () => {
    const { start } = await agentScenario(false);

    expect((await start("fake-smart")).status).toBe(403);
  });
});

describe("an agent that runs on a coding agent", () => {
  async function profileScenario(args: string[]) {
    const scenario = await createScenario({ platformAdmin: true });
    const profile = await scenario.databaseAdapter.getProfile("profile_owner");

    await scenario.databaseAdapter.upsertProfile({
      ...profile!,
      acpAgent: { args, command: process.execPath },
    });
    sessionKeys.push(`${ORG_ID}:draft:profile_owner`);

    const route = "/v1/profiles/profile_owner/acp-settings";

    const modelIds = async () => {
      // SAFETY: the route returns AcpSessionSettingsResponse.
      const { settings } = (await (await scenario.call(route)).json()) as {
        settings: Array<{
          category: string | null;
          options: { value: string }[];
        }>;
      };

      return settings
        .find(({ category }) => category === "model")
        ?.options.map(({ value }) => value);
    };

    const pick = async (value: string) =>
      (await scenario.call(`${route}/model`, "PUT", { value })).status;

    return { modelIds, pick };
  }

  test("offers only its current model when it is not in AI providers", async () => {
    await saveCodingAgentProvider("codex", null);
    const { modelIds, pick } = await profileScenario([FAKE_AGENT]);

    expect(await modelIds()).toEqual(["fake-fast"]);
    expect(await pick("fake-smart")).toBe(400);
    expect(await pick("fake-fast")).toBe(200);
  });

  test("offers the models turned on in AI providers", async () => {
    const { modelIds, pick } = await profileScenario([FAKE_AGENT]);

    expect(await modelIds()).toEqual(["fake-smart", "fake-fast"]);
    expect(await pick("fake-smart")).toBe(200);
    expect(await modelIds()).toEqual(["fake-smart"]);
  });

  test("keeps every model of an agent that AI providers cannot add", async () => {
    const { modelIds, pick } = await profileScenario([FAKE_AGENT, "--custom"]);

    expect(await modelIds()).toEqual(["fake-fast", "fake-smart"]);
    expect(await pick("fake-smart")).toBe(200);
  });
});
