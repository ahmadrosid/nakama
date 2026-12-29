import { expect, spyOn, test } from "bun:test";
import {
  type Component,
  CURSOR_MARKER,
  TuiMainScreen,
} from "@earendil-works/pi-tui";
import { plainLine } from "./styled-text";
import { TerminalRenderer } from "./terminal-renderer";

async function withRenderer(
  run: (renderer: TerminalRenderer, lines: () => readonly string[]) => void
): Promise<void> {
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

  try {
    renderer.apply();
    await renderer.anchorFromCursor();
    run(renderer, () => frame?.render(80) ?? []);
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
}

test("the terminal cursor stays on the input while jobs run", async () => {
  await withRenderer((renderer, lines) => {
    const cursorLine = () =>
      lines().find((line) => line.includes(CURSOR_MARKER));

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
  });
});

test("a notice shows while scrolled up and does not split a streamed reply", async () => {
  await withRenderer((renderer, lines) => {
    const composer = {
      cursorVisible: true,
      prefix: "> ",
      selectedIndex: 0,
      suggestions: [],
      value: "",
    };

    for (let index = 0; index < 100; index += 1) {
      renderer.appendOutputLine(`line ${index}`);
    }

    renderer.beginStream();
    renderer.appendStreamChunk("one unbro");
    renderer.scrollPage(2);
    renderer.setComposerState({ ...composer, notice: "attach failed" });
    expect(renderer.isAtLatest()).toBe(false);
    expect(lines().join("\n")).toContain("attach failed");

    renderer.setComposerState(composer);
    renderer.appendStreamChunk("ken reply");
    renderer.endStream();
    renderer.scrollToLatest();
    expect(lines().some((line) => line.includes("unbroken"))).toBe(true);
  });
});
