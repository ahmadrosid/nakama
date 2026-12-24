import {
  type BackgroundJob,
  type BackgroundJobOutput,
  formatClientError,
} from "@nakama/core";
import { type StyledLine, styledLine } from "./styled-text";
import { getTerminalColumns, getTerminalRows } from "./terminal-layout";
import { stripAnsi, truncateText } from "./text-measure";

const KEY_UP = "\x1b[A";

const KEY_DOWN = "\x1b[B";

const KEY_ESC = "\x1b";

const REFRESH_MS = 1000;

const MAX_OUTPUT_LINES = 12;

/** One line of untrusted output, as the terminal would show it. */
function plainText(line: string): string {
  const shown = stripAnsi(line.trimEnd().split("\r").at(-1) ?? "");

  // Control characters would move the cursor.
  return shown.replace(/\t/g, "  ").replace(/[\x00-\x1f\x7f-\x9f]/g, "");
}

/**
 * The jobs under the prompt. Down selects the job line, Enter opens the list
 * and then a job's output, and Esc or Up goes back one step.
 */
export function createJobPanel(options: {
  /** A job was stopped. */
  onChange: () => void;
  read: (id: string) => Promise<BackgroundJobOutput>;
  render: (lines: StyledLine[] | null) => void;
  stop: (id: string) => Promise<void>;
}) {
  let all: BackgroundJob[] = [];
  /** The jobs on screen: no history from before the list opened. */
  let jobs: BackgroundJob[] = [];
  let hiddenIds = new Set<string>();
  let view: "closed" | "line" | "list" | "output" = "closed";
  let selectedId = "";
  let output = "";
  let notice = "";
  let timer: ReturnType<typeof setTimeout> | undefined;

  const filterJobs = () => {
    if (view === "closed") {
      hiddenIds = new Set(
        all.filter((job) => job.exitCode !== null).map((job) => job.id)
      );
    }

    // A job that ends while the list is open stays, until it runs again.
    jobs = all.filter(
      (job) =>
        job.exitCode === null ||
        (view === "output" && job.id === selectedId) ||
        !(
          hiddenIds.has(job.id) ||
          all.some(
            (other) => other.exitCode === null && other.command === job.command
          )
        )
    );
  };

  const selectedIndex = () =>
    Math.max(
      0,
      jobs.findIndex((job) => job.id === selectedId)
    );

  const render = () => {
    if (view === "closed" || view === "line") {
      options.render(view === "line" ? [] : null);

      return;
    }

    const width = getTerminalColumns();

    const lines = jobs.map((job) => {
      const selected = job.id === jobs[selectedIndex()]?.id;
      const state = job.exitCode === null ? "running" : `exit ${job.exitCode}`;

      const command = truncateText(
        plainText(job.command.split("\n")[0] ?? ""),
        Math.max(1, width - state.length - 5)
      );

      return styledLine(
        `${selected ? "›" : " "} ${command}  ${state}`,
        selected ? { color: "cyan" } : {}
      );
    });

    if (view === "output") {
      // The prompt stays on screen in a short terminal.
      const room = Math.min(
        MAX_OUTPUT_LINES,
        Math.max(1, Math.floor(getTerminalRows() / 3))
      );

      for (const line of (output.trimEnd() || "(no output)")
        .split("\n")
        .slice(-room)) {
        lines.push(
          styledLine(`  ${truncateText(plainText(line), width - 3)}`, {
            dim: true,
          })
        );
      }
    }

    if (notice) {
      lines.push(
        styledLine(truncateText(plainText(notice), width - 1), {
          color: "yellow",
        })
      );
    }

    lines.push(
      styledLine(
        truncateText(
          view === "list"
            ? "↑↓ select · Enter output · x stop · Esc back"
            : "x stop · Esc back",
          width - 1
        ),
        { dim: true }
      )
    );
    options.render(lines);
  };

  const showNotice = (text: string) => {
    notice = text;
    render();
  };

  const show = (next: typeof view) => {
    clearTimeout(timer);
    notice = "";
    output = "";
    view = next;
    filterJobs();
    render();
  };

  const close = () => {
    if (view !== "closed") {
      show("closed");
    }
  };

  const back = () => {
    if (view === "output" && jobs.length > 1) {
      show("list");
    } else {
      show(view === "line" ? "closed" : "line");
    }
  };

  /** Reads the output again each second while it is on screen. */
  const refresh = async (id: string): Promise<void> => {
    clearTimeout(timer);

    try {
      const job = await options.read(id);

      if (view !== "output" || id !== selectedId) {
        return;
      }

      ({ output } = job);
      notice = "";
      render();

      if (job.exitCode !== null) {
        return;
      }
    } catch (error) {
      if (view !== "output" || id !== selectedId) {
        return;
      }

      showNotice(formatClientError(error));
    }

    clearTimeout(timer);
    timer = setTimeout(() => void refresh(id), REFRESH_MS);
  };

  const stop = async (job: BackgroundJob): Promise<void> => {
    showNotice("Stopping…");

    try {
      await options.stop(job.id);
      showNotice("");
      options.onChange();
    } catch (error) {
      showNotice(formatClientError(error));
    }
  };

  const openOutput = (id: string) => {
    selectedId = id;
    show("output");
    void refresh(id);
  };

  /** Enter on the job line. One running job needs no list to choose from. */
  const openJobs = () => {
    const running = jobs.filter((job) => job.exitCode === null);

    if (running.length === 1 && running[0]) {
      openOutput(running[0].id);
    } else {
      selectedId = running.at(-1)?.id ?? "";
      show("list");
    }
  };

  return {
    close,
    /** True when the panel used the key. */
    onKey(key: string, canOpen: boolean): boolean {
      if (view === "closed") {
        const running = jobs.some((job) => job.exitCode === null);

        if (!(key === KEY_DOWN && canOpen && running)) {
          return false;
        }

        show("line");

        return true;
      }

      const index = selectedIndex();
      const job = jobs[index];

      if (key === KEY_ESC || (key === KEY_UP && (view !== "list" || !index))) {
        back();

        return true;
      }

      if (key === KEY_UP || key === KEY_DOWN) {
        if (view === "list") {
          selectedId =
            jobs[key === KEY_UP ? index - 1 : index + 1]?.id ?? selectedId;
          render();
        }

        return true;
      }

      if (key === "\r") {
        if (view === "line") {
          openJobs();
        } else if (view === "list" && job) {
          openOutput(job.id);
        }

        return true;
      }

      if (key === "x" && view !== "line") {
        if (job?.exitCode === null) {
          void stop(job);
        }

        return true;
      }

      // The mouse wheel scrolls the chat; any other key goes to the prompt.
      if (!key.startsWith("\x1b[<")) {
        close();
      }

      return false;
    },
    update(next: BackgroundJob[]): void {
      all = next;
      filterJobs();

      const running = jobs.some((job) => job.exitCode === null);

      if (jobs.length === 0 || (view === "line" && !running)) {
        close();
      } else if (
        view === "output" &&
        !jobs.some((job) => job.id === selectedId)
      ) {
        show("list");
      } else if (view !== "closed") {
        render();
      }
    },
  };
}
