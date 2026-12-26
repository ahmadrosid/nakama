import { afterEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { readAcpAgentModels } from "./acp-agent-reads";
import {
  type AcpProviderOptions,
  createAcpProvider,
  getAcpConfigOptions,
  setAcpConfigOption,
  stopAcpSession,
} from "./acp-provider";

const FAKE_AGENT = fileURLToPath(
  new URL("../../testing/acp-fake-agent.ts", import.meta.url)
);

const sessionKeys: string[] = [];

function providerOptions(name: string): AcpProviderOptions {
  const sessionKey = `config-test-${name}-${sessionKeys.length}`;
  sessionKeys.push(sessionKey);

  return {
    agent: { args: [FAKE_AGENT], command: "bun" },
    cwd: process.cwd(),
    sessionKey,
  };
}

afterEach(() => {
  for (const sessionKey of sessionKeys.splice(0)) {
    stopAcpSession(sessionKey);
  }
});

describe("ACP agent settings", () => {
  test("lists the model and reasoning effort the agent offers", async () => {
    const options = providerOptions("list");

    const configOptions = await getAcpConfigOptions(options);

    expect(configOptions.map((option) => [option.id, option.category])).toEqual(
      [
        ["model", "model"],
        ["effort", "thought_level"],
      ]
    );
    const model = configOptions[0];
    expect(model?.type === "select" && model.currentValue).toBe("fake-fast");
  });

  test("a chosen model applies to the next reply", async () => {
    const options = providerOptions("set");
    const provider = createAcpProvider(options);

    await setAcpConfigOption(options, "model", "fake-smart");

    const result = await provider.generateChat({
      messages: [{ content: "hello", role: "user" }],
      system: "",
    });

    expect(result.content).toBe("[smart] fake: hello");
  });

  test("reading settings before the first message keeps the system prompt", async () => {
    const options = providerOptions("order");
    const provider = createAcpProvider(options);

    await getAcpConfigOptions(options);

    const result = await provider.generateChat({
      messages: [{ content: "first", role: "user" }],
      system: "Be brief.",
    });

    expect(result.content).toBe("fake: Be brief.\n\nfirst");
  });
});

describe("readAcpAgentModels", () => {
  test("returns the models the agent lists", async () => {
    const models = await readAcpAgentModels(
      { args: [FAKE_AGENT], command: "bun" },
      process.cwd()
    );

    const efforts = [
      { id: "low", name: "Low" },
      { id: "high", name: "High" },
    ];

    expect(models).toEqual({
      currentModelId: "fake-fast",
      models: [
        { efforts, id: "fake-fast", name: "Fast" },
        { efforts, id: "fake-smart", name: "Smart" },
      ],
    });
  });

  test("lists all models once the newest ones have their efforts", async () => {
    const lists: Array<Array<[string, number]>> = [];

    await expect(
      readAcpAgentModels(
        { args: [FAKE_AGENT, "--hang-old-model"], command: "bun" },
        process.cwd(),
        { startMs: 30_000, switchMs: 500 },
        (list) =>
          lists.push(
            list.models.map((model) => [model.id, model.efforts.length])
          )
      )
    ).rejects.toThrow();
    expect(lists).toEqual([
      [
        ["fake-fast", 2],
        ["fake-smart", 2],
        ["fake-mini-1", 0],
        ["fake-mini-2", 2],
      ],
    ]);
  });

  test("the early list has the efforts of the default that replaces refused models", async () => {
    const lists: Array<Array<[string, number]>> = [];

    const full = await readAcpAgentModels(
      { args: [FAKE_AGENT, "--refuse-new-models"], command: "bun" },
      process.cwd(),
      undefined,
      (list) =>
        lists.push(list.models.map((model) => [model.id, model.efforts.length]))
    );

    expect(lists).toEqual([
      [
        ["fake-fast", 2],
        ["fake-smart", 2],
        ["fake-mini-2", 2],
        ["fake-mini-1", 0],
      ],
    ]);
    expect(full.models.map((model) => model.id)).toEqual([
      "fake-fast",
      "fake-smart",
      "fake-mini-2",
      "fake-mini-1",
    ]);
  });

  test("leaves out a model the agent refuses to switch to", async () => {
    const models = await readAcpAgentModels(
      { args: [FAKE_AGENT, "--refuse-smart-model"], command: "bun" },
      process.cwd()
    );

    expect(models.models.map((model) => model.id)).toEqual([
      "fake-fast",
      "fake-mini",
    ]);
  });

  test("keeps the current model when the plan has no other", async () => {
    const models = await readAcpAgentModels(
      { args: [FAKE_AGENT, "--refuse-model-switch"], command: "bun" },
      process.cwd()
    );

    expect(models.currentModelId).toBe("fake-fast");
    expect(models.models.map((model) => model.id)).toEqual(["fake-fast"]);
  });

  test("each model switch has its own deadline", async () => {
    const started = Date.now();

    // The start answers; the switch to the second model never does.
    await expect(
      readAcpAgentModels(
        { args: [FAKE_AGENT, "--hang-model-switch"], command: "bun" },
        process.cwd(),
        { startMs: 30_000, switchMs: 200 }
      )
    ).rejects.toThrow();
    // Ends on the switch deadline, long before the start deadline.
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  test("an agent that never answers fails at the start deadline", async () => {
    const started = Date.now();

    await expect(
      readAcpAgentModels({ args: ["30"], command: "sleep" }, process.cwd(), {
        startMs: 200,
        switchMs: 200,
      })
    ).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(5000);
  });

  test("fails when the agent cannot start", async () => {
    await expect(
      readAcpAgentModels(
        { args: [], command: "nakama-missing-agent-binary" },
        process.cwd()
      )
    ).rejects.toThrow();
  });
});
