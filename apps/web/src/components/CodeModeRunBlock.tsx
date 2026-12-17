import type { AgentChannel } from "@nakama/core";
import { Button } from "@nakama/ui/button";
import { toast } from "@nakama/ui/toast";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ComputerTerminal01Icon,
  Copy01Icon,
  PlayIcon,
  Tick02Icon,
} from "hugeicons-react";
import { createContext, type ReactNode, use, useEffect, useState } from "react";
import type { CustomRendererProps } from "streamdown";
import { useShowTerminalPanel } from "@/components/CodeModeTerminal";
import { client, formatError } from "@/lib/client";
import { isCodeModeAvailable } from "@/lib/code-mode";
import { followTerminal, type TerminalSink } from "@/lib/code-terminal-socket";
import { queryKeys } from "@/lib/query-keys";

/** The Code mode chat whose shell commands can run in place, or null. */
const CodeRunContext = createContext<string | null>(null);

/** Lets the shell code blocks in a desktop Code mode chat run. */
export function CodeRunProvider({
  channel,
  children,
  readOnly = false,
  session,
}: {
  channel: AgentChannel;
  children: ReactNode;
  readOnly?: boolean;
  session: { id: string } | null | undefined;
}) {
  const runnable =
    channel === "code" && isCodeModeAvailable() && session && !readOnly
      ? session.id
      : null;

  return <CodeRunContext value={runnable}>{children}</CodeRunContext>;
}

/** The message a code block is in, so each reply keeps its own runs. */
const CodeRunMessageContext = createContext<string | null>(null);

/** Marks the shell code blocks inside as part of message `id`. */
export function CodeRunMessage({
  children,
  id,
}: {
  children: ReactNode;
  id: string;
}) {
  return <CodeRunMessageContext value={id}>{children}</CodeRunMessageContext>;
}

/** True inside a chat whose shell code blocks can run. */
export function useCodeRunEnabled() {
  return use(CodeRunContext) !== null;
}

/** Output kept for the lines shown under a command. */
const RUN_OUTPUT_LIMIT = 64 * 1024;

const RUN_OUTPUT_LINES = 12;

/** Size of the shell a command runs in, before the Terminal panel shows it. */
const RUN_COLS = 120;

const RUN_ROWS = 24;

// Color, cursor and title sequences, which plain text does not show.
const ESCAPE_SEQUENCE =
  /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g;

/** The last lines of terminal output as plain text. */
function runOutputLines(output: string): string[] {
  const lines = output
    .replace(ESCAPE_SEQUENCE, "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    // A carriage return redraws its line, as progress bars do.
    .map((line) => line.slice(line.lastIndexOf("\r") + 1).trimEnd());

  while (lines.length > 0 && lines.at(-1) === "") {
    lines.pop();
  }

  return lines.slice(-RUN_OUTPUT_LINES);
}

/** The terminal each command ran in, so a block shows its run after a remount. */
const runTerminals = new Map<string, string>();

/** More than the server's 8 terminals, so a live run is never forgotten. */
const MAX_REMEMBERED_RUNS = 32;

function rememberRun(key: string, terminalId: string) {
  runTerminals.delete(key);
  runTerminals.set(key, terminalId);

  for (const oldest of runTerminals.keys()) {
    if (runTerminals.size <= MAX_REMEMBERED_RUNS) {
      break;
    }

    runTerminals.delete(oldest);
  }
}

function runKey(sessionId: string, messageId: string | null, command: string) {
  return `${sessionId}\n${messageId ?? ""}\n${command}`;
}

// Control, bidi and zero-width characters, which a reader cannot see but a
// shell runs. A block with one gets no Run button.
const HIDDEN_CHARACTER =
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/;

/** Shows the output of the terminal `terminalId` as plain text. */
function useRunOutput(sessionId: string, terminalId: string | null) {
  const queryClient = useQueryClient();
  const [output, setOutput] = useState("");

  useEffect(() => {
    if (!terminalId) {
      return;
    }

    const decoder = new TextDecoder();
    let text = "";

    setOutput("");

    const sink: TerminalSink = {
      cols: RUN_COLS,
      onData: () => ({ dispose: () => undefined }),
      onResize: () => ({ dispose: () => undefined }),
      rows: RUN_ROWS,
      write: (data) => {
        text += decoder.decode(data, { stream: true });

        // Cut at a line break, so no escape sequence is cut in two.
        if (text.length > RUN_OUTPUT_LIMIT) {
          const kept = text.slice(-RUN_OUTPUT_LIMIT);
          text = kept.slice(kept.indexOf("\n") + 1);
        }

        setOutput(text);
      },
    };

    // The first viewer's size starts the command.
    // On exit, read the list again, so the block offers Run again.
    const follow = followTerminal(sessionId, terminalId, sink, () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.codeTerminals(sessionId),
      });
    });

    return () => follow.stop();
  }, [queryClient, sessionId, terminalId]);

  return runOutputLines(output);
}

