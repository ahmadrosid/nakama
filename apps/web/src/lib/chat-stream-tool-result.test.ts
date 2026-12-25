import { expect, test } from "bun:test";
import { formatToolActionLabel, formatToolResult } from "./chat-stream";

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
