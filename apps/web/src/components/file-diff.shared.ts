export type FileDiffRow = {
  cur: number | null;
  /** The `@@` line of the hunk this row starts. */
  hunk?: string;
  old: number | null;
  text: string;
  type: "ctx" | "add" | "del";
};

type DiffOp =
  | { cur: number; old: number; text: string; type: "ctx" }
  | { old: number; text: string; type: "del" }
  | { cur: number; text: string; type: "add" };

const CONTEXT_LINES = 3;

const LCS_CELL_CAP = 250_000;

function splitLines(value: string | null): string[] {
  if (value == null || value === "") {
    return [];
  }

  return value.split(/\r?\n/);
}

function replaceAll(oldLines: string[], newLines: string[]): DiffOp[] {
  const ops: DiffOp[] = [];

  for (const [index, text] of oldLines.entries()) {
    ops.push({ old: index + 1, text, type: "del" });
  }

  for (const [index, text] of newLines.entries()) {
    ops.push({ cur: index + 1, text, type: "add" });
  }

  return ops;
}

/** Lines both sides start and end with stay out of the costly part. */
function diffLines(oldLines: string[], newLines: string[]): DiffOp[] {
  const shared = Math.min(oldLines.length, newLines.length);
  let start = 0;

  while (start < shared && oldLines[start] === newLines[start]) {
    start += 1;
  }

  let end = 0;

  while (
    end < shared - start &&
    oldLines.at(-1 - end) === newLines.at(-1 - end)
  ) {
    end += 1;
  }

  const context = (from: number, to: number, shift: number): DiffOp[] =>
    oldLines.slice(from, to).map((text, index) => ({
      cur: from + shift + index + 1,
      old: from + index + 1,
      text,
      type: "ctx",
    }));

  const changed = diffChangedLines(
    oldLines.slice(start, oldLines.length - end),
    newLines.slice(start, newLines.length - end)
  ).map((op): DiffOp => {
    if (op.type === "add") {
      return { ...op, cur: op.cur + start };
    }

    return op.type === "del"
      ? { ...op, old: op.old + start }
      : { ...op, cur: op.cur + start, old: op.old + start };
  });

  return [
    ...context(0, start, 0),
    ...changed,
    ...context(
      oldLines.length - end,
      oldLines.length,
      newLines.length - oldLines.length
    ),
  ];
}

function diffChangedLines(oldLines: string[], newLines: string[]): DiffOp[] {
  const oldCount = oldLines.length;
  const newCount = newLines.length;

  if (oldCount * newCount > LCS_CELL_CAP) {
    return replaceAll(oldLines, newLines);
  }

  const lcs: number[][] = Array.from({ length: oldCount + 1 }, () =>
    Array.from({ length: newCount + 1 }, () => 0)
  );

  for (let oldIndex = oldCount - 1; oldIndex >= 0; oldIndex--) {
    for (let newIndex = newCount - 1; newIndex >= 0; newIndex--) {
      lcs[oldIndex][newIndex] =
        oldLines[oldIndex] === newLines[newIndex]
          ? lcs[oldIndex + 1][newIndex + 1] + 1
          : Math.max(lcs[oldIndex + 1][newIndex], lcs[oldIndex][newIndex + 1]);
    }
  }

  const ops: DiffOp[] = [];
  let oldIndex = 0;
  let newIndex = 0;

  while (oldIndex < oldCount && newIndex < newCount) {
    if (oldLines[oldIndex] === newLines[newIndex]) {
      ops.push({
        cur: newIndex + 1,
        old: oldIndex + 1,
        text: oldLines[oldIndex],
        type: "ctx",
      });
      oldIndex += 1;
      newIndex += 1;
      continue;
    }

    if (lcs[oldIndex + 1][newIndex] >= lcs[oldIndex][newIndex + 1]) {
      ops.push({
        old: oldIndex + 1,
        text: oldLines[oldIndex],
        type: "del",
      });
      oldIndex += 1;
      continue;
    }

    ops.push({
      cur: newIndex + 1,
      text: newLines[newIndex],
      type: "add",
    });
    newIndex += 1;
  }

  while (oldIndex < oldCount) {
    ops.push({
      old: oldIndex + 1,
      text: oldLines[oldIndex],
      type: "del",
    });
    oldIndex += 1;
  }

  while (newIndex < newCount) {
    ops.push({
      cur: newIndex + 1,
      text: newLines[newIndex],
      type: "add",
    });
    newIndex += 1;
  }

  return ops;
}

function withContext(ops: DiffOp[], context: number): FileDiffRow[] {
  if (ops.length === 0) {
    return [];
  }

  const keep = new Set<number>();

  for (const [index, op] of ops.entries()) {
    if (op.type === "ctx") {
      continue;
    }

    const from = Math.max(0, index - context);
    const to = Math.min(ops.length - 1, index + context);

    for (let nearby = from; nearby <= to; nearby++) {
      keep.add(nearby);
    }
  }

  if (keep.size === 0) {
    return [];
  }

  return ops.flatMap((op, index) => {
    if (!keep.has(index)) {
      return [];
    }

    return [
      {
        cur: op.type === "del" ? null : op.cur,
        old: op.type === "add" ? null : op.old,
        text: op.text,
        type: op.type,
      },
    ];
  });
}

