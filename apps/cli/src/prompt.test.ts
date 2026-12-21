import { describe, expect, test } from "bun:test";
import { PassThrough } from "node:stream";
import { PromptCancelledError, promptChoice } from "./prompt";

function choose(keys: string[], initial?: number): Promise<number> {
  const input = new PassThrough();

  const choice = promptChoice(
    ["No", "Yes"],
    { initial },
    input,
    new PassThrough()
  );

  for (const key of keys) {
    input.write(key);
  }

  return choice;
}

describe("promptChoice", () => {
  test("Enter picks the highlighted option; arrows move and wrap", async () => {
    expect(await choose(["\r"])).toBe(0);
    expect(await choose(["\r"], 1)).toBe(1);
    expect(await choose(["\x1b[B", "\r"])).toBe(1);
    expect(await choose(["\x1b[A", "\r"])).toBe(1);
    expect(await choose(["\x1b[B\x1b[B\r"])).toBe(0);
    expect(await choose(["\x1bOB", "\r"])).toBe(1);
  });

  test("an arrow key split across reads is not taken as Esc", async () => {
    expect(await choose(["\x1b", "[B", "\r"])).toBe(1);
  });

  test("hides the cursor while open and shows it again after any answer", async () => {
    for (const key of ["\r", "\x1b", "\x03"]) {
      const input = new PassThrough();
      const output = new PassThrough();
      let written = "";
      output.on("data", (chunk) => {
        written += chunk.toString();
      });

      const choice = promptChoice(["No", "Yes"], {}, input, output).catch(
        () => -1
      );

      input.write(key);
      await choice;

      expect(written.startsWith("\x1b[?25l")).toBe(true);
      expect(written.endsWith("\x1b[?25h")).toBe(true);
    }
  });

  test("Esc, Ctrl+C and Ctrl+D cancel", async () => {
    for (const key of ["\x1b", "\x03", "\x04"]) {
      await expect(choose([key])).rejects.toBeInstanceOf(PromptCancelledError);
    }
  });
});
