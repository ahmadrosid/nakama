import { expect, spyOn, test } from "bun:test";
import { ProcessTerminal } from "@earendil-works/pi-tui";
import { PersistentPrompt } from "./persistent-prompt";
import { TerminalInput } from "./terminal-input";

// Kitty protocol terminals send Esc as CSI 27 u.
test.each(["\x1b", "\x1b[27u"])("one Esc press %j stops a reply", (key) => {
  let send: (data: string) => void = () => {};

  let stops = 0;
  let value = "";

  const spies = [
    spyOn(ProcessTerminal.prototype, "start").mockImplementation((onInput) => {
      send = onInput;
    }),
    spyOn(ProcessTerminal.prototype, "stop").mockImplementation(() => {}),
    spyOn(process.stdout, "write").mockReturnValue(true),
  ];

  const terminalInput = new TerminalInput();

  const prompt = new PersistentPrompt({
    onAbortStream: () => {
      stops += 1;
    },
    onCancel: () => {},
    onSubmit: () => {},
    renderer: {
      appendOutputLine: () => {},
      setComposerState: (state) => {
        value = state.value;
      },
    },
    terminalInput,
  });

  try {
    terminalInput.start();
    prompt.start();
    send(key);
    expect(stops).toBe(1);

    // The next key is typed as usual and does not stop again.
    send("a");
    expect(stops).toBe(1);
    expect(value).toBe("a");
  } finally {
    prompt.stop();
    terminalInput.stop();

    for (const spy of spies) {
      spy.mockRestore();
    }
  }
});
