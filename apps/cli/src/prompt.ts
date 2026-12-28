import * as readline from "node:readline/promises";
import type { ImageAttachment } from "@nakama/core";
import { serializeStyledLine, styledLine } from "./styled-text";
import { consumeTerminalInput } from "./terminal-input";
import { stripAnsi } from "./text-measure";

export class PromptCancelledError extends Error {
  constructor() {
    super("Prompt cancelled");
    this.name = "PromptCancelledError";
  }
}

export interface PromptLineResult {
  images?: ImageAttachment[];
  text: string;
}

/**
 * Non-TTY / pipe fallback. Sticky TTY input is PersistentPrompt.
 * TerminalLayout.apply() only fails when stdin/stdout are not TTY, so the old
 * raw-mode promptLine path was unreachable in production.
 */
export async function promptLine(
  prefix = "> ",
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout
): Promise<PromptLineResult> {
  const rl = readline.createInterface({ input, output });

  const closed = new Promise<never>((_, reject) => {
    rl.once("close", () => reject(new PromptCancelledError()));
  });

  try {
    const answer = await Promise.race([rl.question(prefix), closed]);

    return { text: answer.trimEnd() };
  } finally {
    rl.close();
  }
}

/**
 * Reads the lines of a chat without the sticky composer. Piped input can hold
 * many lines in one chunk and end while a reply prints, so one reader keeps the
 * lines that wait. At the end `next` rejects with PromptCancelledError.
 */
export function createLineReader(
  input: NodeJS.ReadableStream & { isTTY?: boolean } = process.stdin,
  output: NodeJS.WritableStream & { isTTY?: boolean } = process.stdout
) {
  // Keys typed on a terminal during a reply belong to the Esc listener.
  if (input.isTTY) {
    return {
      close: () => {},
      next: (prefix: string) => promptLine(prefix, input, output),
    };
  }

  const rl = readline.createInterface({ input });
  const lines = rl[Symbol.asyncIterator]();

  return {
    close: () => rl.close(),
    async next(prefix: string): Promise<PromptLineResult> {
      output.write(prefix);
      const line = await lines.next();

      if (line.done) {
        throw new PromptCancelledError();
      }

      const text = line.value.trimEnd();

      // The terminal does not echo piped input, so show which line gets the reply.
      if (output.isTTY) {
        output.write(`${stripAnsi(text)}\n`);
      }

      return { text };
    },
  };
}

const KEY_UP = new Set(["\x1b[A", "\x1bOA", "k"]);

const KEY_DOWN = new Set(["\x1b[B", "\x1bOB", "j", "\t"]);

const KEY_CANCEL = new Set(["\x1b", "\x03", "\x04"]);

/**
 * Arrow-key menu on a terminal. Resolves the chosen option's index; Esc,
 * Ctrl+C and Ctrl+D reject with PromptCancelledError, as promptLine does.
 * The menu is erased once it is answered.
 */
export function promptChoice(
  options: string[],
  { hint, initial = 0 }: { hint?: string; initial?: number } = {},
  input: NodeJS.ReadableStream & {
    setRawMode?: (mode: boolean) => void;
  } = process.stdin,
  output: NodeJS.WritableStream = process.stdout
): Promise<number> {
  const lines = options.length + (hint ? 1 : 0);
  let selected = initial;
  let pending = "";
  let escapeTimer: ReturnType<typeof setTimeout> | undefined;

  const draw = (again: boolean) => {
    const rows = options.map((option, index) =>
      index === selected
        ? serializeStyledLine({
            segments: [
              { style: { bold: true, color: "cyan" }, text: `❯ ${option}` },
            ],
          })
        : `  ${option}`
    );

    if (hint) {
      rows.push(serializeStyledLine(styledLine(hint, { dim: true })));
    }

    output.write(
      `${again ? `\x1b[${lines}A` : ""}${rows.map((row) => `\r\x1b[2K${row}\n`).join("")}`
    );
  };

  return new Promise((resolve, reject) => {
    const wasPaused = input.isPaused();

    // The cursor is hidden while the menu is open; an exit from a signal
    // handler still shows it again.
    const showCursor = () => output.write("\x1b[?25h");

    const finish = (done: () => void) => {
      clearTimeout(escapeTimer);
      process.removeListener("exit", showCursor);
      input.removeListener("data", onData);
      input.setRawMode?.(false);

      if (wasPaused) {
        input.pause();
      }

      output.write(`\x1b[${lines}A\r\x1b[J`);
      showCursor();
      done();
    };

    const press = (key: string): boolean => {
      if (KEY_CANCEL.has(key)) {
        finish(() => reject(new PromptCancelledError()));

        return true;
      }

      if (key === "\r" || key === "\n") {
        finish(() => resolve(selected));

        return true;
      }

      const step = KEY_UP.has(key) ? -1 : KEY_DOWN.has(key) ? 1 : 0;

      if (step) {
        selected = (selected + step + options.length) % options.length;
        draw(true);
      }

      return false;
    };

    const onData = (chunk: Buffer | string) => {
      clearTimeout(escapeTimer);
      const parsed = consumeTerminalInput(pending + chunk.toString());
      pending = parsed.pending;

      for (const key of parsed.events) {
        if (press(key)) {
          return;
        }
      }

      // A lone Esc looks like the start of an arrow key until nothing follows.
      if (pending === "\x1b") {
        escapeTimer = setTimeout(() => press("\x1b"), 50);
      }
    };

    process.once("exit", showCursor);
    output.write("\x1b[?25l");
    input.setRawMode?.(true);
    input.on("data", onData);
    input.resume();
    draw(false);
  });
}
