import { userInfo } from "node:os";
import path from "node:path";
import { type CodeTerminal, NakamaApiError } from "@nakama/core";
import type { ServerWebSocket, Subprocess, WebSocketHandler } from "bun";
import { z } from "zod";
import { getToolExecutionEnv } from "../lib/ensure-process-path";
import { killProcessTree } from "./custom-tool-subprocess";

/** Live shells on this computer, across all Code mode chats. */
const MAX_TERMINALS = 8;

/** Output kept per terminal, so a reload or reconnect shows earlier output. */
const REPLAY_LIMIT_BYTES = 1024 * 1024;

/** A viewer this far behind is dropped; it reconnects from its cursor. */
const MAX_SOCKET_BACKLOG_BYTES = 4 * 1024 * 1024;

const MAX_SOCKETS_PER_TERMINAL = 4;

const MAX_COLS = 500;

const MAX_ROWS = 200;

/** Time a stopped job gets to end by itself. */
const JOB_STOP_GRACE_MS = 2000;

/**
 * On macOS, Bun before 1.4.4 can block the whole server for ever when a
 * command prints and ends at once: it waits for the exit, and the exit waits
 * for Bun to read the output. https://github.com/oven-sh/bun/issues/45300
 */
const MIN_MACOS_BUN_VERSION = "1.4.4";

/** How the agent's background command starts, and who hears that it ended. */
interface TerminalJob {
  argv: string[];
  env: Record<string, string | undefined>;
  onExit(): void;
  /** Sent first by a stop, before SIGKILL. Defaults to SIGTERM. */
  stopSignal?: "SIGINT";
}

/** Set by the upgrade, so the shared socket handler can tell these apart. */
export type CodeTerminalSocketData = {
  codeTerminalId: string;
  cursor: number;
};

type TerminalSocket = ServerWebSocket<CodeTerminalSocketData>;

/** Server to viewer: the byte count after replay, or the shell's exit code. */
type TerminalControl = { cursor: number } | { exit: number };

/** Viewer to server: the size the viewer can show. */
const viewerControlSchema = z.object({
  resize: z.tuple([z.number().int(), z.number().int()]),
});

interface LiveTerminal {
  /** Output bytes still kept, oldest first. */
  chunks: Uint8Array[];
  cols: number;
  command: string[];
  cwd: string;
  /** Total output bytes since the shell started. */
  end: number;
  exitCode: number | null;
  id: string;
  job: TerminalJob | null;
  /** Null until the first viewer sends its size. */
  proc: Subprocess | null;
  rows: number;
  /** The one command this terminal runs, or null for a plain shell. */
  run: string | null;
  sessionId: string;
  sockets: Set<TerminalSocket>;
  /** Byte offset of `chunks[0]`. */
  start: number;
  title: string;
}

function clampSize(
  value: number | undefined,
  max: number,
  fallback: number
): number {
  return value === undefined ? fallback : Math.min(Math.max(value, 2), max);
}

/**
 * Keys that run `run` in an interactive PowerShell and then exit with its
 * result. PowerShell given `-Command` writes to a stdout that ConPTY does not
 * show, so on Windows the command is typed in, as a person would.
 */
function windowsRunKeys(run: string): string {
  // `$?` says if the last command worked. Only a native command sets
  // `$LASTEXITCODE`, so reset it first: an earlier failure must not count.
  const reset = "$global:LASTEXITCODE = 0";

  const exit =
    "$nakamaOk = $?; exit $(if ($nakamaOk) { 0 } elseif ($LASTEXITCODE) { $LASTEXITCODE } else { 1 })";

  return `${reset}\r${run.replace(/\r?\n/g, "\r")}\r${exit}\r`;
}

/** The user's shell, or that shell running `run` once and then ending. */
function shellCommand(run: string | null): string[] {
  if (process.platform === "win32") {
    // `run` is typed in after the start: see windowsRunKeys.
    return [Bun.which("pwsh.exe") ?? "powershell.exe", "-NoLogo"];
  }

  // A desktop app opened from the Dock can start with no SHELL.
  const shell = [process.env.SHELL || userInfo().shell || "/bin/sh", "-l"];

  return run ? [...shell, "-c", run] : shell;
}

