import { expect, spyOn, test } from "bun:test";
import { ProcessTerminal } from "@earendil-works/pi-tui";
import type { BackgroundJob } from "@nakama/core";
import { createJobPanel } from "./job-panel";
import { styledLineText } from "./styled-text";
import { TerminalInput } from "./terminal-input";

const UP = "\x1b[A";

const DOWN = "\x1b[B";

const ESC = "\x1b";

function setup(jobs: BackgroundJob[]) {
  let screen: string | null = null;
  const stopped: string[] = [];

  const panel = createJobPanel({
    onChange: () => {},
    read: async (id) => ({
      command: id,
      exitCode: 1,
      id,
      output: `old\n10%\rout-of-${id}\x1b]0;title\x07\x1b[2J\n`,
    }),
    render: (lines) => {
      screen = lines ? lines.map(styledLineText).join("\n") : null;
    },
    stop: async (id) => {
      stopped.push(id);
    },
  });

  panel.update(jobs);

  return { panel, screen: () => screen, stopped };
}

const jobs: BackgroundJob[] = [
  { command: "bun run dev", exitCode: null, id: "web" },
  { command: "bun run api", exitCode: null, id: "api" },
];

test("Down selects the line, Enter lists the jobs, then shows one", async () => {
  const { panel, screen, stopped } = setup(jobs);

  expect(panel.onKey(DOWN, false)).toBe(false);
  expect(screen()).toBeNull();

  expect(panel.onKey(DOWN, true)).toBe(true);
  expect(screen()).toBe("");

  panel.onKey("\r", true);
  const list = screen();
  expect(list).not.toBe("");
  panel.onKey(UP, true);

  panel.onKey("\r", true);
  await Bun.sleep(5);
  expect(screen()).toContain("out-of-web");
  // Output cannot drive the terminal.
  expect(screen()).not.toMatch(/10%|title|\x1b|\r/);

  panel.onKey("x", true);
  expect(stopped).toEqual(["web"]);

  // Back to the list, the line and the prompt, one step for each key.
  panel.onKey(ESC, true);
  expect(screen()?.split("\n")).toHaveLength(list?.split("\n").length ?? 0);
  panel.onKey(UP, true);
  expect(screen()).toBe("");
  panel.onKey(UP, true);
  expect(screen()).toBeNull();
});

test("one running job opens without the list", async () => {
  const { panel, screen } = setup(jobs.slice(0, 1));

  panel.onKey(DOWN, true);
  panel.onKey("\r", true);
  await Bun.sleep(5);
  expect(screen()).toContain("out-of-web");
  panel.onKey(ESC, true);
  expect(screen()).toBe("");
});

test("typing returns to the prompt, and x on the line stops nothing", () => {
  const { panel, screen, stopped } = setup(jobs);

  panel.onKey(DOWN, true);
  expect(panel.onKey("x", true)).toBe(false);
  expect(stopped).toEqual([]);
  expect(screen()).toBeNull();
});

test("the line goes away with the last running job", () => {
  const { panel, screen } = setup(jobs.slice(0, 1));

  panel.onKey(DOWN, true);
  panel.update([{ command: "bun run dev", exitCode: 0, id: "web" }]);
  expect(screen()).toBeNull();
});

test("a job that ends stays until the list closes", () => {
  const { panel, screen } = setup(jobs);
  const rows = () => screen()?.split("\n").length;

  panel.onKey(DOWN, true);
  panel.onKey("\r", true);
  const both = rows() ?? 0;

  const ended: BackgroundJob[] = [
    { command: "bun run dev", exitCode: 1, id: "web" },
    { command: "bun run api", exitCode: null, id: "api" },
    { command: "bun run docs", exitCode: null, id: "docs" },
  ];

  panel.update(ended);
  expect(rows()).toBe(both + 1);

  panel.onKey("h", true);
  panel.onKey(DOWN, true);
  panel.onKey("\r", true);
  expect(rows()).toBe(both);

  // A second run of the same command replaces the one that ended.
  panel.update([
    { command: "bun run dev", exitCode: 1, id: "web" },
    { command: "bun run api", exitCode: 1, id: "api" },
    { command: "bun run docs", exitCode: null, id: "docs" },
    { command: "bun run api", exitCode: null, id: "api-2" },
  ]);
  expect(rows()).toBe(both);
});

test("a stopped job leaves the list, and the last one closes it", async () => {
  const { panel, screen } = setup(jobs);

  panel.onKey(DOWN, true);
  panel.onKey("\r", true);
  panel.onKey("\r", true);
  await Bun.sleep(5);
  expect(screen()).toContain("out-of-api");

  // The server leaves a job the user stopped out of the next answer.
  panel.update(jobs.slice(0, 1));
  expect(screen()).not.toContain("out-of-api");
  expect(screen()).not.toBeNull();

  panel.update([]);
  expect(screen()).toBeNull();
});

test("Down stays free when no job runs", () => {
  const { panel } = setup([{ command: "x", exitCode: 1, id: "old" }]);

  expect(panel.onKey(DOWN, true)).toBe(false);
});

test("keys arrive the same from every keyboard protocol, and a lone Esc arrives", async () => {
  let send: (data: string) => void = () => {};

  const start = spyOn(ProcessTerminal.prototype, "start").mockImplementation(
    (onInput) => {
      send = onInput;
    }
  );

  const stop = spyOn(ProcessTerminal.prototype, "stop").mockImplementation(
    () => {}
  );

  const input = new TerminalInput();
  const keys: string[] = [];

  try {
    input.start();
    input.onInput((key) => keys.push(key));

    for (const [bytes, key] of [
      ["\x1bOB", DOWN],
      ["\x1b[1;1:1B", DOWN],
      ["\x1b[1;1:2B", DOWN],
      ["\x1b[1;129A", UP],
      ["\x1b[27u", ESC],
      ["\x1b[99;5u", "\x03"],
      ["\x1b[13;1:1u", "\r"],
      ["\x1b[13;2u", "\x1b[13;2u"],
    ] as const) {
      send(bytes);
      expect(keys.splice(0)).toEqual([key]);
    }

    // A key release is not a second press.
    send("\x1b[1;1:3B");
    expect(keys).toEqual([]);

    send(ESC);
    await Bun.sleep(80);
    expect(keys).toEqual([ESC]);
  } finally {
    input.stop();
    start.mockRestore();
    stop.mockRestore();
  }
});
