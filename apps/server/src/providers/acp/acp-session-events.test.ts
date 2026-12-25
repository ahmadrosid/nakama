import { describe, expect, test } from "bun:test";
import type * as acp from "@agentclientprotocol/sdk";
import type { StreamChatHandlers } from "@nakama/core";
import { createAcpUpdateMapper } from "./acp-session-events";

function recorder() {
  const starts: Array<{ input: unknown; tool: string; toolCallId: string }> =
    [];

  const ends: Array<{ result: unknown; tool: string; toolCallId: string }> = [];

  const handlers: StreamChatHandlers = {
    onChunk: () => {},
    onToolEnd: (event) => {
      ends.push(event);
    },
    onToolStart: (event) => {
      starts.push(event);
    },
  };

  return { ends, handlers, starts };
}

function notify(update: acp.SessionUpdate): acp.SessionNotification {
  return { sessionId: "s", update };
}

describe("ACP tool steps", () => {
  test("a Nakama MCP tool shows under its Nakama name, with its input and result", () => {
    const { ends, handlers, starts } = recorder();
    const mapper = createAcpUpdateMapper(handlers);

    mapper.handle(
      notify({
        _meta: {
          claudeCode: { toolName: "mcp__nakama__knowledge_base_search" },
        },
        kind: "other",
        rawInput: {},
        sessionUpdate: "tool_call",
        status: "pending",
        title: "mcp__nakama__knowledge_base_search",
        toolCallId: "t1",
      })
    );
    expect(starts).toHaveLength(0);

    mapper.handle(
      notify({
        _meta: {
          claudeCode: { toolName: "mcp__nakama__knowledge_base_search" },
        },
        rawInput: { query: "ACP" },
        sessionUpdate: "tool_call_update",
        toolCallId: "t1",
      })
    );
    mapper.handle(
      notify({
        _meta: {
          claudeCode: { toolName: "mcp__nakama__knowledge_base_search" },
        },
        rawOutput: [{ text: '{"matchCount":0}', type: "text" }],
        sessionUpdate: "tool_call_update",
        status: "completed",
        toolCallId: "t1",
      })
    );

    expect(starts).toEqual([
      {
        input: { query: "ACP" },
        tool: "knowledge_base_search",
        toolCallId: "t1",
      },
    ]);
    expect(ends).toEqual([
      {
        result: { matchCount: 0 },
        tool: "knowledge_base_search",
        toolCallId: "t1",
      },
    ]);
  });

  test("a Codex save_artifact call shows as save_artifact with the path and size it saved", () => {
    const { ends, handlers, starts } = recorder();
    const mapper = createAcpUpdateMapper(handlers);
    const path = "/w/artifacts/q3.html";

    mapper.handle(
      notify({
        kind: "other",
        rawInput: {
          arguments: { content: "<html></html>", path: "artifacts/q3.html" },
          server: "nakama",
          tool: "save_artifact",
        },
        sessionUpdate: "tool_call",
        status: "in_progress",
        title: "mcp.nakama.save_artifact",
        toolCallId: "c1",
      })
    );
    mapper.handle(
      notify({
        rawOutput: {
          error: null,
          result: {
            _meta: null,
            content: [
              {
                text: JSON.stringify({ bytesWritten: 13, path }),
                type: "text",
              },
            ],
            structuredContent: null,
          },
        },
        sessionUpdate: "tool_call_update",
        status: "completed",
        title: "mcp.nakama.save_artifact",
        toolCallId: "c1",
      })
    );

    expect(starts).toEqual([
      {
        input: { content: "<html></html>", path: "artifacts/q3.html" },
        tool: "save_artifact",
        toolCallId: "c1",
      },
    ]);
    expect(ends).toEqual([
      {
        result: { bytesWritten: 13, path },
        tool: "save_artifact",
        toolCallId: "c1",
      },
    ]);
    expect(mapper.completedToolCalls()[0]?.call.name).toBe("save_artifact");
  });

  test("a screenshot step keeps its text and drops the picture", () => {
    const { ends, handlers } = recorder();

    createAcpUpdateMapper(handlers).handle(
      notify({
        _meta: { claudeCode: { toolName: "mcp__nakama__code_simulator" } },
        rawInput: { action: "screenshot" },
        rawOutput: [
          { text: '{"content":"a screen"}', type: "text" },
          { data: "anBlZw==", mimeType: "image/jpeg", type: "image" },
        ],
        sessionUpdate: "tool_call_update",
        status: "completed",
        toolCallId: "t1",
      })
    );

    expect(ends).toMatchObject([
      { result: { content: "a screen" }, tool: "code_simulator" },
    ]);
  });

  test("a Codex screenshot step drops the picture too", () => {
    const { ends, handlers } = recorder();

    createAcpUpdateMapper(handlers).handle(
      notify({
        rawInput: {
          arguments: { action: "screenshot" },
          server: "nakama",
          tool: "code_simulator",
        },
        rawOutput: {
          error: null,
          result: {
            _meta: null,
            content: [
              { text: '{"content":"a screen"}', type: "text" },
              { data: "anBlZw==", mimeType: "image/jpeg", type: "image" },
            ],
            structuredContent: null,
          },
        },
        sessionUpdate: "tool_call_update",
        status: "completed",
        title: "mcp.nakama.code_simulator",
        toolCallId: "c1",
      })
    );

    expect(ends).toMatchObject([
      { result: { content: "a screen" }, tool: "code_simulator" },
    ]);
  });

  test("an OpenCode screenshot step shows the tool's result without the picture", () => {
    const { ends, handlers, starts } = recorder();
    const mapper = createAcpUpdateMapper(handlers);

    const first = {
      kind: "other" as const,
      name: "nakama_code_simulator",
      rawInput: {},
      sessionUpdate: "tool_call" as const,
      status: "pending" as const,
      title: "nakama_code_simulator",
      toolCallId: "c1",
    };

    mapper.handle(notify(first));
    mapper.handle(
      notify({
        rawInput: { action: "screenshot" },
        sessionUpdate: "tool_call_update",
        status: "in_progress",
        title: "nakama_code_simulator",
        toolCallId: "c1",
      })
    );
    mapper.handle(
      notify({
        content: [
          {
            content: { text: '{"content":"a screen"}', type: "text" },
            type: "content",
          },
          {
            content: {
              data: "anBlZw==",
              mimeType: "image/jpeg",
              type: "image",
            },
            type: "content",
          },
        ],
        rawOutput: { metadata: { truncated: false } },
        sessionUpdate: "tool_call_update",
        status: "completed",
        toolCallId: "c1",
      })
    );

    expect(starts).toEqual([
      {
        input: { action: "screenshot" },
        tool: "code_simulator",
        toolCallId: "c1",
      },
    ]);
    expect(ends).toEqual([
      {
        result: { content: "a screen" },
        tool: "code_simulator",
        toolCallId: "c1",
      },
    ]);
  });

  test("an OpenCode shell step starts with its command, not with its folder", () => {
    const { ends, handlers, starts } = recorder();
    const mapper = createAcpUpdateMapper(handlers);

    const first = {
      kind: "execute" as const,
      name: "shell",
      rawInput: { cwd: "/w" },
      sessionUpdate: "tool_call" as const,
      status: "pending" as const,
      title: "shell",
      toolCallId: "c1",
    };

    mapper.handle(notify(first));
    expect(starts).toEqual([]);

    mapper.handle(
      notify({
        rawInput: { command: "ls", cwd: "/w" },
        sessionUpdate: "tool_call_update",
        status: "in_progress",
        title: "ls",
        toolCallId: "c1",
      })
    );
    mapper.handle(
      notify({
        content: [
          { content: { text: "no such file", type: "text" }, type: "content" },
        ],
        rawOutput: { metadata: { exit: 2, status: "completed" } },
        sessionUpdate: "tool_call_update",
        status: "completed",
        toolCallId: "c1",
      })
    );

    expect(starts).toEqual([
      { input: { command: "ls", cwd: "/w" }, tool: "bash", toolCallId: "c1" },
    ]);
    expect(ends).toEqual([
      {
        result: { exitCode: 2, stdout: "no such file" },
        tool: "bash",
        toolCallId: "c1",
      },
    ]);
  });

  test("a failed Codex MCP call keeps its error", () => {
    const { ends, handlers } = recorder();
    const mapper = createAcpUpdateMapper(handlers);

    mapper.handle(
      notify({
        rawOutput: { error: { message: "denied" }, result: null },
        sessionUpdate: "tool_call_update",
        status: "failed",
        title: "mcp.nakama.save_artifact",
        toolCallId: "c2",
      })
    );

    expect(ends).toEqual([
      { result: { error: "denied" }, tool: "save_artifact", toolCallId: "c2" },
    ]);
  });

  test("a Claude Bash call shows as bash with its command, not as Terminal", () => {
    const { starts, handlers } = recorder();
    const mapper = createAcpUpdateMapper(handlers);

    mapper.handle(
      notify({
        _meta: { claudeCode: { toolName: "Bash" } },
        kind: "execute",
        rawInput: {},
        sessionUpdate: "tool_call",
        status: "pending",
        title: "Terminal",
        toolCallId: "b1",
      })
    );
    mapper.handle(
      notify({
        _meta: { claudeCode: { toolName: "Bash" } },
        rawInput: { command: "echo hello" },
        sessionUpdate: "tool_call_update",
        title: "echo hello",
        toolCallId: "b1",
      })
    );

    expect(starts).toEqual([
      { input: { command: "echo hello" }, tool: "bash", toolCallId: "b1" },
    ]);
  });

  test("a Nakama read keeps the path under the key Nakama reads", () => {
    const { starts, handlers } = recorder();
    const mapper = createAcpUpdateMapper(handlers);

    mapper.handle(
      notify({
        _meta: { claudeCode: { toolName: "mcp__nakama__read_file" } },
        rawInput: { path: "acp-edit-check.md" },
        sessionUpdate: "tool_call_update",
        toolCallId: "r1",
      })
    );

    expect(starts).toEqual([
      {
        input: { path: "acp-edit-check.md" },
        tool: "read_file",
        toolCallId: "r1",
      },
    ]);
  });

  test("a step that completes without input still shows once", () => {
    const { ends, starts, handlers } = recorder();
    const mapper = createAcpUpdateMapper(handlers);

    mapper.handle(
      notify({
        _meta: { claudeCode: { toolName: "mcp__nakama__web_fetch" } },
        rawOutput: "ok",
        sessionUpdate: "tool_call_update",
        status: "completed",
        toolCallId: "w1",
      })
    );

    expect(starts).toEqual([
      { input: {}, tool: "web_fetch", toolCallId: "w1" },
    ]);
    expect(ends).toEqual([
      { result: "ok", tool: "web_fetch", toolCallId: "w1" },
    ]);
  });
});