function toInfo(terminal: LiveTerminal): CodeTerminal {
  return {
    cols: terminal.cols,
    command: terminal.run,
    exitCode: terminal.exitCode,
    id: terminal.id,
    rows: terminal.rows,
    title: terminal.title,
  };
}

function sendControl(ws: TerminalSocket, message: TerminalControl): void {
  ws.send(JSON.stringify(message));
}

/**
 * Shells for the desktop Code mode Terminal tab. Each runs in a PTY in the
 * chat's project folder and lives until it is closed, its chat is deleted or
 * the server stops. Output goes to WebSocket viewers as binary frames; JSON
 * text frames carry control messages both ways.
 */
export class CodeTerminalService {
  private readonly terminals = new Map<string, LiveTerminal>();

  /** The terminal, only when it belongs to this chat. */
  private owned(sessionId: string, id: string): LiveTerminal | null {
    const terminal = this.terminals.get(id);

    return terminal?.sessionId === sessionId ? terminal : null;
  }

  get(sessionId: string, id: string): CodeTerminal | null {
    const terminal = this.owned(sessionId, id);

    return terminal ? toInfo(terminal) : null;
  }

  /** The kept output from byte `cursor` on. */
  read(
    sessionId: string,
    id: string,
    cursor: number
  ): {
    end: number;
    exitCode: number | null;
    /** Output after `cursor` was dropped to stay under the limit. */
    skipped: boolean;
    text: string;
  } | null {
    const terminal = this.owned(sessionId, id);

    if (!terminal) {
      return null;
    }

    return {
      end: terminal.end,
      exitCode: terminal.exitCode,
      skipped: cursor < terminal.start,
      text: Buffer.concat(terminal.chunks)
        .subarray(Math.max(0, cursor - terminal.start))
        .toString("utf8"),
    };
  }

  /** Ends a job and what it started. Its output stays readable. */
  async stopJob(sessionId: string, id: string): Promise<void> {
    const terminal = this.owned(sessionId, id);
    const proc = terminal?.proc;

    if (!proc || terminal.exitCode !== null) {
      return;
    }

    await killProcessTree(proc, terminal.job?.stopSignal ?? "SIGTERM");
    await Promise.race([proc.exited, Bun.sleep(JOB_STOP_GRACE_MS)]);
    // Also a child that outlived the shell; the group is still its own.
    await killProcessTree(proc, "SIGKILL");
    terminal.exitCode = await proc.exited;
  }

  /** The shells the user opened. The agent's jobs have their own panel. */
  list(sessionId: string): CodeTerminal[] {
    return [...this.terminals.values()].flatMap((terminal) =>
      terminal.sessionId === sessionId && !terminal.job
        ? [toInfo(terminal)]
        : []
    );
  }

