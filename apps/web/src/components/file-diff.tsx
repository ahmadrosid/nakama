/**
 * Adapted from AIcss File Diff (https://www.aicss.dev/components/file-diff).
 * Production use requires a valid AIcss license per https://www.aicss.dev/pricing
 */
import { cn } from "@nakama/ui/utils";
import { Fragment, useMemo } from "react";
import styles from "./file-diff.module.css";
import { changedSpans, type FileDiffRow } from "./file-diff.shared";

export { buildFileDiffRows, buildPatchHunks } from "./file-diff.shared";

export function FileDiff({
  className,
  rows,
  onComment,
  newFile = rows.length > 0 && rows.every((row) => row.old == null),
  variant = "stripe",
  wrap = false,
}: {
  className?: string;
  newFile?: boolean;
  onComment?: (row: FileDiffRow) => void;
  rows: FileDiffRow[];
  /** `tinted` shows hunk headers, tinted line numbers and the changed words. */
  variant?: "stripe" | "tinted";
  wrap?: boolean;
}) {
  const tinted = variant === "tinted";

  const spans = useMemo(
    () => (tinted ? changedSpans(rows) : undefined),
    [rows, tinted]
  );

  return (
    <div
      className={cn(
        styles.diff,
        wrap && styles.wrap,
        newFile && styles.newFile,
        tinted && styles.tinted,
        className
      )}
    >
      {rows.length === 0 ? (
        <p className={styles.diffEmpty}>No line changes.</p>
      ) : (
        <div className={styles.diffLines}>
          {rows.map((row, index) => (
            <Fragment key={`${row.type}-${row.old ?? "x"}-${row.cur ?? "x"}`}>
              {tinted && row.hunk ? (
                <div className={cn(styles.diffRow, styles.hunk)}>
                  <span aria-hidden className={styles.hunkGap}>
                    …
                  </span>
                  <code>{row.hunk}</code>
                </div>
              ) : null}
              <div className={cn(styles.diffRow, styles[row.type])}>
                {newFile ? null : (
                  <span className={cn(styles.ln, styles.old)}>
                    {row.old ?? ""}
                  </span>
                )}
                <span className={cn(styles.ln, styles.new)}>
                  {row.cur ?? ""}
                </span>
                <span className={styles.sign}>
                  {row.type === "add"
                    ? "+"
                    : row.type === "del"
                      ? tinted
                        ? "−"
                        : "-"
                      : ""}
                </span>
                <LineText span={spans?.get(index)} text={row.text} />
                {onComment ? (
                  <button
                    aria-label={`Comment on line ${row.cur ?? row.old}`}
                    className={styles.comment}
                    onClick={() => onComment(row)}
                    type="button"
                  >
                    <span aria-hidden>+</span>
                  </button>
                ) : null}
              </div>
            </Fragment>
          ))}
        </div>
      )}
    </div>
  );
}

function LineText({
  span,
  text,
}: {
  span?: [start: number, end: number];
  text: string;
}) {
  if (!span) {
    return <code>{text}</code>;
  }

  const [start, end] = span;

  return (
    <code>
      {text.slice(0, start)}
      <mark className={styles.word}>{text.slice(start, end)}</mark>
      {text.slice(end)}
    </code>
  );
}