export function buildFileDiffRows(
  before: string | null,
  after: string | null,
  { formatJson = false }: { formatJson?: boolean } = {}
): FileDiffRow[] {
  if (formatJson) {
    before = formatJsonValue(before);
    after = formatJsonValue(after);
  }

  return withContext(
    diffLines(splitLines(before), splitLines(after)),
    CONTEXT_LINES
  );
}

export function buildPatchHunks(patch: string) {
  const hunks: { header: string; rows: FileDiffRow[] }[] = [];
  let old = 0;
  let cur = 0;

  for (const line of patch.split("\n")) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);

    if (header) {
      old = Number(header[1]);
      cur = Number(header[2]);
      hunks.push({ header: line, rows: [] });
      continue;
    }

    const rows = hunks.at(-1)?.rows;
    const text = line.slice(1);

    if (line.startsWith("+")) {
      rows?.push({ cur, old: null, text, type: "add" });
      cur += 1;
    } else if (line.startsWith("-")) {
      rows?.push({ cur: null, old, text, type: "del" });
      old += 1;
    } else if (line.startsWith(" ")) {
      rows?.push({ cur, old, text, type: "ctx" });
      cur += 1;
      old += 1;
    }
  }

  return hunks;
}

function formatJsonValue(value: string | null): string | null {
  if (!value) {
    return value;
  }

  try {
    const parsed: unknown = JSON.parse(value);

    return isObject(parsed) ? JSON.stringify(parsed, null, 2) : value;
  } catch {
    return value;
  }
}

function isObject(value: unknown): value is object {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- JSON.parse returns an unknown value here.
  return value !== null && typeof value === "object";
}

const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** Rows of one file's `git diff` text. Empty for a binary file. */
export function parseGitDiffRows(diff: string): FileDiffRow[] {
  const rows: FileDiffRow[] = [];
  let old = 0;
  let cur = 0;
  let inHunk = false;
  let header: string | undefined;

  const push = (row: FileDiffRow) => {
    rows.push(header === undefined ? row : { ...row, hunk: header });
    header = undefined;
  };

  for (const line of diff.split(/\r?\n/)) {
    const hunk = HUNK_HEADER.exec(line);

    if (hunk) {
      old = Number(hunk[1]);
      cur = Number(hunk[2]);
      inHunk = true;
      header = line;
    } else if (line.startsWith("diff --git ")) {
      // A file that became a symlink has two sections.
      inHunk = false;
    } else if (inHunk) {
      const text = line.slice(1);

      if (line.startsWith("+")) {
        push({ cur: cur++, old: null, text, type: "add" });
      } else if (line.startsWith("-")) {
        push({ cur: null, old: old++, text, type: "del" });
      } else if (line.startsWith(" ")) {
        push({ cur: cur++, old: old++, text, type: "ctx" });
      }
    }
  }

  return rows;
}

/** The first and second half of a character that takes two code units. */
const HIGH_SURROGATE = /^[\uD800-\uDBFF]/;

const LOW_SURROGATE = /^[\uDC00-\uDFFF]/;

/**
 * The changed part of each line that replaces another, by row index.
 * A run of removed lines pairs, in order, with the added lines right after it.
 */
export function changedSpans(rows: FileDiffRow[]) {
  const spans = new Map<number, [start: number, end: number]>();
  let index = 0;

  while (index < rows.length) {
    let dels = 0;

    while (rows[index + dels]?.type === "del") {
      dels += 1;
    }

    let adds = 0;

    while (dels > 0 && rows[index + dels + adds]?.type === "add") {
      adds += 1;
    }

    for (let pair = 0; pair < Math.min(dels, adds); pair++) {
      const before = rows[index + pair].text;
      const after = rows[index + dels + pair].text;
      const shorter = Math.min(before.length, after.length);
      let start = 0;

      while (start < shorter && before[start] === after[start]) {
        start += 1;
      }

      // Two emoji can share a half; do not cut them there.
      if (start > 0 && HIGH_SURROGATE.test(before[start - 1])) {
        start -= 1;
      }

      let end = 0;

      while (
        end < shorter - start &&
        before.at(-1 - end) === after.at(-1 - end)
      ) {
        end += 1;
      }

      if (end > 0 && LOW_SURROGATE.test(before[before.length - end])) {
        end -= 1;
      }

      // A line with nothing in common is all changed, so no part stands out.
      if (start + end > 0) {
        spans.set(index + pair, [start, before.length - end]);
        spans.set(index + dels + pair, [start, after.length - end]);
      }
    }

    index += Math.max(1, dels + adds);
  }

  return spans;
}
