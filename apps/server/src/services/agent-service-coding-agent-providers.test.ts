import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import * as fsPromises from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NakamaClient } from "@nakama/client";
import { createInMemoryDatabaseAdapter } from "@nakama/db";
import {
  createScenario,
  restore,
  tempFolder,
  useCodeModeTestEnv,
} from "../http/routes/code-session-test-helpers";
import * as agentReads from "../providers/acp/acp-agent-reads";
import { setupTestConfigDir } from "../test-config-dir";
import { AgentService } from "./agent-service";

const models = [
  {
    efforts: [{ id: "high", name: "High" }],
    id: "sonnet-5",
    name: "Sonnet 5",
  },
];

describe("coding agent providers", () => {
  setupTestConfigDir("nakama-coding-agent-providers-");

  const spies: Array<{ mockRestore(): void }> = [];

  afterEach(() => {
    for (const spy of spies.splice(0)) {
      spy.mockRestore();
    }
  });

  test("reads the models in a private, empty folder that it then removes", async () => {
    const folders: Array<{ entries: string[]; path: string }> = [];

    spies.push(
      spyOn(agentReads, "readAcpAgentModels").mockImplementation(
        async (_agent, cwd) => {
          folders.push({ entries: readdirSync(cwd), path: cwd });

          return { currentModelId: "sonnet-5", models };
        }
      )
    );

    const service = new AgentService(
      null,
      null,
      createInMemoryDatabaseAdapter()
    );

    await service.readCodingAgentModels("claude");

    expect(folders).toHaveLength(1);
    expect(folders[0]?.path).not.toBe(tmpdir());
    expect(folders[0]?.entries).toEqual([]);
    expect(existsSync(folders[0]?.path ?? "")).toBe(false);
  });

  test("the list offers only the agents this server can start", async () => {
    const saved = {
      HOME: process.env.HOME,
      OPENCODE_PATH: process.env.OPENCODE_PATH,
      PATH: process.env.PATH,
    };

    try {
      // No OpenCode binary in reach: an empty PATH and home folder.
      process.env.HOME = tmpdir();
      process.env.PATH = "";
      delete process.env.OPENCODE_PATH;

      const service = new AgentService(
        null,
        null,
        createInMemoryDatabaseAdapter()
      );

      expect(
        (await service.listCodingAgentProviders()).installedAgents
      ).not.toContain("opencode");

      process.env.OPENCODE_PATH = "/opt/opencode/bin/opencode";

      expect(
        (await service.listCodingAgentProviders()).installedAgents
      ).toContain("opencode");
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = value;
        }
      }
    }
  });

  test("an add uses the read the form started, running or done", async () => {
    const running = Promise.withResolvers<agentReads.AcpAgentModelList>();

    const read = spyOn(agentReads, "readAcpAgentModels").mockReturnValue(
      running.promise
    );

    spies.push(read);

    const service = new AgentService(
      null,
      null,
      createInMemoryDatabaseAdapter()
    );

    const form = service.readCodingAgentModels("claude");
    const add = service.createCodingAgentProvider("claude");
    running.resolve({ currentModelId: "sonnet-5", models });
    await form;
    expect((await add).enabledModelIds).toEqual(["sonnet-5"]);

    await service.deleteCodingAgentProvider("claude");
    await service.createCodingAgentProvider("claude");
    expect(read).toHaveBeenCalledTimes(1);

    // The form itself and Refresh always ask the agent again.
    await service.readCodingAgentModels("claude");
    expect(read).toHaveBeenCalledTimes(2);
  });

  test("the models come before their efforts, from one agent start", async () => {
    const efforts = Promise.withResolvers<void>();

    const read = spyOn(agentReads, "readAcpAgentModels").mockImplementation(
      async (_agent, _cwd, _deadlines, onListed) => {
        onListed?.({
          currentModelId: "sonnet-5",
          models: [
            { efforts: [], id: "sonnet-5", name: "Sonnet 5" },
            { efforts: [], id: "refused", name: "Refused" },
          ],
        });
        await efforts.promise;

        return { currentModelId: "sonnet-5", models };
      }
    );

    spies.push(read);

    const service = new AgentService(
      null,
      null,
      createInMemoryDatabaseAdapter()
    );

    const full = service.readCodingAgentModels("claude");
    const listed = await service.listCodingAgentModels("claude");
    expect(listed.models.map((model) => model.id)).toEqual([
      "sonnet-5",
      "refused",
    ]);

    efforts.resolve();
    expect((await full).models).toEqual(models);
    expect((await service.listCodingAgentModels("claude")).models).toEqual(
      models
    );
    expect(read).toHaveBeenCalledTimes(1);
  });

  test("an agent that fails to start fails the early list too", async () => {
    spies.push(
      spyOn(agentReads, "readAcpAgentModels").mockRejectedValue(
        new Error("no login")
      )
    );

    const service = new AgentService(
      null,
      null,
      createInMemoryDatabaseAdapter()
    );

    await expect(service.listCodingAgentModels("claude")).rejects.toMatchObject(
      { status: 400 }
    );
  });

  test("an old or failed read starts the agent again on add", async () => {
    const read = spyOn(agentReads, "readAcpAgentModels").mockRejectedValueOnce(
      new Error("no login")
    );

    const now = spyOn(Date, "now");
    spies.push(read, now);

    const service = new AgentService(
      null,
      null,
      createInMemoryDatabaseAdapter()
    );

    await expect(service.readCodingAgentModels("claude")).rejects.toThrow();

    read.mockResolvedValue({ currentModelId: "sonnet-5", models });
    now.mockReturnValue(1_000_000);
    await service.createCodingAgentProvider("claude");
    expect(read).toHaveBeenCalledTimes(2);

    await service.deleteCodingAgentProvider("claude");
    now.mockReturnValue(1_000_000 + 5 * 60_000);
    await service.createCodingAgentProvider("claude");
    expect(read).toHaveBeenCalledTimes(3);
  });

  test("a second add of the same agent is refused and keeps the saved one", async () => {
    const read = spyOn(agentReads, "readAcpAgentModels").mockResolvedValue({
      currentModelId: "sonnet-5",
      models,
    });

    spies.push(read);

    const service = new AgentService(
      null,
      null,
      createInMemoryDatabaseAdapter()
    );

    const first = await service.createCodingAgentProvider("claude");

    await expect(
      service.createCodingAgentProvider("claude", { enabledModelIds: [] })
    ).rejects.toMatchObject({ status: 409 });
    // Refused before the agent starts again.
    expect(read).toHaveBeenCalledTimes(1);
    expect((await service.listCodingAgentProviders()).providers).toEqual([
      expect.objectContaining({
        createdAt: first.createdAt,
        enabledModelIds: ["sonnet-5"],
      }),
    ]);
  });
});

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