  /**
   * A shell, or with `run` a shell that runs that one command. At the cap, the
   * oldest terminal of this chat that already ended makes room, or else the
   * oldest ended job of any chat, as nobody may be left to close that one.
   * Null when there is none: another chat keeps its ended shells.
   */
  create(
    sessionId: string,
    cwd: string,
    options: {
      cols?: number;
      job?: TerminalJob;
      rows?: number;
      run?: string;
    }
  ): CodeTerminal | null {
    if (
      process.platform === "darwin" &&
      Bun.semver.order(Bun.version, MIN_MACOS_BUN_VERSION) < 0
    ) {
      throw new NakamaApiError(
        `Terminals and background jobs on macOS need Bun ${MIN_MACOS_BUN_VERSION} or later. This server runs Bun ${Bun.version}. Run "bun upgrade" and start the server again.`,
        501
      );
    }

    if (this.terminals.size >= MAX_TERMINALS) {
      const allEnded = [...this.terminals.values()].filter(
        (terminal) => terminal.exitCode !== null
      );

      const ended =
        allEnded.find((terminal) => terminal.sessionId === sessionId) ??
        allEnded.find((terminal) => terminal.job);

      if (!ended) {
        return null;
      }

      this.close(ended.sessionId, ended.id);
    }

    const run = options.run ?? null;
    const command = options.job?.argv ?? shellCommand(run);

    const terminal: LiveTerminal = {
      chunks: [],
      cols: clampSize(options.cols, MAX_COLS, 80),
      command,
      cwd,
      end: 0,
      exitCode: null,
      id: crypto.randomUUID(),
      job: options.job ?? null,
      proc: null,
      rows: clampSize(options.rows, MAX_ROWS, 24),
      run,
      sessionId,
      sockets: new Set(),
      start: 0,
      title: path.basename(command[0] ?? "shell").replace(/\.exe$/i, ""),
    };

    this.terminals.set(terminal.id, terminal);

    // A command starts now, at the size it asked for. If it waited for a
    // viewer that never comes, it would hold a slot that it never frees.
    if (run) {
      try {
        this.spawn(terminal);
      } catch (error) {
        // Such as a folder that does not exist. It must not keep its slot.
        this.terminals.delete(terminal.id);
        throw error;
      }
    }

    return toInfo(terminal);
  }

  /**
   * Starts a plain shell at the first viewer's size. A shell started at a
   * guessed size draws its first prompt for the wrong width.
   */
  private spawn(terminal: LiveTerminal): void {
    const proc = Bun.spawn(terminal.command, {
      cwd: terminal.cwd,
      env: {
        ...(terminal.job?.env ?? getToolExecutionEnv()),
        COLORTERM: "truecolor",
        NAKAMA_TERMINAL: "1",
        TERM: "xterm-256color",
      },
      terminal: {
        cols: terminal.cols,
        data: (_terminal, data) => this.output(terminal.id, data),
        name: "xterm-256color",
        rows: terminal.rows,
      },
    });

    terminal.proc = proc;

    if (terminal.run && !terminal.job && process.platform === "win32") {
      proc.terminal?.write(windowsRunKeys(terminal.run));
    }

    void proc.exited.then((exitCode) => {
      terminal.exitCode = exitCode;

      for (const ws of terminal.sockets) {
        sendControl(ws, { exit: exitCode });
      }

      terminal.job?.onExit();
    });
  }

  /** Ends the shell and disconnects its viewers. */
  close(sessionId: string, id: string): boolean {
    const terminal = this.owned(sessionId, id);

    if (!terminal) {
      return false;
    }

    this.terminals.delete(id);

    for (const ws of terminal.sockets) {
      ws.close(1000, "Terminal closed");
    }

    terminal.sockets.clear();

    if (terminal.exitCode === null && terminal.job && terminal.proc) {
      // At once: the server may be about to exit.
      void killProcessTree(terminal.proc, "SIGKILL");
    } else if (terminal.exitCode === null) {
      // POSIX: a hangup ends the shell and the jobs it started. ConPTY before
      // Windows 11 24H2 may keep the child after close(), so kill it too.
      terminal.proc?.kill(process.platform === "win32" ? undefined : "SIGHUP");
    }

    terminal.proc?.terminal?.close();

    return true;
  }

  closeSession(sessionId: string): void {
    for (const terminal of [...this.terminals.values()]) {
      if (terminal.sessionId === sessionId) {
        this.close(sessionId, terminal.id);
      }
    }
  }

  closeAll(): void {
    for (const terminal of [...this.terminals.values()]) {
      this.close(terminal.sessionId, terminal.id);
    }
  }

