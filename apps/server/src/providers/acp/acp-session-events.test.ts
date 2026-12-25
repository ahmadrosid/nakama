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

  // The updates codex-acp 2.5.0 sends for a shell step.
  function runCodexShell(
    command: string,
    chunks: string[],
    status: "completed" | "failed",
    exitCode: number | null
  ) {
    const { ends, handlers, starts } = recorder();
    const mapper = createAcpUpdateMapper(handlers);

    mapper.handle(
      notify({
        _meta: { terminal_info: { cwd: "/w", terminal_id: "c1" } },
        content: [{ terminalId: "c1", type: "terminal" }],
        kind: "execute",
        rawInput: { command, cwd: "/w" },
        sessionUpdate: "tool_call",
        status: "in_progress",
        title: command,
        toolCallId: "c1",
      })
    );

    for (const data of chunks) {
      mapper.handle(
        notify({
          _meta: { terminal_output_delta: { data, terminal_id: "c1" } },
          sessionUpdate: "tool_call_update",
          toolCallId: "c1",
        })
      );
    }

    mapper.handle(
      notify({
        _meta: {
          terminal_exit: {
            exit_code: exitCode,
            signal: null,
            terminal_id: "c1",
          },
        },
        sessionUpdate: "tool_call_update",
        status,
        toolCallId: "c1",
      })
    );

    return { completed: mapper.completedToolCalls(), ends, starts };
  }

  test("a Codex shell step is saved as bash with its command, output and exit code", () => {
    const command = "git commit -m x\ngit push";

    const { completed, ends, starts } = runCodexShell(
      command,
      ["[main 1a2b] x\n", "main -> main\n"],
      "completed",
      0
    );

    const result = { exitCode: 0, stdout: "[main 1a2b] x\nmain -> main\n" };

    expect(starts).toEqual([
      { input: { command, cwd: "/w" }, tool: "bash", toolCallId: "c1" },
    ]);
    expect(ends).toEqual([{ result, tool: "bash", toolCallId: "c1" }]);
    expect(completed).toMatchObject([
      { call: { arguments: { command }, name: "bash" }, result },
    ]);
  });

  test("Codex output that arrives only with the last update is saved", () => {
    const { ends, handlers } = recorder();
    const mapper = createAcpUpdateMapper(handlers);

    mapper.handle(
      notify({
        _meta: { terminal_info: { cwd: "/w", terminal_id: "c1" } },
        rawInput: { command: "make", cwd: "/w" },
        sessionUpdate: "tool_call",
        title: "make",
        toolCallId: "c1",
      })
    );
    mapper.handle(
      notify({
        _meta: {
          terminal_exit: { exit_code: 2, signal: null, terminal_id: "c1" },
          terminal_output_delta: { data: "no rule", terminal_id: "c1" },
        },
        sessionUpdate: "tool_call_update",
        status: "failed",
        toolCallId: "c1",
      })
    );

    expect(ends).toMatchObject([
      { result: { exitCode: 2, stdout: "no rule" }, tool: "bash" },
    ]);
  });

  test("a Codex shell step that never ran is saved as an error", () => {
    const { ends } = runCodexShell("git push", [], "failed", null);

    expect(ends).toMatchObject([
      { result: { error: expect.stringMatching(/./) }, tool: "bash" },
    ]);
  });

  // Codex sends a lone read, search or list command with a title and no input.
  test.each([
    {
      chunks: ["ls: /nope: No such file", " or directory\n"],
      exitCode: 1,
      result: { exitCode: 1, stdout: "ls: /nope: No such file or directory\n" },
      status: "failed" as const,
    },
    {
      chunks: [],
      exitCode: 0,
      result: { exitCode: 0, stdout: "" },
      status: "completed" as const,
    },
    {
      chunks: [],
      exitCode: null,
      result: { error: expect.stringMatching(/./) },
      status: "failed" as const,
    },
  ])(
    "a Codex list step that exits with $exitCode keeps its title, output and exit code",
    ({ chunks, exitCode, result, status }) => {
      const { ends, handlers } = recorder();
      const mapper = createAcpUpdateMapper(handlers);

      mapper.handle(
        notify({
          kind: "read",
          sessionUpdate: "tool_call",
          status: "in_progress",
          title: "List files in 'nope'",
          toolCallId: "c1",
        })
      );

      for (const data of chunks) {
        mapper.handle(
          notify({
            _meta: { terminal_output_delta: { data, terminal_id: "c1" } },
            sessionUpdate: "tool_call_update",
            toolCallId: "c1",
          })
        );
      }

      mapper.handle(
        notify({
          rawOutput: { exit_code: exitCode },
          sessionUpdate: "tool_call_update",
          status,
          toolCallId: "c1",
        })
      );

      // The saved step holds the same result as the live one.
      expect(mapper.completedToolCalls()[0]?.result).toBe(ends[0]?.result);
      expect(ends).toMatchObject([{ result, tool: "List files in 'nope'" }]);
    }
  );

  test("a Codex shell step with huge output keeps a bounded end of it", () => {
    const { ends } = runCodexShell(
      "make",
      [...Array.from({ length: 50 }, () => "x".repeat(4000)), "last line"],
      "completed",
      0
    );

    expect(JSON.stringify(ends).length).toBeLessThan(33_000);
    expect(ends).toMatchObject([
      { result: { exitCode: 0, stdout: expect.stringMatching(/last line$/) } },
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
