import { describe, expect, spyOn, test } from "bun:test";
import { createSerializedQueue } from "./message-queue";
import { styledLineText } from "./styled-text";
import { TerminalLayout } from "./terminal-layout";

describe("createSerializedQueue", () => {
  test("runs tasks one after another", async () => {
    const queue = createSerializedQueue();
    const order: number[] = [];

    const first = queue.enqueue(async () => {
      await Bun.sleep(20);
      order.push(1);
    });

    const second = queue.enqueue(async () => {
      order.push(2);
    });

    await Promise.all([first, second]);
    expect(order).toEqual([1, 2]);
  });

  test("continues after a rejected task", async () => {
    const queue = createSerializedQueue();
    const order: string[] = [];

    const first = queue.enqueue(async () => {
      order.push("a");
      throw new Error("fail");
    });

    const second = queue.enqueue(async () => {
      order.push("b");
    });

    await expect(first).rejects.toThrow("fail");
    await second;
    expect(order).toEqual(["a", "b"]);
  });
});

test("streamed text stays out of the message that starts next", async () => {
  const write = spyOn(process.stdout, "write").mockReturnValue(true);
  const terminals = [process.stdin, process.stdout];
  const before = terminals.map(({ isTTY }) => isTTY);

  for (const terminal of terminals) {
    terminal.isTTY = true;
  }

  const layout = new TerminalLayout();

  try {
    layout.apply();
    await layout.anchorFromCursor();
    layout.writeScroll("streamed reply");
    layout.beginMessage("user");
    layout.writelnScroll("next prompt");
    layout.endMessage();

    // Each message has a blank row before the next one.
    const rows = (layout.previousFrame?.lines ?? []).map(styledLineText);
    const reply = rows.findIndex((row) => row.includes("streamed reply"));
    const prompt = rows.findIndex((row) => row.includes("next prompt"));

    expect(reply).toBeGreaterThanOrEqual(0);
    expect(prompt).toBeGreaterThan(reply + 1);
  } finally {
    layout.reset();
    terminals.forEach((terminal, index) => {
      terminal.isTTY = before[index] ?? false;
    });
    write.mockRestore();
  }
});
