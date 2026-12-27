/**
 * Minimal ACP agent for tests. Run it as a child process over stdio:
 *   bun apps/server/src/testing/acp-fake-agent.ts
 *
 * Prompt text picks the behavior:
 *   - "approve <server> <tool>" asks to run an MCP tool as Codex does, and
 *     "approve command" to run a shell command; the reply is the answer
 *   - "claude-approve <tool>" asks to run a tool as Claude does
 *   - "sign-in <id> <url>" asks the client to open a page, as claude-agent-acp
 *     does after `/mcp reconnect`; the reply is the client's action
 *   - "tool"  sends a tool_call and a completed tool_call_update first
 *   - "mcp-tools" asks the Nakama MCP endpoint for its tools and reports them
 *   - "mcp"   reports how many MCP servers the session was created with, its _meta,
 *     and the servers in its OpenCode config
 *   - "thought" sends a thought chunk before the reply
 *   - "env"   lists which secret-shaped env vars the agent process can see
 *   - "cwd"   reports the folder the session was created in
 *   - anything else echoes the prompt back
 *
 * It lists one slash command, "review", just after a session starts, as
 * Claude Code does. With --no-commands it lists none.
 *
 * With --modes, it offers Codex's access modes and starts in "agent".
 *
 * With --plan, it plans as Codex does: it starts in "agent-full-access", offers
 * the "read-only" mode and the "plan" collaboration mode, and names both in its
 * replies. "submit-plan" asks to approve a plan ("then-fail" ends that turn
 * with an error, as Claude Code can, "silent" writes no text, and "twice" asks
 * two times), "reply-plan" replies with one, "reply-questions" with a numbered
 * list, and "edit-file" asks to edit a file in its folder. "wait-300" waits
 * that many milliseconds first, also after a cancel. --stuck-plan answers a
 * change to plan mode without making it.
 *
 * With --hang-model-switch, a model change never answers. With
 * --hang-old-model, it lists "Mini 1" before "Mini 2", and only a change to
 * "Mini 1" never answers. With --refuse-new-models, it lists "Mini 1" to
 * "Mini 4" and refuses "Mini 3" and "Mini 4".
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
        ...(process.argv.includes("--hang-old-model")
          ? [
              { name: "Mini 1", value: "fake-mini-1" },
              { name: "Mini 2", value: "fake-mini-2" },
            ]
          : []),
        ...(process.argv.includes("--refuse-new-models")
          ? [4, 3, 2, 1].map((version) => ({
              name: `Mini ${version}`,
              value: `fake-mini-${version}`,
            }))
          : []),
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
    ...(process.argv.includes("--modes")
      ? [
          {
            category: "mode",
            currentValue: "agent",
            id: "mode",
            name: "Mode",
            options: [
              { name: "Auto review", value: "agent" },
              { name: "Full access", value: "agent-full-access" },
            ],
            type: "select" as const,
          },
        ]
      : []),
  ];
}

/** Codex's access and collaboration modes, and the plan mode of the others. */
function planConfigOptions(): acp.SessionConfigOption[] {
  return [
    {
      category: "mode",
      currentValue: "agent-full-access",
      id: "mode",
      name: "Mode",
      options: [
        { name: "Read-only", value: "read-only" },
        { name: "Plan", value: "plan" },
        { name: "Full access", value: "agent-full-access" },
      ],
      type: "select",
    },
    {
      category: "collaboration_mode",
      currentValue: "default",
      id: "collaboration_mode",
      name: "Collaboration mode",
      options: [
        { name: "Default", value: "default" },
        { name: "Plan", value: "plan" },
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
  private clientOpensUrls = false;
  private cwd = "";
  private mcpServerCount = 0;
  private sessionMeta = "";
  private mcpUrl = "";
  private configOptions = [
    ...initialConfigOptions(),
    ...(process.argv.includes("--plan") ? planConfigOptions() : []),
  ];
  private readonly sessionIds: string[] = [];

  constructor(private readonly connection: acp.AgentContext) {}

  async initialize(
    params: acp.InitializeRequest
  ): Promise<acp.InitializeResponse> {
    this.clientOpensUrls = Boolean(params.clientCapabilities?.elicitation?.url);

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

    if (!process.argv.includes("--no-commands")) {
      setTimeout(() => {
        void this.send(sessionId, {
          availableCommands: [
            { description: "Review the changes", name: "review" },
          ],
          sessionUpdate: "available_commands_update",
        });
      }, 0);
    }

    return { configOptions: this.configOptions, sessionId };
  }

  async setSessionConfigOption(
    params: acp.SetSessionConfigOptionRequest
  ): Promise<acp.SetSessionConfigOptionResponse> {
    if (
      params.configId === "model" &&
      (process.argv.includes("--hang-model-switch") ||
        (process.argv.includes("--hang-old-model") &&
          params.value === "fake-mini-1"))
    ) {
      return new Promise(() => undefined);
    }

    // Like Claude Code on a plan without the model: the switch is refused.
    if (
      (process.argv.includes("--refuse-smart-model") &&
        params.value === "fake-smart") ||
      (process.argv.includes("--refuse-new-models") &&
        ["fake-mini-3", "fake-mini-4"].includes(String(params.value))) ||
      (process.argv.includes("--refuse-model-switch") &&
        params.configId === "model")
    ) {
      throw acp.RequestError.internalError({ details: "model not changed" });
    }

    if (process.argv.includes("--stuck-plan") && params.value === "plan") {
      return { configOptions: this.configOptions };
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

    if (process.argv.includes("--plan")) {
      await this.send(params.sessionId, {
        content: {
          text: await this.planReply(params.sessionId, text),
          type: "text",
        },
        sessionUpdate: "agent_message_chunk",
      });

      return { stopReason: "end_turn" };
    }

    if (text.includes("thought")) {
      await this.send(params.sessionId, {
        content: { text: "thinking about it", type: "text" },
        sessionUpdate: "agent_thought_chunk",
      });
    }

    const [approve, server = "", tool] = text.split(" ");

    if (approve === "approve") {
      await this.send(params.sessionId, {
        content: {
          text: await this.askLikeCodex(params.sessionId, server, tool),
          type: "text",
        },
        sessionUpdate: "agent_message_chunk",
      });

      return { stopReason: "end_turn" };
    }

    if (approve === "claude-approve" || approve === "sign-in") {
      await this.send(params.sessionId, {
        content: {
          text:
            approve === "sign-in"
              ? await this.askToSignIn(params.sessionId, server, tool ?? "")
              : await this.askLikeClaude(params.sessionId, server),
          type: "text",
        },
        sessionUpdate: "agent_message_chunk",
      });

      return { stopReason: "end_turn" };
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

    const opencodeConfig = process.env.OPENCODE_CONFIG_CONTENT;

    const reply = text.includes("cwd")
      ? `${modelTag}cwd: ${this.cwd}`
      : text.includes("env")
        ? `env: ${ENV_PROBE.filter((key) => process.env[key]).join(",")}`
        : text.includes("mcp-tools")
          ? await this.listMcpTools()
          : text.includes("mcp")
            ? `mcp servers: ${this.mcpServerCount} meta: ${this.sessionMeta}${opencodeConfig ? ` config: ${opencodeConfig}` : ""}`
            : `${modelTag}fake: ${text}`;

    await this.send(params.sessionId, {
      content: { text: reply, type: "text" },
      sessionUpdate: "agent_message_chunk",
    });

    return { stopReason: "end_turn" };
  }

  private async planReply(sessionId: string, text: string): Promise<string> {
    const modes = this.configOptions
      .filter(({ id }) => id === "mode" || id === "collaboration_mode")
      .map(({ currentValue }) => currentValue)
      .join("/");

    await Bun.sleep(Number(/wait-(\d+)/.exec(text)?.[1] ?? 0));

    if (text.includes("reply-plan")) {
      return "I read the code.\n\n# Plan\n\n1. Reply step";
    }

    if (text.includes("reply-questions")) {
      return "1. Which database?\n2. Which port?";
    }

    const submits = text.includes("submit-plan");

    if (!(submits || text.includes("edit-file"))) {
      return `${modes} ${text}`;
    }

    const toolCallId = `step-${crypto.randomUUID()}`;

    const { outcome } = await this.connection.request(
      acp.methods.client.session.requestPermission,
      {
        options: [
          { kind: "allow_once", name: "Yes", optionId: "yes" },
          { kind: "reject_once", name: "No", optionId: "no" },
        ],
        sessionId,
        toolCall: submits
          ? {
              kind: "switch_mode",
              rawInput: { plan: "## Goal\n\nAdd a page.\n" },
              title: "Implement this plan?",
              toolCallId,
            }
          : {
              kind: "edit",
              locations: [{ path: `${this.cwd}/a.txt` }],
              toolCallId,
            },
      }
    );

    const answer =
      outcome.outcome === "selected" ? outcome.optionId : outcome.outcome;

    if (submits) {
      await this.send(sessionId, {
        rawOutput: "The user refused.",
        sessionUpdate: "tool_call_update",
        status: "failed",
        toolCallId,
      });
    }

    if (text.includes("twice")) {
      return this.planReply(sessionId, text.replace("twice", ""));
    }

    if (text.includes("silent")) {
      return "";
    }

    if (text.includes("then-fail")) {
      throw acp.RequestError.internalError();
    }

    return `${modes} ${submits ? "plan" : "edit"}: ${answer}`;
  }

  private async askToSignIn(
    sessionId: string,
    elicitationId: string,
    url: string
  ): Promise<string> {
    if (!this.clientOpensUrls) {
      return "unsupported";
    }

    const { action } = await this.connection.request(
      acp.methods.client.elicitation.create,
      { elicitationId, message: "Sign in", mode: "url", sessionId, url }
    );

    return action;
  }

  private async askLikeClaude(
    sessionId: string,
    toolName: string
  ): Promise<string> {
    const { outcome } = await this.connection.request(
      acp.methods.client.session.requestPermission,
      {
        options: [
          { kind: "allow_once", name: "Allow", optionId: "allow_once" },
          { kind: "reject_once", name: "Reject", optionId: "reject" },
        ],
        sessionId,
        toolCall: {
          _meta: { claudeCode: { toolName } },
          toolCallId: `toolu-${crypto.randomUUID()}`,
        },
      }
    );

    return outcome.outcome === "selected" ? outcome.optionId : outcome.outcome;
  }

  /** Codex's requests, as recorded from codex-acp 2.5.0. */
  private async askLikeCodex(
    sessionId: string,
    server: string,
    tool?: string
  ): Promise<string> {
    const toolCallId = `exec-${crypto.randomUUID()}`;
    const command = { command: "mcp.nakama.echo_tool", cwd: this.cwd };

    await this.send(sessionId, {
      ...(tool && { _meta: { is_mcp_tool_call: true } }),
      kind: "execute",
      rawInput: tool ? { arguments: {}, server, tool } : command,
      sessionUpdate: "tool_call",
      status: "in_progress",
      title: tool ? `mcp.${server}.${tool}` : command.command,
      toolCallId,
    });

    const { outcome } = await this.connection.request(
      acp.methods.client.session.requestPermission,
      {
        ...(tool && { _meta: { is_mcp_tool_approval: true } }),
        options: [
          { kind: "allow_once", name: "Allow", optionId: "allow_once" },
          { kind: "allow_always", name: "Always", optionId: "allow_always" },
          { kind: "reject_once", name: "Cancel", optionId: "cancel" },
        ],
        sessionId,
        toolCall: { kind: "execute", status: "pending", toolCallId },
      }
    );

    return outcome.outcome === "selected" ? outcome.optionId : outcome.outcome;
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
  .onRequest(acp.methods.agent.initialize, ({ params }) =>
    fake.initialize(params)
  )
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
