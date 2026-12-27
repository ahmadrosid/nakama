import type * as acp from "@agentclientprotocol/sdk";
import type { JsonValue, StreamChatHandlers, ToolCall } from "@nakama/core";
import { z } from "zod";
import { readRecord } from "../shared";

const NAKAMA_MCP_PREFIX = "mcp__nakama__";

// Codex names an MCP step `mcp.nakama.<tool>` and wraps its input as
// `{ server, tool, arguments }`.
const CODEX_NAKAMA_MCP_PREFIX = "mcp.nakama.";

/** Claude's built-in tools, mapped to the names Nakama's step cards already know. */
const BUILT_IN_TOOLS = new Map([
  ["Bash", "bash"],
  ["Edit", "edit_file"],
  ["ExitPlanMode", "write_plan"],
  ["Glob", "search_files"],
  ["Grep", "search_files"],
  ["Read", "read_file"],
  ["Write", "write_file"],
]);

// OpenCode names an MCP step `nakama_<tool>` in `name`, on its first update only.
const opencodeNakamaStepSchema = z.object({
  name: z.templateLiteral(["nakama_", z.string().min(1)]),
});

// Its shell step has the command as its title.
const opencodeShellStepSchema = z.object({ name: z.enum(["bash", "shell"]) });

// Codex sends a command's output only in `_meta`. A step with `terminal_info` is
// a shell step; its title is the command, not a tool name. A lone read, search or
// list command has no `terminal_info` and no command, only a title.
const codexShellStepSchema = z.object({
  _meta: z.object({ terminal_info: z.looseObject({}) }),
});

const codexOutputSchema = z.object({
  _meta: z.object({ terminal_output_delta: z.object({ data: z.string() }) }),
});

const codexExitCode = z.object({ exit_code: z.number().nullable() });

const codexExitSchema = z.union([
  z
    .object({ _meta: z.object({ terminal_exit: codexExitCode }) })
    .transform((update) => update._meta.terminal_exit.exit_code),
  z
    .object({ rawOutput: codexExitCode.strict() })
    .transform((update) => update.rawOutput.exit_code),
]);

/** Same size as Nakama's own `bash` keeps. */
const MAX_OUTPUT_CHARS = 32_000;

interface ToolRecord {
  /** A Codex command: the end of the output it sent so far. */
  codexOutput?: { stdout: string; truncated: boolean };
  /** A Codex step with its command as the title. */
  codexShell?: boolean;
  input: Record<string, JsonValue>;
  /** An OpenCode step: its result is in `content`, not in `rawOutput`. */
  opencode?: boolean;
  started: boolean;
  /** Text the agent wrote before this step, so the step can be saved after it. */
  textBefore: string;
  tool: string;
}

/**
 * Turns the ACP `session/update` stream into the handler calls the chat loop
 * already renders. The agent names a tool in `_meta.claudeCode.toolName`
 * (for example `mcp__nakama__read_file` or `Bash`), and its input often arrives
 * on a later update, so a step starts once its input is known.
 */
