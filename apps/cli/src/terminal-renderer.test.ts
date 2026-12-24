import { expect, spyOn, test } from "bun:test";
import {
  type Component,
  CURSOR_MARKER,
  TuiMainScreen,
} from "@earendil-works/pi-tui";
import { plainLine } from "./styled-text";
import { TerminalRenderer } from "./terminal-renderer";

test("the terminal cursor stays on the input while jobs run", async () => {
  const stdin = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  const stdout = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
  let frame: Component | null = null;

  const spies = [
    spyOn(process.stdout, "write").mockReturnValue(true),
    spyOn(TuiMainScreen.prototype, "renderNow").mockImplementation(() => {}),
    spyOn(TuiMainScreen.prototype, "addChild").mockImplementation((child) => {
      frame = child;
    }),
  ];

  for (const stream of [process.stdin, process.stdout]) {
    Object.defineProperty(stream, "isTTY", { configurable: true, value: true });
  }

  const renderer = new TerminalRenderer();

  const cursorLine = () =>
    frame?.render(80).find((line) => line.includes(CURSOR_MARKER));

  try {
    renderer.apply();
    await renderer.anchorFromCursor();
    renderer.setComposerState({
      cursorVisible: true,

      prefix: "> ",
      selectedIndex: 0,
      suggestions: [],
      value: "typed text",
    });
    expect(cursorLine()).toContain("typed text");

    renderer.setRunningJobs(1);
    expect(cursorLine()).toContain("typed text");

    renderer.setJobPanel([plainLine("job one"), plainLine("job two")]);
    expect(cursorLine()).toContain("typed text");
  } finally {
    renderer.reset();

    for (const spy of spies) {
      spy.mockRestore();
    }

    for (const [stream, saved] of [
      [process.stdin, stdin],
      [process.stdout, stdout],
    ] as const) {
      if (saved) {
        Object.defineProperty(stream, "isTTY", saved);
      } else {
        Reflect.deleteProperty(stream, "isTTY");
      }
    }
  }
});