  /**
   * Opens the output socket of a terminal the caller may use. `cursor` is the
   * byte count the viewer already has; output after it is sent again.
   */
  upgrade(
    request: Request,
    server:
      | {
          upgrade?: (
            request: Request,
            options: { data: CodeTerminalSocketData }
          ) => boolean;
        }
      | undefined,
    sessionId: string,
    id: string
  ): Response {
    const terminal = this.owned(sessionId, id);

    if (!terminal) {
      return Response.json({ error: "Terminal not found" }, { status: 404 });
    }

    // A browser sends Origin on every WebSocket. Only this app's own page may
    // open a shell, so another site cannot use the signed-in cookie.
    if (request.headers.get("origin") !== new URL(request.url).origin) {
      return Response.json({ error: "Forbidden" }, { status: 403 });
    }

    if (terminal.sockets.size >= MAX_SOCKETS_PER_TERMINAL) {
      return Response.json(
        { error: "This terminal is open in too many windows." },
        { status: 429 }
      );
    }

    const cursor = Number(new URL(request.url).searchParams.get("cursor"));

    if (
      !server?.upgrade?.(request, {
        data: {
          codeTerminalId: id,
          cursor: Number.isSafeInteger(cursor) && cursor > 0 ? cursor : 0,
        },
      })
    ) {
      return Response.json(
        { error: "A WebSocket upgrade is required." },
        { status: 426 }
      );
    }

    // Bun answers the upgrade itself and ignores this response.
    return new Response(null);
  }

  readonly socket: WebSocketHandler<CodeTerminalSocketData> = {
    close: (ws) => {
      this.terminals.get(ws.data.codeTerminalId)?.sockets.delete(ws);
    },
    message: (ws, message) => {
      const terminal = this.terminals.get(ws.data.codeTerminalId);

      if (!terminal || terminal.exitCode !== null) {
        return;
      }

      // Binary frames are keystrokes; text frames are control messages.
      if (message instanceof Uint8Array) {
        terminal.proc?.terminal?.write(message);

        return;
      }

      this.control(terminal, message);
    },
    open: (ws) => {
      const terminal = this.terminals.get(ws.data.codeTerminalId);

      if (!terminal) {
        ws.close(1000, "Terminal closed");

        return;
      }

      let offset = terminal.start;

      for (const chunk of terminal.chunks) {
        const next = offset + chunk.length;

        if (next > ws.data.cursor) {
          ws.send(chunk.subarray(Math.max(0, ws.data.cursor - offset)));
        }

        offset = next;
      }

      sendControl(ws, { cursor: terminal.end });

      if (terminal.exitCode !== null) {
        sendControl(ws, { exit: terminal.exitCode });
      }

      terminal.sockets.add(ws);
    },
  };

  private control(terminal: LiveTerminal, message: string): void {
    let parsed: z.infer<typeof viewerControlSchema>;

    try {
      parsed = viewerControlSchema.parse(JSON.parse(message));
    } catch {
      // A viewer sends only resize messages; anything else is ignored.
      return;
    }

    const [cols, rows] = parsed.resize;

    terminal.cols = clampSize(cols, MAX_COLS, terminal.cols);
    terminal.rows = clampSize(rows, MAX_ROWS, terminal.rows);

    if (terminal.proc) {
      terminal.proc.terminal?.resize(terminal.cols, terminal.rows);
    } else {
      this.spawn(terminal);
    }
  }

  private output(id: string, data: Uint8Array): void {
    const terminal = this.terminals.get(id);

    if (!terminal) {
      return;
    }

    // Bun can reuse the read buffer, so keep a copy.
    const chunk = data.slice();

    terminal.chunks.push(chunk);
    terminal.end += chunk.length;

    while (terminal.end - terminal.start > REPLAY_LIMIT_BYTES) {
      const first = terminal.chunks[0];
      const excess = terminal.end - terminal.start - REPLAY_LIMIT_BYTES;

      if (!first) {
        break;
      }

      if (first.length <= excess) {
        terminal.chunks.shift();
        terminal.start += first.length;
      } else {
        terminal.chunks[0] = first.slice(excess);
        terminal.start += excess;
      }
    }

    for (const ws of terminal.sockets) {
      if (ws.getBufferedAmount() > MAX_SOCKET_BACKLOG_BYTES) {
        terminal.sockets.delete(ws);
        ws.close(1013, "Terminal output is too fast");
      } else {
        ws.send(chunk);
      }
    }
  }
}
