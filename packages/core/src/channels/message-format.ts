import type { AutomationRunStatus } from "../contract";

const TELEGRAM_MAX_LENGTH = 4096;

const WHATSAPP_MAX_LENGTH = 4096;

const EMAIL_BODY_MAX_LENGTH = 100_000;

/** For channels whose adapter cannot split long text into several messages. */
export function truncateForChannel(
  text: string,
  channel: "email" | "whatsapp"
): string {
  const max = channel === "email" ? EMAIL_BODY_MAX_LENGTH : WHATSAPP_MAX_LENGTH;

  if (text.length <= max) {
    return text;
  }

  const suffix = "\n\n… (truncated)";

  return `${text.slice(0, cutIndex(text, max - suffix.length))}${suffix}`;
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** `index`, moved so the cut keeps an emoji or an accented letter whole. */
export function cutIndex(text: string, index: number): number {
  const start = graphemes.segment(text).containing(index)?.index ?? index;

  if (start > 0) {
    return start;
  }

  // One character fills the limit: keep at least a surrogate pair whole.
  if ((text.codePointAt(index - 1) ?? 0) > 0xff_ff) {
    return index > 1 ? index - 1 : index + 1;
  }

  return index;
}

export function formatAutomationDeliveryMessage(options: {
  automationName: string;
  status: AutomationRunStatus;
  completedAt: string;
  body: string;
}): AutomationDeliveryMessage {
  const label = options.status === "failed" ? "failed" : "completed";
  const subject = `[Nakama] ${options.automationName} — ${label}`;

  const text = [
    subject,
    options.completedAt,
    "",
    options.body.trim() || "(no output)",
  ].join("\n");

  return { subject, text };
}

interface AutomationDeliveryMessage {
  subject: string;
  text: string;
}

export function splitMessageChunks(
  text: string,
  maxLength = TELEGRAM_MAX_LENGTH
): string[] {
  const trimmed = text.trim();

  if (!trimmed) {
    return [];
  }

  if (trimmed.length <= maxLength) {
    return [trimmed];
  }

  const chunks: string[] = [];
  let remaining = trimmed;
  // Opening line of a code fence that the previous chunk closed early.
  let openFence: string | null = null;

  while (remaining) {
    const prefix = openFence === null ? "" : `${openFence}\n`;

    if (prefix.length + remaining.length <= maxLength) {
      chunks.push(prefix + remaining);
      break;
    }

    const fenceClose =
      openFence === null ? FENCE_CLOSE : `\n${fenceRun(openFence)}`;

    const budget = Math.max(
      1,
      maxLength -
        prefix.length -
        Math.max(fenceClose.length, FENCE_CLOSE.length)
    );

    let splitAt = findSplitIndex(remaining, budget);

    // A one-unit budget must consume the pair to keep splitting moving.
    if ((remaining.codePointAt(splitAt - 1) ?? 0) > 0xff_ff) {
      splitAt += splitAt === 1 ? 1 : -1;
    }

    const body = remaining.slice(0, splitAt).trimEnd();
    const fenceAfter = fenceStateAfter(body, openFence);

    chunks.push(
      `${prefix}${body}${fenceAfter === null ? "" : `\n${fenceRun(fenceAfter)}`}`
    );
    // A fence line too long to repeat reopens as a bare fence.
    openFence =
      fenceAfter !== null && fenceAfter.length > maxLength / 2
        ? fenceRun(fenceAfter)
        : fenceAfter;

    let rest = remaining.slice(splitAt);

    if (rest.startsWith("\n") || rest.startsWith(" ")) {
      rest = rest.slice(1);
    }

    // Keep code indentation; outside a fence, drop extra blank space.
    remaining = openFence === null ? rest.trimStart() : rest;
  }

  return chunks;
}

const FENCE_CLOSE = "\n```";

/** Last newline in the budget, else last space, else a hard cut. */
function findSplitIndex(text: string, budget: number): number {
  const newline = text.lastIndexOf("\n", budget);

  if (newline >= budget / 2) {
    return newline;
  }

  const splitAt = Math.max(newline, text.lastIndexOf(" ", budget));

  if (splitAt > 0) {
    return splitAt;
  }

  return cutIndex(text, budget);
}

/** Fence opening line still open after `body`, or null when closed. */
function fenceStateAfter(
  body: string,
  openFence: string | null
): string | null {
  let state = openFence;

  for (const line of body.split("\n")) {
    const trimmedLine = line.trim();
    const run = fenceRun(trimmedLine);

    if (run.length < 3) {
      continue;
    }

    if (state === null) {
      // "```npm i```" opens and closes on one line: not a block.
      if (!trimmedLine.slice(run.length).includes("```")) {
        state = trimmedLine;
      }
    } else if (trimmedLine === run && run.length >= fenceRun(state).length) {
      state = null;
    }
  }

  return state;
}

/** Leading backtick run of a fence line. */
function fenceRun(line: string): string {
  return /^`*/.exec(line)?.[0] ?? "";
}