describe("coding agent refresh", () => {
  setupTestConfigDir("nakama-coding-agent-refresh-");
  useCodeModeTestEnv();

  const model = (id: string) => ({
    efforts: ["high", "max"].map((effort) => ({ id: effort, name: effort })),
    id,
    name: id,
  });

  const read = (...ids: string[]) => ({
    currentModelId: ids[0] ?? null,
    models: ids.map(model),
  });

  test("a refresh saves the new list and keeps the order and efforts", async () => {
    const readModels = spyOn(agentReads, "readAcpAgentModels");

    try {
      const { call } = await createScenario({ platformAdmin: true });
      const url = "/v1/coding-agent-providers";

      expect((await call(`${url}/claude/refresh`, "POST")).status).toBe(404);
      expect(readModels).not.toHaveBeenCalled();

      readModels.mockResolvedValue(read("a", "b", "gone"));
      await call(url, "POST", {
        agent: "claude",
        enabledModelIds: ["gone", "b", "a"],
        modelEfforts: { b: "max" },
      });

      readModels.mockResolvedValue(read("new", "a", "b"));
      const response = await call(`${url}/claude/refresh`, "POST");
      expect(response.status).toBe(200);

      const expected = {
        enabledModelIds: ["b", "a"],
        modelEfforts: { a: "high", b: "max", new: "high" },
        models: read("new", "a", "b").models,
      };

      expect(await response.json()).toMatchObject(expected);
      expect(await (await call(url, "GET")).json()).toMatchObject({
        providers: [expected],
      });

      // A failed read keeps the saved list.
      readModels.mockRejectedValue(new Error("no login"));
      expect((await call(`${url}/claude/refresh`, "POST")).status).toBe(400);
      expect(await (await call(url, "GET")).json()).toMatchObject({
        providers: [expected],
      });

      // Removed while the agent starts: the refresh must not add it back.
      readModels.mockImplementation(async () => {
        await call(`${url}/claude`, "DELETE");

        return read("a");
      });
      expect((await call(`${url}/claude/refresh`, "POST")).status).toBe(404);
      expect(await (await call(url, "GET")).json()).toMatchObject({
        providers: [],
      });
    } finally {
      readModels.mockRestore();
    }
  });
});

