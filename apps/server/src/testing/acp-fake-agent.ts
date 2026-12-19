/**
 * Minimal ACP agent for tests. Run it as a child process over stdio:
 *   bun apps/server/src/testing/acp-fake-agent.ts
 *
 * Prompt text picks the behavior:
 *   - "tool"  sends a tool_call and a completed tool_call_update first
 *   - "mcp-tools" asks the Nakama MCP endpoint for its tools and reports them
 *   - "mcp"   reports how many MCP servers the session was created with, and its _meta
 *   - "thought" sends a thought chunk before the reply
 *   - "env"   lists which secret-shaped env vars the agent process can see
 *   - "cwd"   reports the process folder and the folder session/new named
 *   - "settings" reports the current model and effort
 *   - "edit <file>" asks to edit that file (relative to the session folder,
 *     or absolute) and writes it when the client allows
 *   - "command" asks to run a shell command and reports the answer
 *   - "wait"  answers only after session/cancel
 *   - anything else echoes the prompt back
 *
 * With --hang-model-switch, a model change never answers. Variables shape the
 * rest, since a preset launch passes its own args:
 *   - FAKE_ACP_LOG: a file that gets one JSON line per start and session/new
 *   - FAKE_ACP_START_DELAY_MS: wait this long before `initialize` answers
 *   - FAKE_ACP_IGNORE_CANCEL=1: "wait" never answers, even after a cancel,
 *     and SIGTERM does not stop the agent
 */
import { appendFileSync, writeFileSync } from "node:fs";
import { isAbsolute, sep } from "node:path";
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";

function log(entry: {
  cwd: string;
  event: "session" | "start" | "terminate";
}): void {
  const file = process.env.FAKE_ACP_LOG;

  if (file) {
    appendFileSync(file, `${JSON.stringify({ ...entry, pid: process.pid })}\n`);
  }
}

log({ cwd: process.cwd(), event: "start" });

if (process.env.FAKE_ACP_IGNORE_CANCEL === "1") {
  process.on("SIGTERM", () => log({ cwd: process.cwd(), event: "terminate" }));
}

/** Settings every session starts with. "fake-smart" tags replies so tests can see the choice. */
function initialConfigOptions(): acp.SessionConfigOption[] {
  return [
    {
      category: "model",
      currentValue: "fake-fast",
      id: "model",
      name: "Model",
      options: [
        { name: "Fast", value: "fake-fast" },
        { name: "Smart", value: "fake-smart" },
      ],
      type: "select",
    },
    {
      category: "thought_level",
      currentValue: "low",
      id: "effort",
      name: "Reasoning effort",
      options: [
        { name: "Low", value: "low" },
        { name: "High", value: "high" },
      ],
      type: "select",
    },
  ];
}

const ENV_PROBE = [
  "NAKAMA_SECRETS_KEY",
  "NAKAMA_PROVIDER_API_KEY_OPENAI",
  "ANTHROPIC_API_KEY",
];

class FakeAgent {
  private mcpServerCount = 0;
  private sessionMeta = "";
  private mcpUrl = "";
  private sessionCwd = "";
  private configOptions = initialConfigOptions();
  private readonly sessionIds: string[] = [];
  private readonly cancels = new Set<() => void>();

  constructor(private readonly connection: acp.AgentContext) {}

  async initialize(): Promise<acp.InitializeResponse> {
    await Bun.sleep(Number(process.env.FAKE_ACP_START_DELAY_MS ?? 0));

    return {
      agentCapabilities: {},
      authMethods: [],
      protocolVersion: acp.PROTOCOL_VERSION,
    };
  }

  async newSession(
    params: acp.NewSessionRequest
  ): Promise<acp.NewSessionResponse> {
    this.sessionCwd = params.cwd;
    log({ cwd: params.cwd, event: "session" });
    this.mcpServerCount = params.mcpServers.length;
    this.sessionMeta = JSON.stringify(params._meta ?? null);
    this.mcpUrl =
      params.mcpServers
        .flatMap((server) => ("env" in server ? server.env : []))
        .find((variable) => variable.name === "NAKAMA_ACP_MCP_URL")?.value ??
      "";
    const sessionId = `session-${this.sessionIds.length + 1}`;
    this.sessionIds.push(sessionId);

    return { configOptions: this.configOptions, sessionId };
  }

  async setSessionConfigOption(
    params: acp.SetSessionConfigOptionRequest
  ): Promise<acp.SetSessionConfigOptionResponse> {
    if (
      process.argv.includes("--hang-model-switch") &&
      params.configId === "model"
    ) {
      return new Promise(() => undefined);
    }

    this.configOptions = this.configOptions.map((option) =>
      option.id === params.configId && option.type === "select"
        ? { ...option, currentValue: String(params.value) }
        : option
    );

    return { configOptions: this.configOptions };
  }

  private currentValue(id: string): string {
    const option = this.configOptions.find((entry) => entry.id === id);

    return option?.type === "select" ? String(option.currentValue) : "";
  }

  cancel(): void {
    for (const resolve of this.cancels) {
      resolve();
    }
  }

  private async allowed(
    sessionId: string,
    toolCall: acp.ToolCallUpdate
  ): Promise<boolean> {
    const answer = await this.connection.request(
      acp.methods.client.session.requestPermission,
      {
        options: [
          { kind: "allow_once", name: "Allow", optionId: "allow" },
          { kind: "reject_once", name: "Reject", optionId: "reject" },
        ],
        sessionId,
        toolCall,
      }
    );

    return (
      answer.outcome.outcome === "selected" &&
      answer.outcome.optionId === "allow"
    );
  }

