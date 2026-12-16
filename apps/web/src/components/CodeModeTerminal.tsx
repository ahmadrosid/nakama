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
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useChatAttachmentPanel } from "@/context/use-chat-attachment-panel";
import { useTheme } from "@/context/use-theme";
import { client, formatError } from "@/lib/client";
import {
  isCodeModeAvailable,
  isMacPlatform,
  isPrimaryKey,
} from "@/lib/code-mode";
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

const MONO_FALLBACK = "ui-monospace, SFMono-Regular, Menlo, monospace";

/** ANSI colors for a dark panel. */
const DARK_PALETTE = {
  black: "#484f58",
  blue: "#58a6ff",
  brightBlack: "#6e7681",
  brightBlue: "#79c0ff",
  brightCyan: "#56d4dd",
  brightGreen: "#56d364",
  brightMagenta: "#d2a8ff",
  brightRed: "#ffa198",
  brightWhite: "#ffffff",
  brightYellow: "#e3b341",
  cyan: "#39c5cf",
  green: "#3fb950",
  magenta: "#bc8cff",
  red: "#ff7b72",
  selectionBackground: "#264f78",
  white: "#b1bac4",
  yellow: "#d29922",
};

/** ANSI colors for a light panel: darker, so yellow and cyan read on white. */
const LIGHT_PALETTE = {
  black: "#24292f",
  blue: "#0969da",
  brightBlack: "#57606a",
  brightBlue: "#218bff",
  brightCyan: "#3192aa",
  brightGreen: "#1a7f37",
  brightMagenta: "#a475f9",
  brightRed: "#a40e26",
  brightWhite: "#8c959f",
  brightYellow: "#633c01",
  cyan: "#1b7c83",
  green: "#116329",
  magenta: "#8250df",
  red: "#cf222e",
  selectionBackground: "#b6d7ff",
  white: "#6e7781",
  yellow: "#7d4e00",
};

/**
 * Any CSS color as #rrggbb, or null when it is not opaque. The terminal reads
 * only hex, and the app's tokens include oklch().
 */
