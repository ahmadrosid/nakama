import { describe, expect, test } from "bun:test";
import {
  buildFileDiffRows,
  changedSpans,
  parseGitDiffRows,
} from "./file-diff.shared";

describe("buildFileDiffRows", () => {
  test("shows an added tool as one line instead of replacing the whole array", () => {
    const rows = buildFileDiffRows(
      '["read_file","search_files"]',
      '["bash","read_file","search_files"]',
      { formatJson: true }
    );

    expect(
      rows.filter((row) => row.type === "add").map((row) => row.text)
    ).toEqual(['  "bash",']);
    expect(rows.filter((row) => row.type === "del")).toEqual([]);
  });

  test("preserves malformed JSON and plain text when formatting structured changes", () => {
    const before = '["broken';
    const after = "plain text";
    expect(buildFileDiffRows(before, after, { formatJson: true })).toEqual(
      buildFileDiffRows(before, after)
    );
  });

  test("omits unchanged lines far from the edit", () => {
    const before = ["a0", "a1", "a2", "a3", "old", "b0", "b1", "b2", "b3"].join(
      "\n"
    );

    const after = ["a0", "a1", "a2", "a3", "new", "b0", "b1", "b2", "b3"].join(
      "\n"
    );

    const texts = buildFileDiffRows(before, after).map((row) => row.text);

    expect(texts).toEqual(["a1", "a2", "a3", "old", "new", "b0", "b1", "b2"]);
  });

  test("a small edit in a long file is not a full replacement", () => {
    const lines = Array.from({ length: 2000 }, (_, index) => `line ${index}`);

    const after = lines.toSpliced(1000, 1, "new a", "new b");

    expect(
      buildFileDiffRows(lines.join("\n"), after.join("\n")).filter(
        (row) => row.type !== "ctx" || row.old === 1002
      )
    ).toEqual([
      { cur: null, old: 1001, text: "line 1000", type: "del" },
      { cur: 1001, old: null, text: "new a", type: "add" },
      { cur: 1002, old: null, text: "new b", type: "add" },
      { cur: 1003, old: 1002, text: "line 1001", type: "ctx" },
    ]);
  });
});

test("parseGitDiffRows numbers the lines of each hunk and skips git's own lines", () => {
  const diff = [
    "diff --git a/query.sql b/query.sql",
    "index 1111111..2222222 100644",
    "--- a/query.sql",
    "+++ b/query.sql",
    "@@ -1,2 +1,2 @@",
    " select 1;",
    "--- old comment",
    "+++ new comment",
    "@@ -10 +10,2 @@ select",
    "-last",
    "+last",
    "+more",
    "\\ No newline at end of file",
    "",
  ].join("\n");

  expect(parseGitDiffRows(diff)).toEqual([
    {
      cur: 1,
      hunk: "@@ -1,2 +1,2 @@",
      old: 1,
      text: "select 1;",
      type: "ctx",
    },
    { cur: null, old: 2, text: "-- old comment", type: "del" },
    { cur: 2, old: null, text: "++ new comment", type: "add" },
    {
      cur: null,
      hunk: "@@ -10 +10,2 @@ select",
      old: 10,
      text: "last",
      type: "del",
    },
    { cur: 10, old: null, text: "last", type: "add" },
    { cur: 11, old: null, text: "more", type: "add" },
  ]);
});

test("parseGitDiffRows returns no rows for a binary file", () => {
  expect(
    parseGitDiffRows(
      "diff --git a/a.png b/a.png\nBinary files a/a.png and b/a.png differ\n"
    )
  ).toEqual([]);
});

test("changedSpans marks the changed part of each replaced line", () => {
  const rows = parseGitDiffRows(
    [
      "@@ -1,4 +1,5 @@",
      " async function connect(refused) {",
      "-  const version = WEB_VERSIONS[0];",
      "+  const version = nextVersion(refused);",
      "+  if (!version) throw new NoVersionError();",
      "-    if (u.statusCode === 405) retry();",
      "+    if (u.statusCode === 405) {",
      "-abc",
      "+xyz",
    ].join("\n")
  );

  expect([...changedSpans(rows)]).toEqual([
    [1, [18, 33]],
    [2, [18, 38]],
    [4, [30, 38]],
    [5, [30, 31]],
  ]);
});

test("changedSpans does not cut an emoji in half", () => {
  const change = (before: string, after: string) => {
    const rows = parseGitDiffRows(
      ["@@ -1 +1 @@", `-${before}`, `+${after}`].join("\n")
    );

    const spans = changedSpans(rows);

    return rows.map(({ text }, index) =>
      text.slice(...(spans.get(index) ?? [0, 0]))
    );
  };

  // The first pair shares its first half, the second pair its second half.
  expect(change('icon = "😀";', 'icon = "😁";')).toEqual(["😀", "😁"]);
  expect(change('icon = "\u{1F600}";', 'icon = "\u{1FA00}";')).toEqual([
    "\u{1F600}",
    "\u{1FA00}",
  ]);
});
