import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { GenerateChatInput, StreamChatHandlers } from "@nakama/core";
import {
  waitForExit,
  waitForPidFile,
} from "../../services/coding-agent-test-fixtures";
import { acpMcpServerFor, setAcpToolAccess } from "./acp-mcp-tools";
import {
  createAcpProvider,
  getAcpCommands,
  getAcpConfigOptions,
  stopAcpSession,
} from "./acp-provider";

const FAKE_AGENT = fileURLToPath(
  new URL("../../testing/acp-fake-agent.ts", import.meta.url)
);

const cwd = process.cwd();

let sessionCounter = 0;

function nextSessionKey(): string {
  sessionCounter += 1;

  return `test-session-${sessionCounter}`;
}

function createProvider(sessionKey: string) {
  return createAcpProvider({
    agent: { args: [FAKE_AGENT], command: "bun" },
    cwd,
    sessionKey,
  });
}

function collectHandlers() {
  const chunks: string[] = [];
  const thoughts: string[] = [];

  const toolStarts: Array<{
    input: unknown;
    tool: string;
    toolCallId: string;
  }> = [];

  const toolEnds: Array<{
    result: unknown;
    tool: string;
    toolCallId: string;
  }> = [];

  const handlers: StreamChatHandlers = {
    onChunk: (delta) => {
      chunks.push(delta);
    },
    onThinking: (delta) => {
      thoughts.push(delta);
    },
    onToolEnd: (event) => {
      toolEnds.push(event);
    },
    onToolStart: (event) => {
      toolStarts.push(event);
    },
  };

  return { chunks, handlers, thoughts, toolEnds, toolStarts };
}

function chatInput(text: string, system = ""): GenerateChatInput {
  return {
    messages: [{ content: text, role: "user" }],
    system,
  };
}

afterEach(() => {
  for (let index = 1; index <= sessionCounter; index += 1) {
    stopAcpSession(`test-session-${index}`);
  }
});

