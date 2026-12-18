import { describe, expect, test } from "bun:test";
import {
  type CodingAgentId,
  getProfileSoulDir,
  saveCodingAgentProvider,
} from "@nakama/core";
import { z } from "zod";
import { waitForExit } from "../../services/coding-agent-test-fixtures";
import { setupTestConfigDir } from "../../test-config-dir";
import {
  codingAgentScenario,
  createdSession,
  FAKE_AGENT,
  isModelRead,
  isRunning,
  logEntries,
  ORG_ID,
  pidOf,
  sessionsIn,
  startsIn,
  useCodingAgentTestEnv,
} from "./code-session-test-helpers";

setupTestConfigDir("nakama-code-acp-sessions-test-");

useCodingAgentTestEnv();

const FAKE_MODELS = [
  {
    efforts: [
      { id: "low", name: "Low" },
      { id: "high", name: "High" },
    ],
    id: "fake-fast",
    name: "Fast",
  },
  {
    efforts: [
      { id: "low", name: "Low" },
      { id: "high", name: "High" },
    ],
    id: "fake-smart",
    name: "Smart",
  },
];

async function waitUntil(check: () => boolean, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;

  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error("Timed out waiting.");
    }

    await Bun.sleep(20);
  }
}

async function saveProvider(agent: CodingAgentId, models = FAKE_MODELS) {
  await saveCodingAgentProvider(agent, {
    agent,
    createdAt: new Date().toISOString(),
    enabledModelIds: models.map((model) => model.id),
    modelEfforts: {},
    models,
  });
}

