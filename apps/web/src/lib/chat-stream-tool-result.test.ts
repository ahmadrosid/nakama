import { expect, test } from "bun:test";
import {
  formatToolActionLabel,
  formatToolResult,
  isToolResultError,
} from "./chat-stream";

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

test("a bash run with an error and no output shows the error", () => {
  expect(
    formatToolResult("bash", { error: "It did not finish.", stdout: "" })
  ).toBe("It did not finish.");
  // OpenCode sends the same text in both.
  expect(formatToolResult("bash", { error: "denied", stdout: "denied" })).toBe(
    "denied"
  );
});

test("a failed command under another tool name reads as a failed bash run", () => {
  const result = { exitCode: 1, stdout: "No such file\n" };
  const output = formatToolResult("List files in 'nope'", result);

  expect(output).toBe("No such file\n\n[exit code 1]");
  expect(isToolResultError(result, output)).toBe(true);
});

test("a command that exits with 0 is not an error, whatever its output says", () => {
  const result = { exitCode: 0, stdout: "Error: old log line\n" };

  for (const tool of ["Read file 'app.log'", "bash"]) {
    expect(isToolResultError(result, formatToolResult(tool, result))).toBe(
      false
    );
  }
});

test("a tool result with more than a command's output keeps all its fields", () => {
  expect(
    formatToolResult("plugin_x", { exitCode: 0, files: ["a.md"], stdout: "ok" })
  ).toContain("a.md");
});

// Codex sends the whole command as the tool name.
const shellLabels = (command: string) => [
  formatToolActionLabel("bash", { command }),
  formatToolActionLabel(command, { command, cwd: "/w" }),
];

test.each([
  "cat > docs/note.md <<'EOF'\nhello\n\ngit push\nEOF",
  "cat > docs/note.md <<'EOF'\nhello\nEOF\n\n",
  "cat > docs/note.md <<-EOF\n\thello\n\tEOF",
  'cd /w && cat > docs/note.md << "EOF"\r\nhello\r\nEOF\r\n',
])("a heredoc write alone reads as a write: %j", (command) => {
  expect(shellLabels(command)).toEqual(["Wrote note.md", "Wrote note.md"]);
});

test.each([
  "cat > note.md <<'EOF'\nhello\nEOF\ngit commit -m x && git push",
  "cat > note.md <<-EOF\n\thello\n\tEOF\n\ngit commit -m x\ngit push",
  "cat > note.md <<'EOF' && git commit -m x && git push\nhello\nEOF",
])("a heredoc write names the commands that ran after it: %j", (command) => {
  for (const label of shellLabels(command)) {
    expect(label).toContain("note.md");
    expect(label).toContain("git commit -m x");
    expect(label).toContain("git push");
    expect(label).not.toContain("hello");
  }
});

test("a written plan is named by its action, not by its first line", () => {
  const label = formatToolActionLabel("write_plan", {
    plan: "## Goal\n\n1. One",
  });

  expect(label).not.toContain("Goal");
  expect(label).not.toContain("write_plan");
});
