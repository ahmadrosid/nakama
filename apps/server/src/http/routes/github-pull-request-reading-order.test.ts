import { describe, expect, mock, test } from "bun:test";
import { existsSync } from "node:fs";
import type { ProviderClient } from "@nakama/core";
import {
  argsFile,
  codeRequest,
  fakeGh,
  projectFolder,
  setupFakeGh,
} from "./github-pull-requests-test-helpers";
import { setup } from "./llm-test-helpers";

setupFakeGh("nakama-reading-order-");

const FILES = ["chat.test.ts", "contract.ts"].map((filename) => ({
  additions: 1,
  deletions: 0,
  filename,
  patch: "@@ -1 +1 @@\n+x",
  status: "modified",
}));

const NO_MODEL = { desktopModelHarness: () => Promise.resolve(null) };

function harnessWith(generateText: ProviderClient["generateText"]) {
  const release = mock(() => Promise.resolve());
  const recordUsage = mock();

  return {
    agent: {
      desktopModelHarness: () =>
        Promise.resolve({
          assertCanStart: () => Promise.resolve(release),
          provider: { generateText },
          recordUsage,
        }),
    },
    recordUsage,
    release,
  };
}

const order = (
  agent: ReturnType<typeof harnessWith>["agent"] | typeof NO_MODEL
) =>
  codeRequest(
    `pull-requests/7/reading-order?${new URLSearchParams({ path: projectFolder() })}`,
    { agent, body: {} }
  );

describe.skipIf(process.platform === "win32")("reading order", () => {
  test("names the files of each step and counts the tokens, not a turn", async () => {
    fakeGh(`printf '%s' '${JSON.stringify(FILES)}'`);

    const reply = {
      steps: [
        { explanation: "Read this first.", files: [2], title: "Add a type" },
        { explanation: "", files: [9], title: "A file that is not there" },
        { explanation: "", files: [1], title: "Test the chat" },
      ],
    };

    const { agent, recordUsage, release } = harnessWith(() =>
      Promise.resolve({
        content: `\`\`\`json\n${JSON.stringify(reply)}\n\`\`\``,
        usage: { inputTokens: 90, outputTokens: 10, totalTokens: 100 },
      })
    );

    const response = await order(agent);

    expect(await response.json()).toEqual({
      status: "ready",
      steps: [
        {
          explanation: "Read this first.",
          files: ["contract.ts"],
          title: "Add a type",
        },
        { explanation: "", files: ["chat.test.ts"], title: "Test the chat" },
      ],
    });
    expect(recordUsage).toHaveBeenCalledWith({
      estimated: false,
      inputTokens: 90,
      outputTokens: 10,
      turns: 0,
    });
    expect(release).toHaveBeenCalledTimes(1);
  });

  test("a model reply that is not an order is an error", async () => {
    fakeGh(`printf '%s' '${JSON.stringify(FILES)}'`);

    const { agent } = harnessWith(() =>
      Promise.resolve({ content: "I cannot do that." })
    );

    expect((await order(agent)).status).toBe(502);
  });

  test("a failed model call hides server details and ends the quota hold", async () => {
    fakeGh(`printf '%s' '${JSON.stringify(FILES)}'`);

    const { agent, recordUsage, release } = harnessWith(() =>
      Promise.reject(new Error("connect ECONNREFUSED internal.host:9000"))
    );

    const response = await order(agent);

    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain("internal.host");
    expect(recordUsage).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
  });

  test("without a model it does not read GitHub", async () => {
    fakeGh("exit 1");

    const response = await order(NO_MODEL);

    expect(await response.json()).toEqual({ status: "no-model", steps: [] });
    expect(existsSync(argsFile())).toBe(false);
  });
});

test("a call that names no model uses the default model", async () => {
  const { agent, orgId, userId } = await setup();

  expect(await agent.desktopModelHarness({ orgId, userId })).not.toBeNull();
});