describe("coding agent folder cleanup", () => {
  setupTestConfigDir("nakama-coding-agent-cleanup-");
  useCodeModeTestEnv();

  const savedPath = process.env.OPENCODE_PATH;
  const removeFolder = fsPromises.rm;
  let pidFile = "";
  const spies: Array<{ mockRestore(): void }> = [];

  afterEach(() => {
    restore("OPENCODE_PATH", savedPath);

    for (const spy of spies.splice(0)) {
      spy.mockRestore();
    }
  });

  /** An OpenCode launcher that writes its agent's pid, then runs `body`. */
  function installOpencode(body: string): void {
    const folder = tempFolder();
    const script = path.join(folder, "agent.ts");
    const windows = process.platform === "win32";
    const launcher = path.join(folder, windows ? "opencode.cmd" : "opencode");

    pidFile = path.join(folder, "agent.pid");
    writeFileSync(
      script,
      `await Bun.write(${JSON.stringify(pidFile)}, String(process.pid));\n${body}\n`
    );
    writeFileSync(
      launcher,
      windows
        ? `@"${process.execPath}" "${script}" %*\r\n`
        : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`,
      { mode: 0o755 }
    );
    process.env.OPENCODE_PATH = launcher;
  }

  const fakeAgent = `await import(${JSON.stringify(
    fileURLToPath(new URL("../testing/acp-fake-agent.ts", import.meta.url))
  )});`;

  function agentIsRunning(): boolean {
    try {
      process.kill(Number(readFileSync(pidFile, "utf8")), 0);

      return true;
    } catch {
      return false;
    }
  }

  /** Windows behavior on every system: rm fails while `isBusy` says so. */
  function holdAgentFolder(isBusy: () => boolean): string[] {
    const folders: string[] = [];

    spies.push(
      spyOn(fsPromises, "rm").mockImplementation(async (target, options) => {
        const folder = String(target);

        if (path.basename(folder).startsWith("nakama-agent-models-")) {
          folders.push(folder);

          if (isBusy()) {
            throw Object.assign(new Error(`EBUSY: rm '${folder}'`), {
              code: "EBUSY",
            });
          }
        }

        return removeFolder(target, options);
      })
    );

    return folders;
  }

  /** The full read: it answers after the agent's folder is removed. */
  async function readOpencode(): Promise<Response> {
    const { call } = await createScenario({ platformAdmin: true });

    return call("/v1/coding-agent-providers/opencode/models", "POST");
  }

  test("the agent exits before its folder is removed", async () => {
    installOpencode(fakeAgent);
    const running: boolean[] = [];

    const folders = holdAgentFolder(() => {
      running.push(agentIsRunning());

      return running.at(-1) === true;
    });

    expect((await readOpencode()).status).toBe(200);
    expect(running).toEqual([false]);
    expect(existsSync(folders[0] ?? "")).toBe(false);
  });

  // removeDir tries again only on Windows.
  test.skipIf(process.platform !== "win32")(
    "a folder that stays busy for a moment is removed on a later try",
    async () => {
      installOpencode(fakeAgent);
      let tries = 0;
      const folders = holdAgentFolder(() => ++tries < 3);

      expect((await readOpencode()).status).toBe(200);
      expect(folders).toHaveLength(3);
      expect(existsSync(folders[0] ?? "")).toBe(false);
    }
  );

  test.each([
    { body: fakeAgent, name: "the models", status: 200 },
    {
      body: 'console.error("no login"); process.exit(1);',
      name: "the agent's error",
      status: 400,
    },
  ])(
    "a folder that cannot be removed is logged and keeps $name",
    async ({ body, status }) => {
      installOpencode(body);
      const folders = holdAgentFolder(() => true);
      const output = spyOn(console, "log").mockImplementation(() => undefined);
      spies.push(output);

      const response = await readOpencode();

      expect(response.status).toBe(status);
      expect(await response.text()).toContain(
        status === 200 ? "fake-fast" : "no login"
      );
      expect(
        output.mock.calls.some(([line]) =>
          String(line).includes("coding_agent.model_folder_not_removed")
        )
      ).toBe(true);

      await removeFolder(folders[0] ?? "", { force: true, recursive: true });
    },
    15_000
  );
});
