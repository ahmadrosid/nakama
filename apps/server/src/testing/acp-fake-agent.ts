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
 *   - "cwd"   reports the folder the session was created in
 *   - anything else echoes the prompt back
 *
 * With --hang-model-switch, a model change never answers.
 */
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";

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
        ...(process.argv.includes("--refuse-smart-model")
          ? [{ name: "Mini", value: "fake-mini" }]
          : []),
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
  private cwd = "";
  private mcpServerCount = 0;
  private sessionMeta = "";
  private mcpUrl = "";
  private configOptions = initialConfigOptions();
  private readonly sessionIds: string[] = [];

  constructor(private readonly connection: acp.AgentContext) {}

  async initialize(): Promise<acp.InitializeResponse> {
    return {
      agentCapabilities: {},
      authMethods: [],
      protocolVersion: acp.PROTOCOL_VERSION,
    };
  }

  async newSession(
    params: acp.NewSessionRequest
  ): Promise<acp.NewSessionResponse> {
    this.cwd = params.cwd;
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

    // Like Claude Code on a plan without the model: the switch is refused.
    if (
      (process.argv.includes("--refuse-smart-model") &&
        params.value === "fake-smart") ||
      (process.argv.includes("--refuse-model-switch") &&
        params.configId === "model")
    ) {
      throw acp.RequestError.internalError({ details: "model not changed" });
    }

    this.configOptions = this.configOptions.map((option) =>
      option.id === params.configId && option.type === "select"
        ? { ...option, currentValue: String(params.value) }
        : option
    );

    return { configOptions: this.configOptions };
  }

  private currentModel(): string {
    const model = this.configOptions.find((option) => option.id === "model");

    return model?.type === "select" ? String(model.currentValue) : "";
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
    const text = params.prompt
      .map((block) => (block.type === "text" ? block.text : ""))
      .join("");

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

    const modelTag = this.currentModel() === "fake-smart" ? "[smart] " : "";

    const reply = text.includes("cwd")
      ? `${modelTag}cwd: ${this.cwd}`
      : text.includes("env")
        ? `env: ${ENV_PROBE.filter((key) => process.env[key]).join(",")}`
        : text.includes("mcp-tools")
          ? await this.listMcpTools()
          : text.includes("mcp")
            ? `mcp servers: ${this.mcpServerCount} meta: ${this.sessionMeta}`
            : `${modelTag}fake: ${text}`;

    await this.send(params.sessionId, {
      content: { text: reply, type: "text" },
      sessionUpdate: "agent_message_chunk",
    });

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

// Nothing handles session/cancel: the fake agent answers each prompt before returning.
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
  );

const fake = new FakeAgent(app.connect(stream).client);
