import { describe, expect, test } from "bun:test";
import type * as acp from "@agentclientprotocol/sdk";
import type { ToolContext, ToolDefinition } from "@nakama/core";
import {
  type CodexMcpCalls,
  isNakamaToolPermission,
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
});