describe("ACP provider", () => {
  test("returns the agent reply and streams its text chunks", async () => {
    const provider = createProvider(nextSessionKey());
    const { chunks, handlers } = collectHandlers();

    const result = await provider.streamChat(chatInput("hello"), handlers);

    expect(result.content).toBe("fake: hello");
    expect(chunks.join("")).toBe("fake: hello");
    expect(result.toolCalls).toEqual([]);
  });

  test("streams tool calls with their input and result", async () => {
    const provider = createProvider(nextSessionKey());
    const { handlers, toolEnds, toolStarts } = collectHandlers();

    await provider.streamChat(chatInput("run a tool"), handlers);

    expect(toolStarts).toEqual([
      { input: { query: "notes" }, tool: "search_files", toolCallId: "call-1" },
    ]);
    expect(toolEnds).toEqual([
      {
        result: { matches: 2 },
        tool: "search_files",
        toolCallId: "call-1",
      },
    ]);
  });

  test("approves a Codex step only for one of the chat's own Nakama tools", async () => {
    const key = nextSessionKey();
    acpMcpServerFor(key);
    setAcpToolAccess(
      key,
      [{ description: "Echo", name: "echo_tool", run: async () => ({}) }],
      {}
    );
    const provider = createProvider(key);

    const ask = async (request: string) =>
      (
        await provider.streamChat(
          chatInput(`approve ${request}`),
          collectHandlers().handlers
        )
      ).content;

    expect(await ask("nakama echo_tool")).toBe("allow_once");
    expect(await ask("nakama delete_all")).toBe("cancel");
    expect(await ask("other echo_tool")).toBe("cancel");
    // Its text looks like a Nakama step, but it is a shell command.
    expect(await ask("command")).toBe("cancel");
  });

  test("streams thinking separately from the reply", async () => {
    const provider = createProvider(nextSessionKey());
    const { chunks, handlers, thoughts } = collectHandlers();

    const result = await provider.streamChat(
      chatInput("thought first"),
      handlers
    );

    expect(thoughts).toEqual(["thinking about it"]);
    expect(chunks.join("")).toBe("fake: thought first");
    expect(result.content).toBe("fake: thought first");
  });

  test("passes only the Nakama MCP servers to the agent session", async () => {
    const sessionKey = nextSessionKey();

    const provider = createAcpProvider({
      agent: { args: [FAKE_AGENT], command: "bun" },
      cwd,
      mcpServers: [
        { args: [], command: "nakama-bridge", env: [], name: "nakama" },
      ],
      sessionKey,
    });

    const result = await provider.generateChat(chatInput("mcp check"));

    // Strict keeps Claude from adding the MCP servers of the host's own Claude Code config.
    expect(result.content).toBe(
      'mcp servers: 1 meta: {"claudeCode":{"options":{"strictMcpConfig":true}}}'
    );
  });

  describe("the user's own MCP servers", () => {
    const { connected, send } = process;
    const sent: { type: string; url: string }[] = [];

    const ask = async (request: string, hostMcpServers = true) =>
      (
        await createAcpProvider({
          agent: { args: [FAKE_AGENT], command: "bun" },
          cwd,
          hostMcpServers,
          sessionKey: nextSessionKey(),
        }).generateChat(chatInput(request))
      ).content;

    const setDesktop = (isConnected: boolean) => {
      process.send = (message: { type: string; url: string }) => {
        sent.push(message);

        return true;
      };

      Object.defineProperty(process, "connected", {
        configurable: true,
        value: isConnected,
      });
    };

    afterEach(() => {
      sent.length = 0;
      process.send = send;
      Object.defineProperty(process, "connected", {
        configurable: true,
        value: connected,
      });
    });

    test("their tools run only in a chat that loads them", async () => {
      expect(await ask("claude-approve mcp__wonder__get_skills")).toBe(
        "allow_once"
      );
      expect(await ask("claude-approve WebFetch")).toBe("reject");
      expect(await ask("claude-approve mcp__wonder__get_skills", false)).toBe(
        "reject"
      );
    });

    test("their sign-in page opens through the desktop app", async () => {
      setDesktop(true);
      const url = "https://auth.example.com/authorize?state=1";

      expect(await ask(`sign-in mcp-oauth-1 ${url}`)).toBe("accept");
      expect(sent).toEqual([{ type: "nakama:open-url", url }]);
    });

    test("no other page opens", async () => {
      setDesktop(true);

      expect(await ask("sign-in mcp-oauth-1 file:///etc/passwd")).toBe(
        "decline"
      );
      expect(await ask("sign-in other https://example.com")).toBe("decline");
      expect(await ask("sign-in mcp-oauth-1 https://a.example", false)).toBe(
        "unsupported"
      );
      setDesktop(false);
      expect(await ask("sign-in mcp-oauth-1 https://a.example")).toBe(
        "unsupported"
      );
      expect(sent).toEqual([]);
    });
  });

  test("keeps Nakama secrets out of the agent process env", async () => {
    process.env.NAKAMA_SECRETS_KEY = "test-master-key";
    process.env.NAKAMA_PROVIDER_API_KEY_OPENAI = "test-provider-key";
    process.env.ANTHROPIC_API_KEY = "test-agent-login";

    try {
      const provider = createProvider(nextSessionKey());
      const result = await provider.generateChat(chatInput("env check"));

      // The agent still needs its own login key; only Nakama's secrets are cut.
      expect(result.content).toBe("env: ANTHROPIC_API_KEY");
    } finally {
      delete process.env.NAKAMA_SECRETS_KEY;
      delete process.env.NAKAMA_PROVIDER_API_KEY_OPENAI;
      delete process.env.ANTHROPIC_API_KEY;
    }
  });

  test("sends the system prompt on the first turn only", async () => {
    const provider = createProvider(nextSessionKey());

    const first = await provider.generateChat(chatInput("first", "Be brief."));

    const second = await provider.generateChat(
      chatInput("second", "Be brief.")
    );

    expect(first.content).toBe("fake: Be brief.\n\nfirst");
    expect(second.content).toBe("fake: second");
  });

  test("sends a slash command alone, and the system prompt with the next turn", async () => {
    const provider = createProvider(nextSessionKey());
    const { handlers } = collectHandlers();

    const reply = async (text: string) =>
      (await provider.streamChat(chatInput(text, "Be brief."), handlers))
        .content;

    expect(await reply("/review src")).toBe("fake: /review src");
    expect(await reply("hi")).toBe("fake: Be brief.\n\nhi");
    expect(await reply("bye")).toBe("fake: bye");
  });

  test("a path at the start of a message is not a slash command", async () => {
    const provider = createProvider(nextSessionKey());
    const { handlers } = collectHandlers();

    const result = await provider.streamChat(
      chatInput("/srv/app is broken", "Be brief."),
      handlers
    );

    expect(result.content).toBe("fake: Be brief.\n\n/srv/app is broken");
  });

  test("lists no commands for an agent that never announces any", async () => {
    const commands = await getAcpCommands({
      agent: { args: [FAKE_AGENT, "--no-commands"], command: "bun" },
      cwd,
      sessionKey: nextSessionKey(),
    });

    expect(commands).toEqual([]);
  });

  test("sends a text file to the agent with its name and names other files", async () => {
    const provider = createProvider(nextSessionKey());
    const csv = "campaign,spend_usd\nSearch - Brand,7400";

    const result = await provider.generateChat({
      messages: [
        {
          content: [
            { text: "Sum the spend.", type: "text" },
            {
              data: Buffer.from(csv).toString("base64"),
              filename: "google-ads.csv",
              mediaType: "text/csv",
              type: "document",
            },
            {
              data: "JVBERi0=",
              filename: "brief.pdf",
              mediaType: "application/pdf",
              type: "document",
            },
          ],
          role: "user",
        },
      ],
      system: "",
    });

    expect(result.content).toContain(`[File: google-ads.csv]\n${csv}`);
    expect(result.content).toContain("brief.pdf");
    expect(result.content).not.toContain("JVBERi0=");
  });

  test("a settings read and a turn that start together share one agent, which stop ends", async () => {
    const directory = mkdtempSync(join(tmpdir(), "nakama-acp-start-"));
    const pidFile = join(directory, "pids");
    const agent = join(directory, "agent.ts");

    writeFileSync(
      agent,
      `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(pidFile)}, \`\${process.pid}\\n\`);
await import(${JSON.stringify(FAKE_AGENT)});
`
    );

    const options = {
      agent: { args: [agent], command: "bun" },
      cwd,
      sessionKey: nextSessionKey(),
    };

    try {
      const [, result] = await Promise.all([
        getAcpConfigOptions(options),
        createAcpProvider(options).generateChat(chatInput("hello")),
      ]);

      expect(result.content).toBe("fake: hello");

      stopAcpSession(options.sessionKey);
      const pids = readFileSync(pidFile, "utf8").trim().split("\n").map(Number);

      expect(pids).toHaveLength(1);
      expect(await waitForExit(pids[0]!, 5000)).toBe(true);
    } finally {
      // A second agent would outlive stop; do not leave it running.
      const pids = existsSync(pidFile)
        ? readFileSync(pidFile, "utf8").trim().split("\n").map(Number)
        : [];

      for (const pid of pids) {
        try {
          process.kill(pid);
        } catch {
          // Already gone.
        }
      }

      rmSync(directory, { force: true, recursive: true });
    }
  });

  test("a start that fails does not fail the call waiting behind it", async () => {
    const directory = mkdtempSync(join(tmpdir(), "nakama-acp-retry-"));
    const agent = join(directory, "agent.ts");

    // Exits on its first start and runs the fake agent after that.
    writeFileSync(
      agent,
      `import { existsSync, writeFileSync } from "node:fs";
const marker = ${JSON.stringify(join(directory, "started"))};
if (!existsSync(marker)) {
  writeFileSync(marker, "");
  process.exit(3);
}
await import(${JSON.stringify(FAKE_AGENT)});
`
    );

    const options = {
      agent: { args: [agent], command: "bun" },
      cwd,
      sessionKey: nextSessionKey(),
    };

    try {
      const [failed, configOptions] = await Promise.allSettled([
        getAcpConfigOptions(options),
        getAcpConfigOptions(options),
      ]);

      expect(failed.status).toBe("rejected");
      expect(configOptions.status).toBe("fulfilled");
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  });

  test("a call for another agent does not wait for a start that never answers", async () => {
    const directory = mkdtempSync(join(tmpdir(), "nakama-acp-silent-"));
    const pidFile = join(directory, "pid");
    const sessionKey = nextSessionKey();

    const silent = getAcpConfigOptions({
      agent: {
        args: [
          "-e",
          `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`,
        ],
        command: "bun",
      },
      cwd,
      sessionKey,
    });

    silent.catch(() => {});

    try {
      const configOptions = await getAcpConfigOptions({
        agent: { args: [FAKE_AGENT], command: "bun" },
        cwd,
        sessionKey,
      });

      expect(configOptions.length).toBeGreaterThan(0);
    } finally {
      try {
        process.kill(await waitForPidFile(pidFile, 5000));
      } catch {
        // No pid or already gone: keep the test's own error.
      }

      rmSync(directory, { force: true, recursive: true });
    }
  });

  test("a stop while the agent starts ends that agent", async () => {
    const directory = mkdtempSync(join(tmpdir(), "nakama-acp-stop-"));
    const pidFile = join(directory, "pid");
    const agent = join(directory, "agent.ts");

    writeFileSync(
      agent,
      `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
await import(${JSON.stringify(FAKE_AGENT)});
`
    );

    const options = {
      agent: { args: [agent], command: "bun" },
      cwd,
      sessionKey: nextSessionKey(),
    };

    try {
      const starting = getAcpConfigOptions(options);

      stopAcpSession(options.sessionKey);

      expect((await Promise.allSettled([starting]))[0]?.status).toBe(
        "rejected"
      );
      expect(await waitForExit(await waitForPidFile(pidFile, 5000), 5000)).toBe(
        true
      );
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  });

  test("rejects a turn with no user message", async () => {
    const provider = createProvider(nextSessionKey());

    await expect(
      provider.generateChat({ messages: [], system: "" })
    ).rejects.toThrow("ACP agent turns need a user message.");
  });

  test("does not generate text on its own", async () => {
    const provider = createProvider(nextSessionKey());

    await expect(
      provider.generateText({ prompt: "title", system: "" })
    ).rejects.toThrow("ACP agents do not generate text");
  });
});