/** Copies `text`, then shows a tick for a moment. */
function CopyCommandButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) {
      return;
    }

    const timer = window.setTimeout(() => setCopied(false), 1500);

    return () => window.clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch (error) {
      toast(formatError(error));
    }
  };

  return (
    <Button
      aria-label="Copy command"
      className="text-muted-foreground"
      onClick={() => void copy()}
      size="icon-sm"
      variant="ghost"
    >
      {copied ? (
        <Tick02Icon aria-hidden className="size-3.5" />
      ) : (
        <Copy01Icon aria-hidden className="size-3.5" />
      )}
    </Button>
  );
}

/**
 * The terminal `terminalId` of the chat, or undefined once it is closed: a
 * closed terminal took its output with it, so the block can run again.
 */
function useRunTerminal(sessionId: string | null, terminalId: string | null) {
  const terminals = useQuery({
    enabled: Boolean(sessionId && terminalId),
    queryFn: () => client.listCodeTerminals(sessionId ?? ""),
    queryKey: queryKeys.codeTerminals(sessionId ?? ""),
  });

  return terminalId === null
    ? undefined
    : terminals.data?.terminals.find((terminal) => terminal.id === terminalId);
}

/**
 * A shell code block in a Code mode chat. Run starts the command in a new
 * terminal in the project folder and shows its last output lines here.
 */
export function CodeRunBlock({ code, isIncomplete }: CustomRendererProps) {
  const sessionId = use(CodeRunContext);
  const messageId = use(CodeRunMessageContext);
  const showPanel = useShowTerminalPanel(sessionId ?? "");
  const queryClient = useQueryClient();
  const command = code.trim();
  const key = sessionId ? runKey(sessionId, messageId, command) : "";
  const runnable = !(isIncomplete || HIDDEN_CHARACTER.test(command));

  const [terminalId, setTerminalId] = useState<string | null>(
    () => runTerminals.get(key) ?? null
  );

  const run = useMutation({
    mutationFn: (target: string) =>
      client.createCodeTerminal(target, {
        cols: RUN_COLS,
        command,
        rows: RUN_ROWS,
      }),
    onError: (error) => toast(formatError(error)),
    onSuccess: async (terminal, target) => {
      rememberRun(runKey(target, messageId, command), terminal.id);
      // Refresh the list first, so the block does not show Run again.
      await queryClient.invalidateQueries({
        queryKey: queryKeys.codeTerminals(target),
      });
      setTerminalId(terminal.id);
    },
  });

  const entry = useRunTerminal(sessionId, terminalId);
  const live = entry !== undefined;
  const running = entry?.exitCode === null;

  const lines = useRunOutput(sessionId ?? "", live ? terminalId : null);

  return (
    <div className="my-3 flex w-full flex-col gap-0.5 rounded-lg bg-muted py-1.5 pr-1.5 pl-3">
      <div className="flex min-h-7 w-full items-center gap-1">
        <pre className="min-w-0 flex-1 whitespace-pre-wrap break-all font-mono text-[12.5px] text-foreground">
          {command}
        </pre>
        {live && sessionId ? (
          <Button
            aria-label="Open in terminal"
            className="text-muted-foreground"
            onClick={() => showPanel(entry.id)}
            size="icon-sm"
            variant="ghost"
          >
            <ComputerTerminal01Icon aria-hidden className="size-3.5" />
          </Button>
        ) : null}
        {running ? null : (
          <>
            {sessionId && runnable ? (
              <Button
                aria-label="Run command"
                disabled={run.isPending}
                onClick={() => run.mutate(sessionId)}
                size="icon-sm"
                variant="ghost"
              >
                <PlayIcon aria-hidden className="size-3.5" />
              </Button>
            ) : null}
            <CopyCommandButton text={command} />
          </>
        )}
      </div>
      {live && lines.length > 0 ? (
        <pre className="w-full overflow-x-auto pr-1.5 pb-1.5 font-mono text-muted-foreground text-xs leading-5">
          {lines.join("\n")}
        </pre>
      ) : null}
    </div>
  );
}
