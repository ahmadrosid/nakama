import type { AgentChannel, CodeTerminal } from "@nakama/core";
import { Button } from "@nakama/ui/button";
import { toast } from "@nakama/ui/toast";
import { cn } from "@nakama/ui/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { FitAddon, Ghostty, Terminal } from "ghostty-web";
import {
  Cancel01Icon,
  ComputerTerminal01Icon,
  PlusSignIcon,
} from "hugeicons-react";
import { useEffect, useRef, useState } from "react";
import { useChatAttachmentPanel } from "@/context/use-chat-attachment-panel";
import { useTheme } from "@/context/use-theme";
import { client, formatError } from "@/lib/client";
import { isCodeModeAvailable } from "@/lib/code-mode";
import { queryKeys } from "@/lib/query-keys";

const PANEL_ID = "code-terminal";

/** Under the server's WebSocket frame cap (48,000 bytes). */
const MAX_INPUT_FRAME_BYTES = 32 * 1024;

const RECONNECT_DELAY_MS = 1000;

// Loaded once, on first open, so the ~1 MB WebAssembly build stays out of the
// main bundle.
let ghosttyLoad: Promise<{
  ghostty: Ghostty;
  mod: typeof import("ghostty-web");
}> | null = null;

function loadGhostty() {
  if (!ghosttyLoad) {
    const load = import("ghostty-web").then(async (mod) => ({
      ghostty: await mod.Ghostty.load(),
      mod,
    }));

    // A failed load (an old cached page after an update) may try again.
    load.catch(() => {
      ghosttyLoad = null;
    });
    ghosttyLoad = load;
  }

  return ghosttyLoad;
}

/** A server text frame: the byte count after replay, or the exit code. */
type TerminalControl = { cursor?: number; exit?: number };

function readControl(text: string): TerminalControl {
  // SAFETY: each field is checked with Number.isSafeInteger before use.
  const parsed = JSON.parse(text) as { cursor?: unknown; exit?: unknown };

  return {
    cursor: Number.isSafeInteger(parsed.cursor)
      ? Number(parsed.cursor)
      : undefined,
    exit: Number.isSafeInteger(parsed.exit) ? Number(parsed.exit) : undefined,
  };
}

