import { expect, test } from "bun:test";
import type { ChatMessage, JsonValue } from "@nakama/core";
import { JOB_ENDED_PREFIX } from "@nakama/core/contract";
import { findCreatedPullRequestUrl } from "./created-pull-request";

const URL = "https://github.com/acme/app/pull/12";

function ran(
  input: Record<string, JsonValue>,
  output = URL,
  name = "bash"
): ChatMessage[] {
  return [
    {
      content: "",
      role: "assistant",
      toolCalls: [{ arguments: input, id: "call_1", name }],
    },
    {
      content: JSON.stringify({ stdout: output }),
      name,
      role: "tool",
      toolCallId: "call_1",
    },
  ];
}

test.each([
  "gh pr create --fill",
  "gh pr new --fill",
  "gh -R acme/app pr create --fill",
  "gh pr -R acme/app create --fill",
  "git push -u origin x 2>&1 && gh pr create --title 'a; b' --body \"it's\"",
  'GH_TOKEN="$(gh auth token)" gh pr create --fill',
  'url="$(gh pr create --fill)"; echo "$url"',
  "if true; then gh pr create --fill; fi",
  "cat > b.md <<'EOF'\nIt's done\nEOF\ngh pr create --title 'x' --body-file b.md",
  "gh pr create --title x --body \"$(cat <<'EOF'\nIt's done\nEOF\n)\"",
  "gh api repos/acme/app/pulls -f title=x -f head=b -f base=main",
  "gh api repos/acme/app/pulls \\\n  --field title='a & b' --raw-field head=b",
  "gh api --method POST /repos/acme/app/pulls --input b.json",
  "gh api -XPOST 'repos/acme/app/pulls' --input b.json --jq .html_url",
  "bash -lc 'gh pr create --fill'",
])("finds the pull request that this command made: %s", (command) => {
  expect(findCreatedPullRequestUrl(ran({ command }))).toBe(URL);
});

test.each([
  'grep -rn "gh pr create" docs',
  "rg 'x; gh pr create' docs",
  "echo gh pr create",
  "cat > a.md <<EOF\ngh pr create --fill\nEOF\ngh pr view 12",
  "gh pr view 12",
  "gh pr create-check",
  "gh api repos/acme/app/pulls",
  "gh api -X GET repos/acme/app/pulls -f state=open",
  "gh api repos/acme/app/pulls/12/comments -f body=x",
])("ignores a link in the output of: %s", (command) => {
  expect(findCreatedPullRequestUrl(ran({ command }))).toBeNull();
});

test("reads a command given as a list, and no tool that is not a shell", () => {
  expect(
    findCreatedPullRequestUrl(
      ran({ command: ["bash", "-lc", "gh pr create --fill"] })
    )
  ).toBe(URL);
  expect(
    findCreatedPullRequestUrl(
      ran({ content: "gh pr create", path: "a.md" }, URL, "write_file")
    )
  ).toBeNull();
});

test("finds the pull request of a background command that ended later", () => {
  const command = "git push && gh pr create --fill";
  const started = ran({ background: true, command }, "");

  const read = (job: string): ChatMessage[] => [
    ...started,
    {
      content: JSON.stringify({ command: job, exitCode: 0, output: URL }),
      name: "job",
      role: "tool",
      toolCallId: "call_2",
    },
  ];

  const woken = (job: string): ChatMessage[] => [
    ...started,
    {
      content: `${JOB_ENDED_PREFIX}bun test\nExit code: 0\n\nLast output:\nok\n\n${JOB_ENDED_PREFIX}${job}\nExit code: 0\n\nLast output:\n${URL}`,
      role: "user",
    },
  ];

  expect(findCreatedPullRequestUrl(started)).toBeNull();
  expect(findCreatedPullRequestUrl(read(command))).toBe(URL);
  expect(findCreatedPullRequestUrl(woken(command))).toBe(URL);
  expect(findCreatedPullRequestUrl(read("gh pr view 12"))).toBeNull();
  expect(findCreatedPullRequestUrl(woken("gh pr view 12"))).toBeNull();
});
