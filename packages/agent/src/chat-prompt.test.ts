import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { AGENT_CHANNELS, type ToolDefinition } from "@nakama/core";
import { buildChatSystemPrompt } from "./chat-prompt";
import { createAgentChatSession } from "./index";
import { createCapturingProvider } from "./test-helpers";

function tool(name: string): ToolDefinition {
  return {
    description: name,
    name,
    parameters: { properties: {}, type: "object" },
    run: async () => ({}),
  };
}

function prompt(
  tools: string[],
  options: Parameters<typeof buildChatSystemPrompt>[1] = {}
) {
  return buildChatSystemPrompt(tools.map(tool), {
    enableToolLoop: true,
    ...options,
  });
}

test.each([
  [["create_automation"], "create-automation skill"],
  [["skill_manage"], "[/learn]"],
  [["read_file", "edit_file"], "update-profile-memory skill"],
  [["write_file"], "artifact-design skill"],
  [["browser_navigate"], "browser_read"],
] as const)("tool guidance follows available tools", (tools, marker) => {
  expect(prompt([...tools])).toContain(marker);
  expect(prompt([])).not.toContain(marker);
});

// Every channel, so flipping one entry of MESSAGING_CHANNEL_PROMPT between a
// config and null fails here rather than silently changing the reply style.
test("buildChatSystemPrompt gives messaging style to the chat channels only", () => {
  const styled = AGENT_CHANNELS.filter((channel) =>
    prompt([], { channel }).includes("Write like texting a friend")
  );

  expect(styled).toEqual(["telegram", "whatsapp", "discord", "slack", "teams"]);

  const telegram = prompt([], { channel: "telegram" });
  expect(telegram).not.toContain("Discord");
  expect(telegram).toContain("do not say you cannot attach");
  expect(telegram).toContain("Telegram document");

  const whatsapp = prompt([], { channel: "whatsapp", chatKind: "group" });
  expect(whatsapp).toContain("WhatsApp channel");
});

describe("chat date line", () => {
  afterEach(() => {
    setSystemTime();
  });

  async function systemPromptFor(userTimezone: string) {
    // 10:30 UTC on Dec 19 is already Dec 20 in Kiritimati (UTC+14).
    setSystemTime(new Date("2026-12-19T10:30:00Z"));

    const provider = createCapturingProvider({
      assistantMessage: { content: "ok", role: "assistant" },
      content: "ok",
      toolCalls: [],
    });

    await createAgentChatSession({ provider }, { userTimezone }).send("hi");

    return provider.lastInput?.system ?? "";
  }

  test("uses the user's timezone for today's date", async () => {
    const system = await systemPromptFor("Pacific/Kiritimati");

    expect(system).toContain("December 20, 2026");
    expect(system).not.toContain("December 19, 2026");
  });

  test("falls back to UTC for an invalid timezone", async () => {
    expect(await systemPromptFor("Not/AZone")).toContain("December 19, 2026");
  });
});
