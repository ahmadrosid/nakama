import { expect, test } from "bun:test";
import { formatToolResult } from "./chat-stream";

test("a background bash run shows its output", () => {
  expect(
    formatToolResult("bash", {
      command: "bun run dev",
      exitCode: 1,
      id: "job",
      output: "EADDRINUSE\r\n",
    })
  ).toBe("EADDRINUSE\n\n[exit code 1]");
});