/** Any CSS color as #rrggbb; the terminal does not read oklch(). */
function toHex(color: string, fallback: string): string {
  const context = document.createElement("canvas").getContext("2d");

  if (!(context && color)) {
    return fallback;
  }

  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);

  const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data;

  return `#${[r, g, b].map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

/** The colors of the terminal's surface and the app's monospace font. */
function terminalLook(element: HTMLElement) {
  const style = getComputedStyle(element);

  const font =
    getComputedStyle(document.documentElement)
      .getPropertyValue("--font-mono")
      .trim() || "ui-monospace, SFMono-Regular, Menlo, monospace";

  const background = toHex(style.backgroundColor, "#ffffff");
  const foreground = toHex(style.color, "#1d1c1a");

  return {
    font,
    theme: {
      background,
      cursor: foreground,
      cursorAccent: background,
      foreground,
      selectionBackground: toHex(
        style.getPropertyValue("--color-accent") || "rgba(127,127,127,0.3)",
        "#d4d4d4"
      ),
    },
  };
}

function connectUrl(sessionId: string, terminalId: string, cursor: number) {
  const url = new URL(
    `/v1/code/sessions/${encodeURIComponent(sessionId)}/terminals/${encodeURIComponent(terminalId)}/connect`,
    window.location.href
  );

  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("cursor", String(cursor));

  return url.toString();
}

/**
 * Streams one shell into `term` and sends its keys back. A dropped socket (a
 * server restart, a slow viewer) reconnects from the byte count it has; code
 * 1000 means the shell was closed on purpose. `stop` ends it all.
 */
function followTerminal(
  sessionId: string,
  terminalId: string,
  term: Terminal,
  onExit: (code: number) => void
) {
  let socket: WebSocket | null = null;
  let reconnectTimer: number | undefined;
  let stopped = false;
  // Output bytes this view already has, so a reconnect skips them.
  let cursor = 0;
  // Keys typed while the socket connects, sent once it opens.
  let pending = "";

  const sendKeys = (input: string) => {
    if (socket?.readyState !== WebSocket.OPEN) {
      pending = (pending + input).slice(-MAX_INPUT_FRAME_BYTES);

      return;
    }

    const bytes = new TextEncoder().encode(input);

    for (let start = 0; start < bytes.length; start += MAX_INPUT_FRAME_BYTES) {
      socket.send(bytes.subarray(start, start + MAX_INPUT_FRAME_BYTES));
    }
  };

  const sendResize = (cols: number, rows: number) => {
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ resize: [cols, rows] }));
    }
  };

  const connect = () => {
    const next = new WebSocket(connectUrl(sessionId, terminalId, cursor));

    next.binaryType = "arraybuffer";
    socket = next;

    next.addEventListener("open", () => {
      sendResize(term.cols, term.rows);

      const keys = pending;
      pending = "";

      if (keys) {
        sendKeys(keys);
      }
    });

    next.addEventListener("message", (event) => {
      // Binary frames are output; text frames are control messages.
      if (event.data instanceof ArrayBuffer) {
        const bytes = new Uint8Array(event.data);
        cursor += bytes.length;
        term.write(bytes);

        return;
      }

      const control = readControl(String(event.data));

      if (control.cursor !== undefined) {
        cursor = control.cursor;
      }

      if (control.exit !== undefined) {
        onExit(control.exit);
      }
    });

    next.addEventListener("close", (event) => {
      if (!stopped && event.code !== 1000) {
        reconnectTimer = window.setTimeout(connect, RECONNECT_DELAY_MS);
      }
    });
  };

  const data = term.onData(sendKeys);

  const resize = term.onResize(({ cols, rows }) => sendResize(cols, rows));

  connect();

  return {
    stop() {
      stopped = true;
      window.clearTimeout(reconnectTimer);
      socket?.close(1000);
      data.dispose();
      resize.dispose();
    },
  };
}

/** One shell: a ghostty-web canvas joined to the server PTY by a socket. */
function TerminalView({
  onRestart,
  sessionId,
  terminal,
}: {
  onRestart: () => void;
  sessionId: string;
  terminal: CodeTerminal;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  // From the socket; before it answers, the list's value applies.
  const [exitedWith, setExitCode] = useState<number | null>(null);
  const exitCode = exitedWith ?? terminal.exitCode;
  const [failed, setFailed] = useState<string | null>(null);
  const { resolvedTheme } = useTheme();

  useEffect(() => {
    const host = hostRef.current;

    if (!host) {
      return;
    }

    let disposed = false;
    let term: Terminal | null = null;
    let fit: FitAddon | null = null;
    let follow: { stop: () => void } | null = null;

    loadGhostty()
      .then(({ ghostty, mod }) => {
        if (disposed) {
          return;
        }

        const look = terminalLook(host.parentElement ?? host);

        // The fit below sets the real size, and the shell starts at it.
        term = new mod.Terminal({
          cursorBlink: true,
          cursorStyle: "bar",
          fontFamily: look.font,
          fontSize: 12,
          ghostty,
          scrollback: 10_000,
          theme: look.theme,
        });

        termRef.current = term;

        fit = new mod.FitAddon();
        fitRef.current = fit;
        term.loadAddon(fit);
        term.open(host);
        fit.fit();
        fit.observeResize();
        term.focus();

        follow = followTerminal(sessionId, terminal.id, term, setExitCode);
      })
      .catch((error) => {
        if (!disposed) {
          setFailed(formatError(error));
        }
      });

    return () => {
      disposed = true;
      follow?.stop();
      fit?.dispose();
      term?.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [sessionId, terminal.id]);

  // Follow Light, Dark and System without restarting the shell.
  useEffect(() => {
    const host = hostRef.current;

    if (host && termRef.current && resolvedTheme) {
      termRef.current.options.theme = terminalLook(
        host.parentElement ?? host
      ).theme;
      // A theme change measures the font again, which can change the cell size.
      fitRef.current?.fit();
    }
  }, [resolvedTheme]);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col bg-background text-foreground">
      <div className="min-h-0 flex-1 overflow-hidden px-3 py-2" ref={hostRef} />
      {failed ? (
        <p className="border-border/50 border-t px-3 py-2 text-destructive text-sm">
          {failed}
        </p>
      ) : null}
      {exitCode === null ? null : (
        <div className="flex items-center justify-between gap-2 border-border/50 border-t px-3 py-2 text-muted-foreground text-sm">
          <span>Exited with code {exitCode}</span>
          <Button onClick={onRestart} size="sm" variant="outline">
            Restart
          </Button>
        </div>
      )}
    </div>
  );
}

/** Terminal tabs for one Code mode chat, with a new-terminal button. */
function CodeTerminalPanel({ sessionId }: { sessionId: string }) {
  const queryClient = useQueryClient();
  const queryKey = queryKeys.codeTerminals(sessionId);
  const [activeId, setActiveId] = useState<string | null>(null);
  const startedRef = useRef(false);

  const terminals = useQuery({
    queryFn: () => client.listCodeTerminals(sessionId),
    queryKey,
  });

  const list = terminals.data?.terminals ?? [];

  const create = useMutation({
    mutationFn: () =>
      client.createCodeTerminal(sessionId, { cols: 80, rows: 24 }),
    onError: (error) => toast(formatError(error)),
    onSuccess: async (terminal) => {
      setActiveId(terminal.id);
      await queryClient.invalidateQueries({ queryKey });
    },
  });

  const close = useMutation({
    mutationFn: (terminalId: string) =>
      client.closeCodeTerminal(sessionId, terminalId),
    onError: (error) => toast(formatError(error)),
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
  });

  // Opening the panel on a chat with no shell starts one.
  useEffect(() => {
    if (terminals.isSuccess && list.length === 0 && !startedRef.current) {
      startedRef.current = true;
      create.mutate();
    }
  }, [create, list.length, terminals.isSuccess]);

  const active = list.find((terminal) => terminal.id === activeId) ?? list[0];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-1 border-border/50 border-b px-2">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {list.map((terminal, index) => (
            <div
              className={cn(
                "group flex h-7 shrink-0 items-center rounded-md text-sm",
                terminal.id === active?.id
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:bg-accent/60"
              )}
              key={terminal.id}
            >
              <button
                className="flex h-full items-center gap-1.5 pr-1 pl-2"
                onClick={() => setActiveId(terminal.id)}
                type="button"
              >
                <ComputerTerminal01Icon aria-hidden className="size-3.5" />
                {index === 0
                  ? terminal.title
                  : `${terminal.title} ${index + 1}`}
              </button>
              <button
                aria-label={`Close ${terminal.title}`}
                className="mr-1 grid size-5 place-items-center rounded-sm opacity-60 hover:bg-background hover:opacity-100"
                onClick={() => close.mutate(terminal.id)}
                type="button"
              >
                <Cancel01Icon aria-hidden className="size-3" />
              </button>
            </div>
          ))}
        </div>
        <Button
          aria-label="New terminal"
          disabled={create.isPending}
          onClick={() => create.mutate()}
          size="icon-sm"
          variant="ghost"
        >
          <PlusSignIcon aria-hidden className="size-4" />
        </Button>
      </div>
      {active ? (
        <TerminalView
          key={active.id}
          onRestart={() => {
            close.mutate(active.id);
            create.mutate();
          }}
          sessionId={sessionId}
          terminal={active}
        />
      ) : null}
    </div>
  );
}

/** Session bar button that opens the Terminal panel, for desktop code chats. */
export function CodeTerminalButton({
  channel,
  sessionId,
}: {
  channel: AgentChannel;
  sessionId: string;
}) {
  const { activeId, hide, show } = useChatAttachmentPanel();
  const open = activeId === PANEL_ID;

  if (channel !== "code" || !isCodeModeAvailable()) {
    return null;
  }

  return (
    <Button
      aria-label="Terminal"
      aria-pressed={open}
      className={cn(
        "text-muted-foreground",
        open && "bg-accent text-foreground"
      )}
      onClick={() =>
        open
          ? hide(PANEL_ID)
          : show({
              bodyClassName: "flex min-h-0 flex-col p-0",
              content: <CodeTerminalPanel sessionId={sessionId} />,
              id: PANEL_ID,
              title: "Terminal",
            })
      }
      size="icon-sm"
      variant="ghost"
    >
      <ComputerTerminal01Icon aria-hidden className="size-4" />
    </Button>
  );
}
