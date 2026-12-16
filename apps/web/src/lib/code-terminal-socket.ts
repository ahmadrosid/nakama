import type { Terminal } from "ghostty-web";

/** Under the server's WebSocket frame cap (48,000 bytes). */
const MAX_INPUT_FRAME_BYTES = 32 * 1024;

const RECONNECT_DELAY_MS = 1000;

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