export function createAcpUpdateMapper(handlers: StreamChatHandlers) {
  const tools = new Map<string, ToolRecord>();
  /** Plan steps that already ended with their plan. The agent ends them again, as refused. */
  const planSteps = new Set<string>();

  const completed: Array<{
    call: ToolCall;
    result: unknown;
    textBefore: string;
  }> = [];

  let assistantText = "";
  // Text since the last tool step. The final answer is what is left after the last step.
  let segmentText = "";

  function start(toolCallId: string, record: ToolRecord): void {
    if (record.started) {
      return;
    }

    record.started = true;
    record.textBefore = segmentText;
    segmentText = "";
    handlers.onToolStart?.({
      input: record.input,
      tool: record.tool,
      toolCallId,
    });
  }

  function remember(update: acp.ToolCall | acp.ToolCallUpdate): ToolRecord {
    const record = tools.get(update.toolCallId) ?? {
      input: {},
      started: false,
      textBefore: "",
      tool: "tool",
    };

    const opencode = opencodeNakamaStepSchema.safeParse(update);

    if (opencode.success) {
      record.opencode = true;
      record.tool = opencode.data.name.slice("nakama_".length);
    } else if (opencodeShellStepSchema.safeParse(update).success) {
      record.opencode = true;
      record.tool = "bash";
    } else if (codexShellStepSchema.safeParse(update).success) {
      record.codexShell = true;
      record.tool = "bash";
    } else if (!(record.opencode || record.codexShell)) {
      const acpName = claudeToolName(update) ?? update.title ?? record.tool;
      record.tool = toNakamaToolName(acpName);
    }

    const output = codexOutputSchema.safeParse(update);

    if (output.success) {
      const stdout =
        (record.codexOutput?.stdout ?? "") +
        output.data._meta.terminal_output_delta.data;

      // Keep the end: it holds the error, or the result of the last command.
      record.codexOutput = {
        stdout: stdout.slice(-MAX_OUTPUT_CHARS),
        truncated:
          record.codexOutput?.truncated || stdout.length > MAX_OUTPUT_CHARS,
      };
    }

    const input = unwrapCodexMcpInput(readRecord(update.rawInput));

    if (Object.keys(input).length > 0) {
      record.input = toNakamaInput(record.tool, input);
    }

    tools.set(update.toolCallId, record);

    return record;
  }

  function addText(text: string): void {
    assistantText += text;
    segmentText += text;
    handlers.onChunk(text);
  }

  return {
    /** Shows the agent's plan as the step Nakama's own `write_plan` makes. */
    addPlan(toolCallId: string, plan: string): void {
      const record: ToolRecord = {
        input: {},
        started: false,
        textBefore: "",
        ...tools.get(toolCallId),
        tool: "write_plan",
      };

      const result = { plan };

      start(toolCallId, record);
      handlers.onToolEnd?.({ result, tool: record.tool, toolCallId });
      completed.push({
        call: { arguments: record.input, id: toolCallId, name: record.tool },
        result,
        textBefore: record.textBefore,
      });
      planSteps.add(toolCallId);
      tools.delete(toolCallId);
    },

    addText,

    assistantText: () => assistantText,

    completedToolCalls: () => completed,

    finalText: () => segmentText,

    handle(notification: acp.SessionNotification): void {
      const update = notification.update;

      switch (update.sessionUpdate) {
        case "agent_message_chunk": {
          if (update.content.type !== "text") {
            return;
          }

          addText(update.content.text);

          return;
        }

        case "agent_thought_chunk": {
          if (update.content.type === "text") {
            handlers.onThinking?.(update.content.text);
          }

          return;
        }

        case "tool_call": {
          if (planSteps.has(update.toolCallId)) {
            return;
          }

          const record = remember(update);

          if (hasStepInput(record.input)) {
            start(update.toolCallId, record);
          }

          return;
        }

        case "tool_call_update": {
          if (planSteps.has(update.toolCallId)) {
            return;
          }

          const record = remember(update);

          if (hasStepInput(record.input)) {
            start(update.toolCallId, record);
          }

          if (update.status !== "completed" && update.status !== "failed") {
            return;
          }

          start(update.toolCallId, record);

          const codexExit = codexExitSchema.safeParse(update);
          let result: unknown;

          if (record.codexShell || record.codexOutput || codexExit.success) {
            result = codexCommandResult(
              codexExit.data ?? null,
              record.codexOutput
            );
          } else if (record.opencode && record.tool === "bash") {
            result = opencodeShellResult(update);
          } else {
            result = toNakamaResult(
              withoutImages(
                record.opencode
                  ? innerContent(update.content)
                  : (update.rawOutput ?? update.content ?? null)
              )
            );
          }

          handlers.onToolEnd?.({
            result,
            tool: record.tool,
            toolCallId: update.toolCallId,
          });

          completed.push({
            call: {
              arguments: record.input,
              id: update.toolCallId,
              name: record.tool,
            },
            result,
            textBefore: record.textBefore,
          });

          tools.delete(update.toolCallId);

          return;
        }

        default:
          return;
      }
    },
  };
}

function claudeToolName(
  update: acp.ToolCall | acp.ToolCallUpdate
): string | null {
  const claude = readRecord(readRecord(update._meta).claudeCode);
  const name = claude.toolName;

  return name ? String(name) : null;
}

function toNakamaToolName(acpName: string): string {
  if (acpName.startsWith(NAKAMA_MCP_PREFIX)) {
    return acpName.slice(NAKAMA_MCP_PREFIX.length);
  }

  if (acpName.startsWith(CODEX_NAKAMA_MCP_PREFIX)) {
    return acpName.slice(CODEX_NAKAMA_MCP_PREFIX.length);
  }

  return BUILT_IN_TOOLS.get(acpName) ?? acpName;
}

