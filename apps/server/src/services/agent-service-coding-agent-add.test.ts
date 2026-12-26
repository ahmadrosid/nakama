import { describe, expect, spyOn, test } from "bun:test";
import { NakamaClient } from "@nakama/client";
import { createInMemoryDatabaseAdapter } from "@nakama/db";
import {
  createScenario,
  fakeAgentCli,
  restore,
  useCodeModeTestEnv,
} from "../http/routes/code-session-test-helpers";
import * as agentReads from "../providers/acp/acp-agent-reads";
import { setupTestConfigDir } from "../test-config-dir";
import { AgentService } from "./agent-service";

describe("coding agent add during a read", () => {
  setupTestConfigDir("nakama-coding-agent-partial-");
  useCodeModeTestEnv();

  const url = "/v1/coding-agent-providers";
  const high = [{ id: "high", name: "High" }];
  const newest = { efforts: high, id: "opus-5", name: "Opus 5" };
  const older = { efforts: high, id: "opus-4", name: "Opus 4" };

  function mockSlowRead() {
    const full = Promise.withResolvers<agentReads.AcpAgentModelList>();

    const spy = spyOn(agentReads, "readAcpAgentModels").mockImplementation(
      (_agent, _cwd, _deadlines, onListed) => {
        onListed?.({
          currentModelId: "opus-5",
          models: [newest, { ...older, efforts: [] }],
        });

        return full.promise;
      }
    );

    return { full, spy };
  }

  test("the newest models are saved at once, and the others when the read ends", async () => {
    const { full, spy } = mockSlowRead();

    try {
      const { call } = await createScenario({ platformAdmin: true });

      const added = await call(url, "POST", { agent: "claude" });
      expect(await added.json()).toMatchObject({
        enabledModelIds: ["opus-5"],
        loadingModels: true,
        modelEfforts: { "opus-5": "high" },
      });

      full.resolve({ currentModelId: "opus-5", models: [newest, older] });

      let provider: { loadingModels?: boolean } | undefined;

      for (let tries = 0; tries < 200; tries++) {
        // SAFETY: the route answers ListCodingAgentProvidersResponse.
        const list = (await (await call(url, "GET")).json()) as {
          providers: Array<{ loadingModels?: boolean }>;
        };

        provider = list.providers[0];

        if (provider?.loadingModels === false) {
          break;
        }

        await Bun.sleep(5);
      }

      expect(provider).toMatchObject({
        enabledModelIds: ["opus-5"],
        loadingModels: false,
        models: [newest, older],
      });
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  test("a read that fails after the add shows its error until a refresh", async () => {
    const { full, spy } = mockSlowRead();

    try {
      const { call } = await createScenario({ platformAdmin: true });

      const provider = async () => {
        // SAFETY: the route answers ListCodingAgentProvidersResponse.
        const list = (await (await call(url, "GET")).json()) as {
          providers: Array<{ loadingModels?: boolean; modelsError?: string }>;
        };

        return list.providers[0];
      };

      expect((await call(url, "POST", { agent: "claude" })).status).toBe(200);
      full.reject(new Error("no switch"));

      for (let tries = 0; tries < 200; tries++) {
        if ((await provider())?.loadingModels === false) {
          break;
        }

        await Bun.sleep(5);
      }

      expect((await provider())?.modelsError).toContain("no switch");

      spy.mockResolvedValue({
        currentModelId: "opus-5",
        models: [newest, older],
      });
      expect((await call(`${url}/claude/refresh`, "POST")).status).toBe(200);
      expect((await provider())?.modelsError).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });

  test("an older model that was turned on waits for its efforts", async () => {
    const { full, spy } = mockSlowRead();

    try {
      const { call } = await createScenario({ platformAdmin: true });

      const adding = call(url, "POST", {
        agent: "claude",
        enabledModelIds: ["opus-4"],
      });

      await Bun.sleep(20);
      full.resolve({ currentModelId: "opus-5", models: [newest, older] });

      expect(await (await adding).json()).toMatchObject({
        enabledModelIds: ["opus-4"],
        loadingModels: false,
        modelEfforts: { "opus-4": "high" },
      });
    } finally {
      spy.mockRestore();
    }
  });

  test("the form shows the list from Codex itself, but an add waits for its agent", async () => {
    const savedPath = process.env.CODEX_PATH;
    const agent = Promise.withResolvers<agentReads.AcpAgentModelList>();

    const spy = spyOn(agentReads, "readAcpAgentModels").mockReturnValue(
      agent.promise
    );

    const cli = fakeAgentCli(`(request) => request.method === "model/list" && {
      id: request.id,
      result: { data: [{
        displayName: "GPT-6.1-Sol",
        id: "gpt-6.1-sol",
        supportedReasoningEfforts: [{ reasoningEffort: "high" }],
      }] },
    }`);

    process.env.CODEX_PATH = cli.path;

    try {
      const { call } = await createScenario({ platformAdmin: true });
      const early = `${url}/codex/models?efforts=false`;

      expect(await (await call(early, "POST")).json()).toEqual({
        enabledModelIds: ["gpt-6.1-sol"],
        modelEfforts: { "gpt-6.1-sol": "high" },
        models: [{ efforts: high, id: "gpt-6.1-sol", name: "6.1 Sol" }],
      });

      const add = call(url, "POST", { agent: "codex" });
      await Bun.sleep(50);
      agent.reject(new Error("no login"));
      expect((await add).status).toBe(400);
      expect(await (await call(url, "GET")).json()).toMatchObject({
        providers: [],
      });
      expect(cli.starts()).toBe(1);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      restore("CODEX_PATH", savedPath);
      spy.mockRestore();
    }
  });

  test("a Codex that does not answer leaves the list to its agent", async () => {
    const savedPath = process.env.CODEX_PATH;

    const spy = spyOn(agentReads, "readAcpAgentModels").mockImplementation(
      async () => {
        await Bun.sleep(300);

        return { currentModelId: "opus-5", models: [newest] };
      }
    );

    process.env.CODEX_PATH = fakeAgentCli(`() => "exit"`).path;

    try {
      const { call } = await createScenario({ platformAdmin: true });
      const response = await call(`${url}/codex/models?efforts=false`, "POST");

      expect(await response.json()).toMatchObject({ models: [newest] });
    } finally {
      restore("CODEX_PATH", savedPath);
      spy.mockRestore();
    }
  });

  test.each([
    { memoryMib: "512", reads: 0 },
    { memoryMib: "16384", reads: 1 },
  ])(
    "opening the dialog with $memoryMib MiB starts $reads reads of an agent",
    async ({ memoryMib, reads }) => {
      const { spy } = mockSlowRead();
      const saved = process.env.NAKAMA_MACHINE_MEMORY_MIB;
      process.env.NAKAMA_MACHINE_MEMORY_MIB = memoryMib;

      try {
        const service = new AgentService(
          null,
          null,
          createInMemoryDatabaseAdapter()
        );

        spyOn(service, "listCodingAgentProviders").mockResolvedValue({
          installedAgents: ["claude"],
          providers: [],
        });

        await service.warmCodingAgentModels();
        await service.warmCodingAgentModels();

        expect(spy).toHaveBeenCalledTimes(reads);
      } finally {
        restore("NAKAMA_MACHINE_MEMORY_MIB", saved);
        spy.mockRestore();
      }
    }
  );

  test.each([
    { memoryMib: "4096", together: 1 },
    { memoryMib: "16384", together: 2 },
  ])(
    "with $memoryMib MiB, $together agents start together",
    async ({ memoryMib, together }) => {
      const first = Promise.withResolvers<agentReads.AcpAgentModelList>();

      const spy = spyOn(agentReads, "readAcpAgentModels").mockReturnValue(
        first.promise
      );

      const saved = process.env.NAKAMA_MACHINE_MEMORY_MIB;
      process.env.NAKAMA_MACHINE_MEMORY_MIB = memoryMib;

      try {
        const service = new AgentService(
          null,
          null,
          createInMemoryDatabaseAdapter()
        );

        spyOn(service, "listCodingAgentProviders").mockResolvedValue({
          installedAgents: ["claude", "opencode"],
          providers: [],
        });

        const warming = service.warmCodingAgentModels();

        for (let tries = 0; tries < 200 && spy.mock.calls.length < together;) {
          tries++;
          await Bun.sleep(5);
        }

        await Bun.sleep(20);
        expect(spy).toHaveBeenCalledTimes(together);

        first.resolve({ currentModelId: "opus-5", models: [newest] });
        await warming;
        expect(spy).toHaveBeenCalledTimes(2);
      } finally {
        restore("NAKAMA_MACHINE_MEMORY_MIB", saved);
        spy.mockRestore();
      }
    }
  );

  test("the client can start the agents early", async () => {
    const { call } = await createScenario({ platformAdmin: true });

    const warm = spyOn(
      AgentService.prototype,
      "warmCodingAgentModels"
    ).mockResolvedValue();

    try {
      const client = new NakamaClient({
        baseUrl: "http://localhost",
        fetch: async (input, init) =>
          call(new URL(String(input)).pathname, init?.method ?? "GET"),
      });

      await client.warmCodingAgentModels();
      expect(warm).toHaveBeenCalledTimes(1);
    } finally {
      warm.mockRestore();
    }
  });

  test("only a platform admin can start the agents early", async () => {
    const { call } = await createScenario({ platformAdmin: false });

    expect((await call(`${url}/warm`, "POST")).status).toBe(403);
  });
});
