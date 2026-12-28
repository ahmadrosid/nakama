import {
  formatPendingDisplayLines,
  type PendingMessage,
} from "./message-queue";
import { normalizePastedText, splitInputDisplayLines } from "./prompt-display";
import {
  cloneStyledLine,
  plainLine,
  type StyledLine,
  styledLine,
} from "./styled-text";
import type { TerminalInput } from "./terminal-input";
import { getTerminalColumns, TerminalLayout } from "./terminal-layout";
import { truncateText, visibleLength, wrapText } from "./text-measure";

interface ComposerSuggestion {
  description: string;
  label: string;
}

export interface ComposerState {
  cursorVisible: boolean;
  imageCount?: number;
  /** Marked row and total, such as `9/16`, when the menu does not show all rows. */
  menuPosition?: string;
  /** Shown above the input, so it stays visible and never splits a reply. */
  notice?: string;
  prefix: string;
  selectedIndex: number;
  suggestions: ComposerSuggestion[];
  value: string;
}

export interface UserMessageOptions {
  placement?: "scroll" | "below_status";
  prefix?: string;
}

export interface TerminalRendererState {
  composer: ComposerState;
  /** Lines under the selected job line. Null while the prompt has the keys. */
  jobPanel: StyledLine[] | null;
  pendingMessages: PendingMessage[];
  runningJobs: number;
  statusLine: StyledLine | null;
}

