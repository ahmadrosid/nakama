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
import {
  createAcpProvider,
  getAcpConfigOptions,
  stopAcpSession,
  stopAllAcpSessions,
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
  test("a Code startup failure does not pass CLI stderr to the server", async () => {
    const provider = createAcpProvider({
      agent: {
        args: ["-e", 'console.error("private-marker"); process.exit(1)'],
        command: process.execPath,
      },
      codeChoice: { agent: "codex", modelId: "x" },
      cwd,
      sessionKey: nextSessionKey(),
    });

    await expect(
      provider.generateChat(chatInput("hello"))
    ).rejects.toMatchObject({
      message: expect.not.stringContaining("private-marker"),
      status: 502,
    });
  });

  test.skipIf(process.platform === "win32")(
    "cancelled starts still count until shutdown reaps them",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "acp-start-"));

      const script = [
        'process.on("SIGTERM", () => {});',
        "setTimeout(() => process.exit(0), 8000);",
        "await Bun.write(process.argv[1], String(process.pid));",
      ].join("\n");

      const pids: number[] = [];
      const starts: Promise<boolean>[] = [];
      const codeChoice = { agent: "codex", modelId: "fake-fast" } as const;

      try {
        for (const name of ["first", "second"]) {
          const file = join(dir, name);
          const abort = new AbortController();

          const provider = createAcpProvider({
            agent: { command: process.execPath, args: ["-e", script, file] },
            codeChoice,
            cwd,
            sessionKey: nextSessionKey(),
          });

          const start = provider.generateChat({
            ...chatInput("hello"),
            signal: abort.signal,
          });

          starts.push(
            start.then(
              () => true,
              () => false
            )
          );
          pids.push(await waitForPidFile(file, 3000));
          abort.abort();
        }

        const third = createAcpProvider({
          agent: { args: [FAKE_AGENT], command: process.execPath },
          codeChoice,
          cwd,
          sessionKey: nextSessionKey(),
        });

        await expect(
          third.generateChat(chatInput("hello"))
        ).rejects.toMatchObject({ status: 429 });
        await stopAllAcpSessions();

        expect(await Promise.all(starts)).toEqual([false, false]);

        for (const pid of pids) {
          expect(await waitForExit(pid, 300)).toBe(true);
        }
      } finally {
        await stopAllAcpSessions();
        rmSync(dir, { recursive: true, force: true });
      }
    },
    12_000
  );

  test("stopping a CLI also stops its subprocess", async () => {
    const folder = mkdtempSync(join(tmpdir(), "acp-child-"));
    const pidFile = join(folder, "child.pid");
    const sessionKey = nextSessionKey();

    const agent = [
      'const child = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 30000)"]);',
      "await Bun.write(process.argv[1], String(child.pid));",
      "await import(process.argv[2]);",
    ].join("\n");

    const provider = createAcpProvider({
      agent: {
        args: ["-e", agent, pidFile, FAKE_AGENT],
        command: process.execPath,
      },
      cwd,
      sessionKey,
    });

    try {
      await provider.generateChat(chatInput("hello"));
      const pid = await waitForPidFile(pidFile, 3000);
      stopAcpSession(sessionKey);
      expect(await waitForExit(pid, 5000)).toBe(true);
    } finally {
      stopAcpSession(sessionKey);
      rmSync(folder, { force: true, recursive: true });
    }
  }, 10_000);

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

    const silentPid = await waitForPidFile(pidFile, 5000);

    try {
      const configOptions = await getAcpConfigOptions({
        agent: { args: [FAKE_AGENT], command: "bun" },
        cwd,
        sessionKey,
      });

      expect(configOptions.length).toBeGreaterThan(0);
      expect((await Promise.allSettled([silent]))[0]?.status).toBe("rejected");
      expect(await waitForExit(silentPid, 5000)).toBe(true);
    } finally {
      try {
        process.kill(silentPid, "SIGKILL");
      } catch {
        // Already gone: keep the test's own error.
      }

      rmSync(directory, { force: true, recursive: true });
    }
  });

  test("a stop ends an agent that never answers initialize", async () => {
    const directory = mkdtempSync(join(tmpdir(), "nakama-acp-mute-"));
    const pidFile = join(directory, "pid");
    const sessionKey = nextSessionKey();

    const starting = getAcpConfigOptions({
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

    starting.catch(() => {});

    const pid = await waitForPidFile(pidFile, 5000);

    try {
      stopAcpSession(sessionKey);

      expect((await Promise.allSettled([starting]))[0]?.status).toBe(
        "rejected"
      );
      expect(await waitForExit(pid, 5000)).toBe(true);
    } finally {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Already gone: keep the test's own error.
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

      starting.catch(() => {});

      const pid = await waitForPidFile(pidFile, 5000);

      stopAcpSession(options.sessionKey);

      expect((await Promise.allSettled([starting]))[0]?.status).toBe(
        "rejected"
      );
      expect(await waitForExit(pid, 5000)).toBe(true);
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
