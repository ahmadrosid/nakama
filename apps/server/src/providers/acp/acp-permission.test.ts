import { afterEach, describe, expect, test } from "bun:test";
import type * as acp from "@agentclientprotocol/sdk";
import type { ToolContext, ToolDefinition } from "@nakama/core";
import {
  type CodexMcpCalls,
  isNakamaToolPermission,
  opencodeMcpEnv,
  setAcpToolAccess,
  trackCodexMcpCall,
} from "./acp-mcp-tools";

const echoTool: ToolDefinition = {
  description: "Echo",
  name: "echo_tool",
  run: async () => ({}),
};

const context: ToolContext = {};

type Request = Pick<acp.RequestPermissionRequest, "_meta" | "toolCall">;

function permissionFor(toolName: string): Request {
  return {
    toolCall: { _meta: { claudeCode: { toolName } }, toolCallId: "call-1" },
  };
}

const allowed = (
  key: string,
  request: Request,
  calls: CodexMcpCalls = new Map()
) => isNakamaToolPermission(key, request, calls);

describe("ACP permission requests", () => {
  test("approves a Nakama tool the chat was given", () => {
    const key = `permission-${crypto.randomUUID()}`;
    setAcpToolAccess(key, [echoTool], context);

    expect(allowed(key, permissionFor("mcp__nakama__echo_tool"))).toBe(true);
  });

  test("does not approve a Nakama tool the chat was not given", () => {
    const key = `permission-${crypto.randomUUID()}`;
    setAcpToolAccess(key, [echoTool], context);

    expect(allowed(key, permissionFor("mcp__nakama__delete_all"))).toBe(false);
  });

  test("does not approve shell or file requests", () => {
    const key = `permission-${crypto.randomUUID()}`;
    setAcpToolAccess(key, [echoTool], context);

    expect(allowed(key, permissionFor("Bash"))).toBe(false);
    expect(allowed(key, permissionFor("mcp__other__echo_tool"))).toBe(false);
  });

  test("does not approve for a chat without tool access", () => {
    expect(
      allowed(
        `unknown-${crypto.randomUUID()}`,
        permissionFor("mcp__nakama__echo_tool")
      )
    ).toBe(false);
  });

  test("a Codex request needs an open Nakama step with the same ID", () => {
    const key = `permission-${crypto.randomUUID()}`;
    setAcpToolAccess(key, [echoTool], context);
    const calls: CodexMcpCalls = new Map();

    const request: Request = {
      _meta: { is_mcp_tool_approval: true },
      toolCall: { kind: "execute", status: "pending", toolCallId: "exec-1" },
    };

    const step: acp.SessionUpdate = {
      _meta: { is_mcp_tool_call: true },
      rawInput: { arguments: {}, server: "nakama", tool: "echo_tool" },
      sessionUpdate: "tool_call",
      title: "mcp.nakama.echo_tool",
      toolCallId: "exec-1",
    };

    expect(allowed(key, request, calls)).toBe(false);

    trackCodexMcpCall(calls, step);
    expect(allowed(key, request, calls)).toBe(true);
    // Without the mark, it is a request for something else.
    expect(allowed(key, { toolCall: request.toolCall }, calls)).toBe(false);

    // Another step takes the ID over.
    trackCodexMcpCall(calls, {
      ...step,
      rawInput: { arguments: {}, server: "other", tool: "echo_tool" },
    });
    expect(allowed(key, request, calls)).toBe(false);

    trackCodexMcpCall(calls, step);
    trackCodexMcpCall(calls, {
      sessionUpdate: "tool_call_update",
      status: "completed",
      toolCallId: "exec-1",
    });
    expect(allowed(key, request, calls)).toBe(false);
  });

  test("an OpenCode request counts by its tool name, never by its title", () => {
    const key = `permission-${crypto.randomUUID()}`;
    setAcpToolAccess(key, [echoTool], context);

    // As recorded from OpenCode 2.5.1.
    const ask = (name: string | undefined, title: string, rawInput = {}) =>
      allowed(key, {
        toolCall: {
          kind: "other",
          rawInput,
          status: "pending",
          title,
          toolCallId: "call_1",
          ...(name && { name }),
        },
      });

    expect(ask("nakama_echo_tool", "nakama_echo_tool")).toBe(true);
    expect(ask("nakama_delete_all", "nakama_delete_all")).toBe(false);
    expect(ask("other_echo_tool", "other_echo_tool")).toBe(false);
    expect(ask("shell", "nakama_echo_tool")).toBe(false);
    expect(ask(undefined, "nakama_echo_tool")).toBe(false);
    // Its code can call any server's tools.
    expect(
      ask("execute", "execute", {
        code: "return await tools.nakama.echo_tool({})",
      })
    ).toBe(false);
  });
});

describe("OpenCode MCP config", () => {
  const saved = process.env.OPENCODE_CONFIG_CONTENT;

  afterEach(() => {
    if (saved === undefined) {
      delete process.env.OPENCODE_CONFIG_CONTENT;
    } else {
      process.env.OPENCODE_CONFIG_CONTENT = saved;
    }
  });

  const configWith = (inherited: string) => {
    process.env.OPENCODE_CONFIG_CONTENT = inherited;

    return JSON.parse(
      opencodeMcpEnv(`config-${crypto.randomUUID()}`).OPENCODE_CONFIG_CONTENT ??
        ""
    );
  };

  test("keeps the config the server already has, in both forms", () => {
    expect(
      configWith('{ "model": "a/b", /* mine */ "mcp": { "docs": {} } }')
    ).toMatchObject({
      mcp: { docs: {}, nakama: { codemode: false } },
      model: "a/b",
    });

    expect(
      configWith('{ "mcp": { "servers": { "docs": {} } } }')
    ).toMatchObject({
      mcp: { servers: { docs: {}, nakama: { codemode: false } } },
    });
  });
});