function buildComposerLines(
  state: Pick<
    TerminalRendererState,
    "composer" | "jobPanel" | "pendingMessages" | "runningJobs"
  >,
  width = getTerminalColumns()
) {
  const composerWidth = Math.max(1, width);

  const composerSurfaceLine = (content: string) => {
    const padding = " ".repeat(
      Math.max(0, composerWidth - visibleLength(content))
    );

    return {
      segments: `${content}${padding}`
        .split(/(\[(?:Text|Image) #\d+\])/)
        .flatMap(
          (part) =>
            styledLine(part, {
              background: "surface",
              ...(/^\[(?:Text|Image) #\d+\]$/.test(part)
                ? { color: "cyan" as const }
                : undefined),
            }).segments
        ),
    };
  };

  const pendingLines = formatPendingDisplayLines(
    state.pendingMessages,
    width
  ).map((line) => styledLine(line, { dim: true }));

  const images = Array.from(
    { length: state.composer.imageCount ?? 0 },
    (_, index) => `[Image #${index + 1}] `
  ).join("");

  const display = images + normalizePastedText(state.composer.value);
  // Reserve cursor space during both blink phases so input never reflows.
  const inputWidth = Math.max(1, composerWidth - 1);

  const inputLines = splitInputDisplayLines(
    display,
    state.composer.prefix.length,
    inputWidth
  );

  const continuationPrefix = " ".repeat(state.composer.prefix.length);
  const lines: StyledLine[] = [...pendingLines];

  if (state.composer.notice) {
    lines.push(
      ...wrapText(state.composer.notice, composerWidth).map((line) =>
        styledLine(line, { color: "yellow" })
      )
    );
  }

  lines.push(composerSurfaceLine(""));

  for (let index = 0; index < inputLines.length; index += 1) {
    const lineText = inputLines[index] ?? "";
    const linePrefix = index === 0 ? state.composer.prefix : continuationPrefix;
    const isLastInputLine = index === inputLines.length - 1;

    const cursor =
      state.composer.cursorVisible && isLastInputLine && !state.jobPanel
        ? "▌"
        : "";

    const content = `${linePrefix}${lineText}${cursor}`;

    lines.push(composerSurfaceLine(content));
  }

  const cursorIndex = lines.length - 1;

  lines.push(composerSurfaceLine(""));

  if (state.runningJobs > 0) {
    const count = `${state.runningJobs} ${state.runningJobs === 1 ? "job" : "jobs"} running`;

    if (!state.jobPanel) {
      lines.push(styledLine(`○ ${count} · ↓`, { dim: true }));
    } else if (state.jobPanel.length > 0) {
      lines.push(styledLine(`● ${count}`, { color: "green" }));
    } else {
      lines.push(
        styledLine(`● ${count} · Enter to view`, {
          background: "surface",
          bold: true,
          color: "green",
        })
      );
    }
  }

  lines.push(...(state.jobPanel ?? []));

  const labelWidth = 14;
  const suggestionPrefixWidth = labelWidth + 3;

  for (let index = 0; index < state.composer.suggestions.length; index += 1) {
    const suggestion = state.composer.suggestions[index];
    const selected = index === state.composer.selectedIndex;
    const marker = selected ? "›" : " ";
    const label = truncateText(suggestion.label, labelWidth);
    const labelPadding = Math.max(0, labelWidth - visibleLength(label));
    const descriptionWidth = Math.max(0, width - suggestionPrefixWidth);
    const description = truncateText(suggestion.description, descriptionWidth);
    const content = `${marker} ${label}${" ".repeat(labelPadding)} ${description}`;

    lines.push(
      selected ? styledLine(content, { color: "cyan" }) : plainLine(content)
    );
  }

  if (state.composer.menuPosition) {
    lines.push(styledLine(`  ${state.composer.menuPosition}`, { dim: true }));
  }

  return { cursorIndex, lines };
}

function cloneComposerState(state: ComposerState): ComposerState {
  return {
    ...state,
    suggestions: [...state.suggestions],
  };
}

export class TerminalRenderer {
  private readonly layout: TerminalLayout;
  private state: TerminalRendererState = {
    composer: {
      cursorVisible: true,
      prefix: "> ",
      selectedIndex: 0,
      suggestions: [],
      value: "",
    },
    jobPanel: null,
    pendingMessages: [],
    runningJobs: 0,
    statusLine: null,
  };

  constructor(
    terminalInput: TerminalInput | null = null,
    layout: TerminalLayout = new TerminalLayout(terminalInput)
  ) {
    this.layout = layout;
  }

  apply(): boolean {
    return this.layout.apply();
  }

  async anchorFromCursor(): Promise<void> {
    await this.layout.anchorFromCursor();
  }

  reset(): void {
    this.state = {
      composer: {
        cursorVisible: true,
        prefix: "> ",
        selectedIndex: 0,
        suggestions: [],
        value: "",
      },
      jobPanel: null,
      pendingMessages: [],
      runningJobs: 0,
      statusLine: null,
    };
    this.layout.reset();
  }

  isEnabled(): boolean {
    return this.layout.isEnabled();
  }

  clear(): void {
    this.state.statusLine = null;
    this.layout.clear();
  }

  setComposerState(state: ComposerState): void {
    this.state.composer = cloneComposerState(state);
    this.renderComposer();
  }

  setPendingMessages(messages: PendingMessage[]): void {
    this.state.pendingMessages = [...messages];
    this.renderComposer();
  }

  setJobPanel(lines: StyledLine[] | null): void {
    this.state.jobPanel = lines;
    this.renderComposer();
  }

  setRunningJobs(count: number): void {
    if (this.state.runningJobs !== count) {
      this.state.runningJobs = count;
      this.renderComposer();
    }
  }

  setStatusLine(text: StyledLine | null): void {
    this.state.statusLine = text ? cloneStyledLine(text) : null;

    if (text === null) {
      this.layout.clearStatusLine();

      return;
    }

    this.layout.writeStatusLine(text);
  }

  beginStream(): void {
    this.state.statusLine = null;
    this.layout.beginMessage("assistant");
    this.layout.beginStream();
  }

  endStream(): void {
    this.state.statusLine = null;
    this.layout.endStream();
    this.layout.endMessage();
  }

  appendStreamChunk(text: string): void {
    this.layout.writeScroll(text);
  }

  appendOutputLine(text: string | StyledLine): void {
    this.layout.beginMessage("output");
    this.layout.writelnScroll(text);
    this.layout.endMessage();
  }

  appendStoppedLine(): void {
    this.layout.beginMessage("stopped");
    this.layout.writelnScroll("[stopped]");
    this.layout.endMessage();
  }

  appendResumedLine(text: string): void {
    this.layout.beginMessage("resumed");
    this.layout.writelnScroll(text);
    this.layout.endMessage();
  }

  appendToolLine(text: string | StyledLine): void {
    this.layout.beginMessage("tool");
    this.layout.writelnScroll(text);
    this.layout.endMessage();
  }

  appendUserMessage(line: string, options: UserMessageOptions = {}): void {
    const prefix = options.prefix ?? "> ";
    const placement = options.placement ?? "scroll";
    const lines = line.split("\n");

    this.layout.beginMessage("user");

    for (let index = 0; index < lines.length; index += 1) {
      const linePrefix = index === 0 ? prefix : " ".repeat(prefix.length);
      const text = `${linePrefix}${lines[index] ?? ""}`;

      if (placement === "below_status") {
        this.layout.writelnBelowStatus(text);
      } else {
        this.layout.writelnScroll(text);
      }
    }

    this.layout.endMessage();
  }

  scrollPage(deltaPages: number): void {
    this.layout.scrollPage(deltaPages);
  }

  scrollLines(deltaLines: number): void {
    this.layout.scrollLines(deltaLines);
  }

  isAtLatest(): boolean {
    return this.layout.isAtLatest();
  }

  scrollToLatest(): void {
    this.layout.scrollToLatest();
  }

  setDebugOverlay(enabled: boolean): void {
    this.layout.setDebugOverlay(enabled);
  }

  isDebugOverlayEnabled(): boolean {
    return this.layout.isDebugOverlayEnabled();
  }

  private renderComposer(): void {
    const { cursorIndex, lines } = buildComposerLines(this.state);
    this.layout.setInputLines(lines, cursorIndex);
  }
}
