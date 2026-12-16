import { describe, expect, test } from "bun:test";
import { acpAgentSettingsKey, acpModelGroups } from "./acp-settings";

describe("acpModelGroups", () => {
  // SAFETY: acpModelGroups reads only the options of the model setting.
  const model = {
    options: [{ name: "Opus 5.5", value: "opus" }],
  } as Parameters<typeof acpModelGroups>[0];

  test("names the group after the agent that reports the models", () => {
    const claudeKey = acpAgentSettingsKey({
      args: [
        "/app/node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js",
      ],
      command: "bun",
    });

    expect(acpModelGroups(model, claudeKey)[0]?.models[0]).toMatchObject({
      id: "opus",
      provider: "acp",
      providerLabel: "Claude Code",
    });

    expect(
      acpModelGroups(
        model,
        acpAgentSettingsKey({ args: ["acp"], command: "opencode" })
      )[0]?.providerLabel
    ).toBe("OpenCode");
  });

  test("keeps a generic label for a custom agent", () => {
    expect(
      acpModelGroups(
        model,
        acpAgentSettingsKey({ args: ["--stdio"], command: "my-agent" })
      )[0]?.providerLabel
    ).toBe("ACP agent");
  });
});
