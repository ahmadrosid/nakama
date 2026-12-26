import type { AgentChannel, CodeTerminal } from "@nakama/core";
import { Button } from "@nakama/ui/button";
import { toast } from "@nakama/ui/toast";
import { cn } from "@nakama/ui/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { FitAddon, Ghostty, Terminal } from "ghostty-web";
import { ComputerTerminal01Icon, PlusSignIcon } from "hugeicons-react";
import { useContext, useEffect, useEffectEvent, useRef, useState } from "react";
import {
  PanelTab,
  PanelTabRow,
} from "@/components/chat/attachment-detail-panel";
import { CodePanelTabsContext } from "@/context/chat-attachment-panel-context-shared";
import { useChatAttachmentPanel } from "@/context/use-chat-attachment-panel";
import { useTheme } from "@/context/use-theme";
import { client, formatError } from "@/lib/client";
import {
  isCodeModeAvailable,
  isMacPlatform,
  usePanelShortcut,
} from "@/lib/code-mode";
import { followTerminal } from "@/lib/code-terminal-socket";
import { queryKeys } from "@/lib/query-keys";

const PANEL_ID = "code-terminal";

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
  const otherTabs = useContext(CodePanelTabsContext);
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
    <div className="flex min-h-0 flex-1 flex-col" data-no-swipe="">
      <PanelTabRow>
        <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
          {otherTabs}
          {list.map((terminal, index) => (
            <PanelTab
              icon={<TerminalIcon />}
              key={terminal.id}
              label={index === 0 ? "Terminal" : `Terminal ${index + 1}`}
              onClose={() => closeTab(terminal.id)}
              onSelect={() => setActiveId(terminal.id)}
              selected={terminal.id === active?.id}
            />
          ))}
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
      </PanelTabRow>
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
  const showPanel = useShowTerminalPanel(sessionId);
  const open = panel.activeId === PANEL_ID;
  const enabled = channel === "code" && isCodeModeAvailable();

  const toggle = () => (open ? panel.hide(PANEL_ID) : showPanel());

  // Cmd+J (Ctrl+J off a Mac) opens and closes the panel.
  usePanelShortcut({
    enabled,
    key: "j",
    shift: false,
    toggle,
  });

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
      title={`Terminal (${isMacPlatform() ? "⌘J" : "Ctrl+J"})`}
      variant="ghost"
    >
      <ComputerTerminal01Icon aria-hidden className="size-4" />
    </Button>
  );
}

function TerminalIcon() {
  return <ComputerTerminal01Icon aria-hidden className="size-3.5 shrink-0" />;
}

/**
 * The Terminal tab and the new-terminal button in the header of the other Code
 * panels. The Terminal panel draws its own.
 */
export function CodeTerminalTabs({ sessionId }: { sessionId: string }) {
  const { activeId } = useChatAttachmentPanel();
  const showPanel = useShowTerminalPanel(sessionId);
  const queryClient = useQueryClient();

  const create = useMutation({
    mutationFn: () =>
      client.createCodeTerminal(sessionId, { cols: 80, rows: 24 }),
    onError: (error) => toast(formatError(error)),
    onSuccess: async (terminal) => {
      // Also a list no panel reads, so the panel that opens has the new one.
      await queryClient.refetchQueries({
        queryKey: queryKeys.codeTerminals(sessionId),
      });
      showPanel(terminal.id);
    },
  });

  if (activeId === PANEL_ID || !isCodeModeAvailable()) {
    return null;
  }

  return (
    <>
      <PanelTab
        icon={<TerminalIcon />}
        label="Terminal"
        onSelect={() => showPanel()}
        selected={false}
      />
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
    </>
  );
}

/**
 * Opens the Terminal panel of chat `sessionId`, on the `terminalId` tab when
 * one is given.
 */
export function useShowTerminalPanel(sessionId: string) {
  const { show } = useChatAttachmentPanel();

  return (terminalId?: string) =>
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
