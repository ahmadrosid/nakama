import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { createInMemoryDatabaseAdapter } from "@nakama/db";
import * as acpProvider from "../providers/acp/acp-provider";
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
      spyOn(acpProvider, "readAcpAgentModels").mockImplementation(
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

  test("a second add of the same agent is refused and keeps the saved one", async () => {
    const read = spyOn(acpProvider, "readAcpAgentModels").mockResolvedValue({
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