function toHex(color: string): string | null {
  const context = document.createElement("canvas").getContext("2d", {
    willReadFrequently: true,
  });

  if (!(context && color)) {
    return null;
  }

  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);

  const [r = 0, g = 0, b = 0, alpha = 0] = context.getImageData(
    0,
    0,
    1,
    1
  ).data;

  return alpha < 255
    ? null
    : `#${[r, g, b].map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

/** The panel's colors with the palette for its theme. */
function terminalTheme(host: HTMLElement, dark: boolean) {
  let background: string | null = null;

  // The first painted background above the canvas, so the two match.
  for (let node = host.parentElement; node && !background;) {
    background = toHex(getComputedStyle(node).backgroundColor);
    node = node.parentElement;
  }

  background ??= dark ? "#0a0a0b" : "#ffffff";

  const foreground =
    toHex(getComputedStyle(host).color) ?? (dark ? "#fafafa" : "#0a0a0a");

  return {
    ...(dark ? DARK_PALETTE : LIGHT_PALETTE),
    background,
    cursor: foreground,
    cursorAccent: background,
    foreground,
  };
}

function isDarkPage() {
  return document.documentElement.classList.contains("dark");
}

function nextFrame() {
  return new Promise<void>((resolve) => {
    requestAnimationFrame(() => resolve());
  });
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

/** The parts of a ghostty-web terminal that a socket feeds. */
export type TerminalSink = Pick<
  Terminal,
  "cols" | "onData" | "onResize" | "rows"
> & {
  write: (data: Uint8Array) => void;
};

/**
 * Streams one shell into `term` and sends its keys back. A dropped socket (a
 * server restart, a slow viewer) reconnects from the byte count it has; code
 * 1000 means the shell was closed on purpose. `stop` ends it all.
 */
export function followTerminal(
  sessionId: string,
  terminalId: string,
  term: TerminalSink,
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

/**
 * One shell: a ghostty-web canvas joined to the server PTY by a socket.
 * `onExit` runs when the shell ends, such as after `exit`.
 */
function TerminalView({
  onExit,
  sessionId,
  terminal,
}: {
  onExit: () => void;
  sessionId: string;
  terminal: CodeTerminal;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  // Reads the latest onExit without restarting the shell when it changes.
  const handleExit = useEffectEvent(onExit);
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

    // The shell starts at the first size this view sends, and draws its
    // prompt for that width. So measure with the real font, after the panel
    // has its final width: a later change makes zsh draw a second prompt.
    const start = async () => {
      const { ghostty, mod } = await loadGhostty();

      const font =
        getComputedStyle(document.documentElement)
          .getPropertyValue("--font-mono")
          .trim() || MONO_FALLBACK;

      await document.fonts.load(`12px ${font}`).catch(() => []);

      if (disposed) {
        return;
      }

      term = new mod.Terminal({
        cursorBlink: true,
        cursorStyle: "bar",
        fontFamily: font,
        fontSize: 12,
        ghostty,
        scrollback: 10_000,
        theme: terminalTheme(host, isDarkPage()),
      });

      termRef.current = term;
      fit = new mod.FitAddon();
      fitRef.current = fit;
      term.loadAddon(fit);
      term.open(host);
      fit.fit();

      await nextFrame();
      await nextFrame();

      if (disposed) {
        return;
      }

      fit.fit();
      fit.observeResize();
      term.focus();
      // A shell that already ended reports its exit as the socket opens.
      follow = followTerminal(sessionId, terminal.id, term, () => handleExit());
    };

    start().catch((error) => {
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

    if (host && termRef.current) {
      termRef.current.options.theme = terminalTheme(
        host,
        resolvedTheme === "dark"
      );
      // A theme change measures the font again, which can change the cell size.
      fitRef.current?.fit();
    }
  }, [resolvedTheme]);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col text-foreground">
      {/* ghostty-web makes this element editable for key input; hide the
          browser's own caret so only the terminal cursor shows. */}
      <div
        className="min-h-0 flex-1 overflow-hidden px-3 py-2 caret-transparent outline-none"
        ref={hostRef}
      />
      {failed ? (
        <p className="border-border/50 border-t px-3 py-2 text-destructive text-sm">
          {failed}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Terminal tabs for one Code mode chat, with a new-terminal button.
 * `initialId` picks the tab that shows first.
 */
function CodeTerminalPanel({
  initialId,
  sessionId,
}: {
  initialId?: string;
  sessionId: string;
}) {
  const { hide } = useChatAttachmentPanel();
  const queryClient = useQueryClient();
  const queryKey = queryKeys.codeTerminals(sessionId);
  const [activeId, setActiveId] = useState<string | null>(initialId ?? null);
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

  const closeTab = (terminalId: string) => {
    // Closing the last tab closes the panel too.
    if (list.length === 1) {
      hide(PANEL_ID);
    }

    close.mutate(terminalId);
  };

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
      <div className="flex h-12 shrink-0 items-center gap-1 border-border/50 border-b px-3">
        <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
          {list.map((terminal, index) => {
            const label = index === 0 ? "Terminal" : `Terminal ${index + 1}`;
            const selected = terminal.id === active?.id;

            return (
              <div
                className={cn(
                  "flex h-7 shrink-0 items-center gap-1.5 rounded-md text-[13px]",
                  selected
                    ? "bg-muted/80 pr-1.5 pl-2 font-medium text-foreground"
                    : "px-2 text-muted-foreground hover:bg-muted/50"
                )}
                key={terminal.id}
              >
                <button
                  aria-pressed={selected}
                  className="flex h-full items-center gap-1.5"
                  onClick={() => setActiveId(terminal.id)}
                  type="button"
                >
                  <ComputerTerminal01Icon
                    aria-hidden
                    className="size-3.5 shrink-0"
                  />
                  {label}
                </button>
                {selected ? (
                  <button
                    aria-label={`Close ${label}`}
                    className="grid size-4 place-items-center rounded-sm text-muted-foreground hover:text-foreground"
                    onClick={() => closeTab(terminal.id)}
                    type="button"
                  >
                    <Cancel01Icon aria-hidden className="size-3" />
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
        <Button
          aria-label="New terminal"
          className="shrink-0 text-muted-foreground"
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
          // A command's tab stays open after it ends, to show its output.
          onExit={() => (active.command ? undefined : closeTab(active.id))}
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
  const panel = useChatAttachmentPanel();
  const open = panel.activeId === PANEL_ID;
  const enabled = channel === "code" && isCodeModeAvailable();

  const toggle = () =>
    open ? panel.hide(PANEL_ID) : showTerminalPanel(panel.show, sessionId);

  const onShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (
      !isPrimaryKey(event) ||
      event.altKey ||
      event.shiftKey ||
      event.key.toLowerCase() !== "j"
    ) {
      return;
    }

    // Capture phase, so it works while the terminal has the keys.
    event.preventDefault();
    event.stopPropagation();
    toggle();
  });

  // Cmd+J (Ctrl+J off a Mac) opens and closes the panel.
  useEffect(() => {
    if (!enabled) {
      return;
    }

    const onKeyDown = (event: KeyboardEvent) => onShortcut(event);

    window.addEventListener("keydown", onKeyDown, true);

    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [enabled]);

  if (!enabled) {
    return null;
  }

  return (
    <Button
      aria-keyshortcuts={isMacPlatform() ? "Meta+J" : "Control+J"}
      aria-label="Terminal"
      aria-pressed={open}
      className={cn(
        "text-muted-foreground",
        open && "bg-accent text-foreground"
      )}
      onClick={toggle}
      size="icon-sm"
      variant="ghost"
    >
      <ComputerTerminal01Icon aria-hidden className="size-4" />
    </Button>
  );
}

/** Opens the Terminal panel, on the `terminalId` tab when one is given. */
export function showTerminalPanel(
  show: ReturnType<typeof useChatAttachmentPanel>["show"],
  sessionId: string,
  terminalId?: string
) {
  show({
    bodyClassName: "flex min-h-0 flex-col p-0",
    content: (
      <CodeTerminalPanel
        initialId={terminalId}
        // A new key, so an open panel moves to this tab.
        key={terminalId ?? "terminal"}
        sessionId={sessionId}
      />
    ),
    hideHeader: true,
    id: PANEL_ID,
    title: "Terminal",
  });
}