describe("Code chats on a coding agent", () => {
  test("each coding agent starts a chat that keeps its agent, model and effort", async () => {
    const { addOpencode, messages, project, start } =
      await codingAgentScenario();

    await addOpencode();
    await saveProvider("claude", [
      { efforts: [], id: "fake-fast", name: "Fast" },
    ]);
    await saveProvider("codex");
    const folder = await project();

    const picks = [
      [
        { agent: "opencode", modelId: "fake-smart" },
        { agent: "opencode", effort: "high", modelId: "fake-smart" },
      ],
      [
        { agent: "opencode", effort: "low", modelId: "fake-smart" },
        { agent: "opencode", effort: "low", modelId: "fake-smart" },
      ],
      [
        { agent: "claude", modelId: "fake-fast" },
        { agent: "claude", modelId: "fake-fast" },
      ],
      [
        { agent: "codex", effort: "high", modelId: "fake-fast" },
        { agent: "codex", effort: "high", modelId: "fake-fast" },
      ],
    ] as const;

    for (const [pick, kept] of picks) {
      const response = await start(folder, pick);

      expect(response.status).toBe(201);

      const { sessionId } = createdSession.parse(await response.json());

      const read = await messages(sessionId);

      expect(read.status).toBe(200);
      expect(read.body.codingAgent).toEqual(kept);
    }

    expect(sessionsIn(folder)).toEqual([]);
  });

  test("refuses a bad choice before it saves a chat or starts an agent", async () => {
    const { addOpencode, project, sessionCount, start } =
      await codingAgentScenario();

    await addOpencode();
    const folder = await project();

    const refused = [
      start(
        folder,
        { agent: "opencode", modelId: "fake-fast" },
        { model: "provider-test::gpt-4o" }
      ),
      start(folder, { agent: "gemini", modelId: "fake-fast" }),
      start(folder, { agent: "opencode", modelId: "fake-missing" }),
      start(folder, { agent: "opencode", effort: "max", modelId: "fake-fast" }),
      start(folder, {
        agent: "opencode",
        command: "/bin/sh",
        modelId: "fake-fast",
      }),
      start(folder, { agent: "opencode", modelId: "fake-fast" }, { cwd: "/" }),
      start(folder, { agent: "claude", modelId: "fake-fast" }),
    ];

    for (const response of await Promise.all(refused)) {
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
    }

    expect(await sessionCount()).toBe(0);
    expect(sessionsIn(folder)).toEqual([]);
  });

  test("a model turned off in the provider is refused", async () => {
    const { call, project, start } = await codingAgentScenario();
    await saveProvider("opencode");

    await call("/v1/coding-agent-providers/opencode", "PATCH", {
      enabledModelIds: ["fake-fast"],
    });

    const response = await start(await project(), {
      agent: "opencode",
      modelId: "fake-smart",
    });

    expect(response.status).toBe(400);
  });

  test("only a platform admin starts a coding agent chat", async () => {
    const { project, start } = await codingAgentScenario({
      platformAdmin: false,
    });

    await saveProvider("opencode");

    const response = await start(await project(), {
      agent: "opencode",
      modelId: "fake-fast",
    });

    expect(response.status).toBe(403);
  });

  test("runs in the project, and a settings read before the first turn starts no agent", async () => {
    const { addOpencode, call, project, send, startOpencode } =
      await codingAgentScenario();

    await addOpencode();
    const folder = await project();
    const sessionId = await startOpencode(folder);

    const settings = await call(`/v1/sessions/${sessionId}/acp-settings`);

    expect(settings.status).toBe(200);
    expect(await settings.json()).toMatchObject({
      settings: [
        { category: "model", currentValue: "fake-smart" },
        { category: "thought_level", currentValue: "high" },
      ],
    });
    expect(
      logEntries().filter(
        (entry) => entry.cwd !== folder && !isModelRead(entry)
      )
    ).toEqual([]);
    expect(startsIn(folder)).toEqual([]);

    const turn = await send(sessionId, "cwd");

    expect(turn.status).toBe(200);
    expect(turn.body.reply).toBe(`cwd: ${folder} session: ${folder}`);

    expect((await send(sessionId, "switch")).status).toBe(200);
    expect((await send(sessionId, "settings")).body.reply).toBe(
      "model: fake-smart effort: high"
    );

    const soul = getProfileSoulDir(ORG_ID, "profile_owner");

    expect(logEntries().some((entry) => entry.cwd === soul)).toBe(false);
    expect(startsIn(folder)).toHaveLength(1);
  });

  test("two projects run side by side, each with its own agent, folder and model", async () => {
    const { addOpencode, databaseAdapter, project, send, startOpencode } =
      await codingAgentScenario();

    await addOpencode();
    const first = await project();
    const second = await project();
    const firstChat = await startOpencode(first, "fake-fast");
    const secondChat = await startOpencode(second, "fake-smart");

    const [a, b] = await Promise.all([
      send(firstChat, "cwd"),
      send(secondChat, "cwd"),
    ]);

    expect(a.body.reply).toBe(`cwd: ${first} session: ${first}`);
    expect(b.body.reply).toBe(`cwd: ${second} session: ${second}`);
    expect((await send(firstChat, "settings")).body.reply).toStartWith(
      "model: fake-fast"
    );
    expect((await send(secondChat, "settings")).body.reply).toBe(
      "model: fake-smart effort: high"
    );

    const [firstAgent] = startsIn(first);
    const [secondAgent] = startsIn(second);

    expect(firstAgent?.pid).not.toBe(secondAgent?.pid);

    const profile = await databaseAdapter.getProfile("profile_owner");

    expect(profile?.acpAgent ?? null).toBeNull();
    expect(profile?.acpSettings ?? null).toBeNull();
  });

  test("a default profile's ACP agent never runs a Code chat", async () => {
    const { addOpencode, call, databaseAdapter, project, send, startOpencode } =
      await codingAgentScenario({ nativeProvider: true });

    const profile = await databaseAdapter.getProfile("profile_owner");

    if (!profile) {
      throw new Error("The owner profile is missing.");
    }

    await databaseAdapter.upsertProfile({
      ...profile,
      acpAgent: { args: [FAKE_AGENT], command: process.execPath },
    });

    await addOpencode();
    const folder = await project();

    const native = await call("/v1/code/sessions", "POST", {
      projectPath: folder,
    });

    const { sessionId } = createdSession.parse(await native.json());

    expect((await send(sessionId, "cwd")).body.reply).toBe("ok");

    const acpChat = await startOpencode(folder);

    expect((await send(acpChat, "cwd")).body.reply).toBe(
      `cwd: ${folder} session: ${folder}`
    );

    const soul = getProfileSoulDir(ORG_ID, "profile_owner");

    expect(logEntries().some((entry) => entry.cwd === soul)).toBe(false);
  });

  test("streams the agent's text and tools, and answers JSON too", async () => {
    const { addOpencode, call, project, startOpencode } =
      await codingAgentScenario();

    await addOpencode();
    const sessionId = await startOpencode(await project());

    const streamed = await call(`/v1/sessions/${sessionId}/messages`, "POST", {
      message: "use a tool",
      stream: true,
    });

    const events = await streamed.text();

    expect(streamed.status).toBe(200);
    expect(events).toContain('"type":"tool_start"');
    expect(events).toContain('"type":"chunk"');
    expect(events).toContain('"type":"done"');

    const json = await call(`/v1/sessions/${sessionId}/messages`, "POST", {
      message: "hello",
    });

    expect(
      z.object({ reply: z.string() }).parse(await json.json()).reply
    ).toContain("fake: hello");
  });

  test("Stop discards OpenCode's pending prompt, even if it acknowledges cancel", async () => {
    const { addOpencode, call, messages, project, send, startOpencode } =
      await codingAgentScenario();

    await addOpencode();
    const folder = await project();
    const sessionId = await startOpencode(folder);
    expect((await send(sessionId, "hello")).status).toBe(200);
    const pending = send(sessionId, "wait");

    await Bun.sleep(100);
    expect((await call(`/v1/sessions/${sessionId}/stop`, "POST")).status).toBe(
      204
    );
    expect((await pending).status).toBe(499);

    expect((await messages(sessionId)).body.codingAgentContextReset).toBe(true);
    expect(await waitForExit(pidOf(startsIn(folder)[0]), 3500)).toBe(true);
    expect((await send(sessionId, "hello")).status).toBe(200);
    expect(startsIn(folder)).toHaveLength(2);

    process.env.FAKE_ACP_IGNORE_CANCEL = "1";
    const second = await project();
    const stuck = await startOpencode(second);
    const stuckTurn = send(stuck, "wait");

    await waitUntil(() => sessionsIn(second).length === 1);
    await Bun.sleep(100);
    await call(`/v1/sessions/${stuck}/stop`, "POST");
    expect((await stuckTurn).status).toBe(499);

    const [agent] = startsIn(second);

    expect(await waitForExit(pidOf(agent), 15_000)).toBe(true);
  }, 30_000);

  test("Stop while the agent starts stops it before the turn reaches it", async () => {
    const { addOpencode, call, project, send, startOpencode } =
      await codingAgentScenario();

    await addOpencode();
    process.env.FAKE_ACP_START_DELAY_MS = "1500";
    const folder = await project();
    const sessionId = await startOpencode(folder);
    const pending = send(sessionId, "hello");

    await waitUntil(() => startsIn(folder).length === 1);
    await call(`/v1/sessions/${sessionId}/stop`, "POST");

    expect((await pending).status).toBe(499);

    const [agent] = startsIn(folder);

    expect(await waitForExit(pidOf(agent), 10_000)).toBe(true);
    expect(sessionsIn(folder)).toEqual([]);
  }, 20_000);

  test("a model the agent no longer offers fails the turn with no other model", async () => {
    const { project, send, startOpencode } = await codingAgentScenario();

    await saveProvider("opencode", [
      ...FAKE_MODELS,
      { efforts: [], id: "fake-gone", name: "Gone" },
    ]);

    const folder = await project();
    const sessionId = await startOpencode(folder, "fake-gone");

    for (const attempt of [1, 2]) {
      const turn = await send(sessionId, "settings");

      expect(turn.status).toBe(409);
      expect(turn.body.reply).toBeUndefined();

      const agent = startsIn(folder)[attempt - 1];

      expect(await waitForExit(pidOf(agent), 10_000)).toBe(true);
    }
  }, 30_000);

  test("a login failure ends the agent and a retry starts a fresh one", async () => {
    const { addOpencode, messages, project, startOpencode, send } =
      await codingAgentScenario();

    await addOpencode();
    const folder = await project();
    const id = await startOpencode(folder);
    expect((await send(id, "login")).status).toBe(409);
    expect((await messages(id)).body.codingAgentContextReset).toBe(false);
    expect((await send(id, "settings")).status).toBe(200);
    expect(startsIn(folder)).toHaveLength(2);
  });

  test("a provider or model removed after the chat started fails its next turn", async () => {
    const { addOpencode, call, project, send, startOpencode } =
      await codingAgentScenario();

    await addOpencode();
    const folder = await project();
    const sessionId = await startOpencode(folder, "fake-smart");

    expect((await send(sessionId, "hello")).status).toBe(200);
    const pid = pidOf(startsIn(folder)[0]);

    await call("/v1/coding-agent-providers/opencode", "PATCH", {
      enabledModelIds: ["fake-fast"],
    });

    expect((await send(sessionId, "hello")).status).toBe(409);

    await waitUntil(() => !isRunning(pid), 3500);
    const next = await startOpencode(folder, "fake-fast");
    expect((await send(next, "settings")).status).toBe(200);
    const second = pidOf(startsIn(folder)[1]);
    await call("/v1/coding-agent-providers/opencode", "DELETE");

    expect((await send(next, "hello")).status).toBe(409);
    await waitUntil(() => !isRunning(second), 3500);
  });

  test("history stays readable without the agent and says when its context restarted", async () => {
    const { addOpencode, call, messages, project, send, startOpencode } =
      await codingAgentScenario();

    await addOpencode();
    const folder = await project();
    const sessionId = await startOpencode(folder);

    expect((await messages(sessionId)).body.codingAgentContextReset).toBe(
      false
    );
    expect((await send(sessionId, "hello")).status).toBe(200);
    expect((await messages(sessionId)).body.codingAgentContextReset).toBe(
      false
    );

    const [agent] = startsIn(folder);
    process.kill(pidOf(agent), "SIGKILL");
    expect(await waitForExit(pidOf(agent), 10_000)).toBe(true);
    await Bun.sleep(50);

    const afterLoss = await messages(sessionId);

    expect(afterLoss.body.codingAgentContextReset).toBe(true);
    expect(afterLoss.body.messages).toHaveLength(2);

    // A chat left open through the restart also learns about the lost context
    // when the client fetches the reply. A second live turn keeps its context.
    expect((await send(sessionId, "settings")).status).toBe(200);
    expect((await messages(sessionId)).body.codingAgentContextReset).toBe(true);
    expect((await send(sessionId, "settings")).status).toBe(200);
    expect((await messages(sessionId)).body.codingAgentContextReset).toBe(
      false
    );

    await call("/v1/coding-agent-providers/opencode", "DELETE");
    await call(
      `/v1/code/projects?path=${encodeURIComponent(folder)}`,
      "DELETE"
    );

    const read = await messages(sessionId);

    expect(read.status).toBe(200);
    expect(read.body.codingAgent).toEqual({
      agent: "opencode",
      effort: "high",
      modelId: "fake-smart",
    });
  });

  test("a third busy coding agent is refused, and an idle one makes room", async () => {
    const { addOpencode, call, project, send, startOpencode } =
      await codingAgentScenario();

    await addOpencode();
    const [a, b, c] = [await project(), await project(), await project()];

    const chats = [
      await startOpencode(a),
      await startOpencode(b),
      await startOpencode(c),
    ];

    const busy = [
      send(chats[0] ?? "", "wait-ignore-term"),
      send(chats[1] ?? "", "wait"),
    ];

    await waitUntil(
      () => sessionsIn(a).length === 1 && sessionsIn(b).length === 1
    );

    expect((await send(chats[2] ?? "", "hello")).status).toBe(429);
    expect(startsIn(c)).toEqual([]);

    await call(`/v1/sessions/${chats[0]}/stop`, "POST");
    await busy[0];
    expect((await send(chats[0] ?? "", "hello")).status).toBe(200);
    const idle = pidOf(startsIn(a)[1]);
    expect(isRunning(idle)).toBe(true);
    expect((await send(chats[2] ?? "", "hello")).status).toBe(200);
    expect(isRunning(idle)).toBe(false);

    await call(`/v1/sessions/${chats[1]}/stop`, "POST");
    await busy[1];
  }, 30_000);

  test("a damaged selection cannot turn into a native branch", async () => {
    const {
      addOpencode,
      call,
      databaseAdapter,
      project,
      startOpencode,
      sessionCount,
    } = await codingAgentScenario({ nativeProvider: true });

    await addOpencode();
    const id = await startOpencode(await project());
    const record = await databaseAdapter.getSession(id);

    if (!record) {
      throw new Error("Missing session");
    }

    await databaseAdapter.upsertSession({
      ...record,
      id: "bad",
      codingAgent: "invalid",
    });
    await databaseAdapter.replaceMessagesForSession("bad", [
      {
        createdAt: record.createdAt,
        id: "bad-user",
        payload: { role: "user", content: "hello" },
        seq: 0,
        sessionId: "bad",
      },
    ]);

    const response = await call("/v1/sessions/bad/branch", "POST", {
      messageIndex: 0,
    });

    expect(response.status).toBe(409);
    expect(await sessionCount()).toBe(2);
  });

  test("a branch keeps the agent, and clearing or deleting a chat stops it", async () => {
    const { addOpencode, call, messages, project, send, startOpencode } =
      await codingAgentScenario();

    await addOpencode();
    const folder = await project();
    const sessionId = await startOpencode(folder);

    expect((await send(sessionId, "hello")).status).toBe(200);

    const branch = await call(`/v1/sessions/${sessionId}/branch`, "POST", {
      messageIndex: 0,
    });

    const branched = createdSession.parse(await branch.json());

    expect((await messages(branched.sessionId)).body.codingAgent).toEqual({
      agent: "opencode",
      effort: "high",
      modelId: "fake-smart",
    });

    const [agent] = startsIn(folder);

    expect((await call(`/v1/sessions/${sessionId}`, "DELETE")).status).toBe(
      204
    );
    expect(await waitForExit(pidOf(agent), 10_000)).toBe(true);

    expect((await send(branched.sessionId, "hello")).status).toBe(200);
    const [, second] = startsIn(folder);

    await call(`/v1/sessions/${branched.sessionId}?purge=true`, "DELETE");
    expect(await waitForExit(pidOf(second), 10_000)).toBe(true);
  });
});