  private async edit(sessionId: string, file: string): Promise<string> {
    // Not join(): it would resolve ".." in the text, and the client must
    // see the path as the agent sends it.
    const path = isAbsolute(file) ? file : `${this.sessionCwd}${sep}${file}`;

    const allowed = await this.allowed(sessionId, {
      kind: "edit",
      locations: [{ path }],
      title: `Edit ${file}`,
      toolCallId: "edit-1",
    });

    if (!allowed) {
      return "edit refused";
    }

    writeFileSync(path, "edited by the agent\n");

    return "edit allowed";
  }

  private async command(sessionId: string): Promise<string> {
    const allowed = await this.allowed(sessionId, {
      kind: "execute",
      rawInput: { command: "npm test" },
      title: "npm test",
      toolCallId: "command-1",
    });

    return allowed ? "command allowed" : "command refused";
  }

  private waitForCancel(): Promise<void> {
    return new Promise((resolve) => {
      if (process.env.FAKE_ACP_IGNORE_CANCEL !== "1") {
        this.cancels.add(resolve);
      }
    });
  }

  /** What a real agent sees: the tool list its MCP endpoint serves. */
  private async listMcpTools(): Promise<string> {
    const response = await fetch(this.mcpUrl, {
      body: JSON.stringify({ id: 1, jsonrpc: "2.0", method: "tools/list" }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });

    if (!response.ok) {
      return `mcp error: ${response.status}`;
    }

    // SAFETY: A 2xx tools/list reply is { result: { tools } }.
    const body = (await response.json()) as {
      result: { tools: { name: string }[] };
    };

    return `mcp tools: ${body.result.tools.map((tool) => tool.name).join(",")}`;
  }

  async prompt(params: acp.PromptRequest): Promise<acp.PromptResponse> {
    const full = params.prompt
      .map((block) => (block.type === "text" ? block.text : ""))
      .join("");

    // Fixture commands go on the last paragraph so the system prompt never triggers them.
    const text = full.split("\n\n").at(-1) ?? "";

    if (text === "login") {
      throw acp.RequestError.authRequired();
    }

    if (text.includes("thought")) {
      await this.send(params.sessionId, {
        content: { text: "thinking about it", type: "text" },
        sessionUpdate: "agent_thought_chunk",
      });
    }

    if (text.includes("tool")) {
      await this.send(params.sessionId, {
        rawInput: { query: "notes" },
        sessionUpdate: "tool_call",
        status: "in_progress",
        title: "search_files",
        toolCallId: "call-1",
      });
      await this.send(params.sessionId, {
        rawOutput: { matches: 2 },
        sessionUpdate: "tool_call_update",
        status: "completed",
        toolCallId: "call-1",
      });
    }

    if (text === "wait-ignore-term") {
      process.on("SIGTERM", () => {});
    }

    if (text.includes("wait")) {
      await this.waitForCancel();

      return { stopReason: "cancelled" };
    }

    const modelTag =
      this.currentValue("model") === "fake-smart" ? "[smart] " : "";

    const editMatch = /\bedit (\S+)/.exec(text);

    const reply = editMatch?.[1]
      ? await this.edit(params.sessionId, editMatch[1])
      : text.includes("command")
        ? await this.command(params.sessionId)
        : text.includes("cwd")
          ? `cwd: ${process.cwd()} session: ${this.sessionCwd}`
          : text.includes("settings")
            ? `model: ${this.currentValue("model")} effort: ${this.currentValue("effort")}`
            : text.includes("env")
              ? `env: ${ENV_PROBE.filter((key) => process.env[key]).join(",")}`
              : text.includes("mcp-tools")
                ? await this.listMcpTools()
                : text.includes("mcp")
                  ? `mcp servers: ${this.mcpServerCount} meta: ${this.sessionMeta}`
                  : `${modelTag}fake: ${full}`;

    await this.send(params.sessionId, {
      content: { text: reply, type: "text" },
      sessionUpdate: "agent_message_chunk",
    });

    if (text === "switch") {
      const { configOptions } = await this.setSessionConfigOption({
        configId: "model",
        sessionId: params.sessionId,
        value: "fake-fast",
      });

      await this.send(params.sessionId, {
        sessionUpdate: "config_option_update",
        configOptions,
      });
    }

    return { stopReason: "end_turn" };
  }

  private async send(
    sessionId: string,
    update: acp.SessionUpdate
  ): Promise<void> {
    await this.connection.notify(acp.methods.client.session.update, {
      sessionId,
      update,
    });
  }
}

// SAFETY: Node's byte stream implements the SDK's DOM stream contract; only reader overload declarations differ.
const stdin = Readable.toWeb(process.stdin) as ReturnType<
  typeof Readable.toWeb
> &
  ReadableStream<Uint8Array>;

const stream = acp.ndJsonStream(Writable.toWeb(process.stdout), stdin);

const app = acp
  .agent()
  .onRequest(acp.methods.agent.initialize, () => fake.initialize())
  .onRequest(acp.methods.agent.session.new, ({ params }) =>
    fake.newSession(params)
  )
  .onRequest(acp.methods.agent.session.setConfigOption, ({ params }) =>
    fake.setSessionConfigOption(params)
  )
  .onRequest(acp.methods.agent.session.prompt, ({ params }) =>
    fake.prompt(params)
  )
  .onNotification(acp.methods.agent.session.cancel, () => {
    fake.cancel();
  });

const fake = new FakeAgent(app.connect(stream).client);