function unwrapCodexMcpInput(
  input: Record<string, JsonValue>
): Record<string, JsonValue> {
  return input.server === "nakama" && input.arguments !== undefined
    ? readRecord(input.arguments)
    : input;
}

const imagePartSchema = z.union([
  z.object({ type: z.literal("image") }),
  z.object({ content: z.object({ type: z.literal("image") }) }),
]);

/** OpenCode sends a shell step's folder first, and its command later. */
function hasStepInput(input: ToolRecord["input"]): boolean {
  return Object.keys(input).some((key) => key !== "cwd");
}

/** ACP wraps each part of a step's content as `{ content, type }`. */
function innerContent(content: acp.ToolCallUpdate["content"]) {
  return (content ?? []).map((part) =>
    part.type === "content" ? part.content : part
  );
}

const opencodeExitSchema = z.object({
  metadata: z.object({ exit: z.number() }),
});

/** An OpenCode shell step's result, as Nakama's own `bash` returns it. */
function opencodeShellResult(update: acp.ToolCallUpdate) {
  const stdout = innerContent(update.content)
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("\n");

  const exit = opencodeExitSchema.safeParse(update.rawOutput);

  // Without an exit code, it did not run: refused, for example.
  return exit.success
    ? { exitCode: exit.data.metadata.exit, stdout }
    : { error: stdout, stdout };
}

/** A Codex command's result, as Nakama's own `bash` returns it. */
function codexCommandResult(
  exitCode: number | null,
  output: ToolRecord["codexOutput"]
) {
  const text = output?.stdout ?? "";
  const stdout = output?.truncated ? `[truncated]...\n${text}` : text;

  // Without an exit code, it did not run to its end: refused, for example.
  return exitCode === null
    ? { error: stdout || "The command did not finish.", stdout }
    : { exitCode, stdout };
}

// Codex wraps an MCP result as `{ result: { content }, error }`.
const codexContentSchema = z.looseObject({
  result: z.looseObject({ content: z.array(z.unknown()) }),
});

/** Drops pictures from a step's result: the chat's history must not hold them. */
function withoutImages<Output>(output: Output) {
  const keep = (parts: unknown[]) =>
    parts.filter((part) => !imagePartSchema.safeParse(part).success);

  if (Array.isArray(output)) {
    return keep(output);
  }

  const codex = codexContentSchema.safeParse(output);

  return codex.success
    ? {
        ...codex.data,
        result: {
          ...codex.data.result,
          content: keep(codex.data.result.content),
        },
      }
    : output;
}

/**
 * Gives a Nakama MCP step the result its native tool returns, such as
 * `{ path, bytesWritten }` for save_artifact, so the artifact chip shows.
 * Codex wraps the MCP result as `{ result: { content }, error }`.
 */
function toNakamaResult<Output>(output: Output): JsonValue | Output {
  const codex = codexMcpResultSchema.safeParse(output);

  if (codex.success) {
    const { error, result } = codex.data;

    if (error) {
      return { error };
    }

    return (result && parseTextContent(result.content)) ?? output;
  }

  const content = mcpTextContentSchema.safeParse(output);

  return (content.success && parseTextContent(content.data)) || output;
}

const mcpTextContentSchema = z.tuple([
  z.object({ text: z.string(), type: z.literal("text") }),
]);

const codexMcpResultSchema = z.object({
  error: z
    .union([
      z.string(),
      z.object({ message: z.string() }).transform((value) => value.message),
    ])
    .nullable(),
  result: z.object({ content: mcpTextContentSchema }).nullable(),
});

/** The tool's own JSON object, when the one text part holds one. */
function parseTextContent(
  content: z.infer<typeof mcpTextContentSchema>
): JsonValue | undefined {
  try {
    const parsed: JsonValue = JSON.parse(content[0].text);

    return readRecord(parsed) === parsed ? parsed : undefined;
  } catch {}
}

/** Renames the agent's input keys to the ones Nakama's cards read. Other keys are kept. */
function toNakamaInput(tool: string, input: Record<string, JsonValue>) {
  const filePath = input.file_path;
  const pattern = input.pattern;

  if (
    tool === "read_file" &&
    input.path === undefined &&
    filePath !== undefined
  ) {
    const renamed = { ...input, path: filePath };

    return renamed;
  }

  if (
    tool === "search_files" &&
    input.query === undefined &&
    pattern !== undefined
  ) {
    const renamed = { ...input, query: pattern };

    return renamed;
  }

  return input;
}
