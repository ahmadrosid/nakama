/**
 * Adapted from AIcss File Diff (https://www.aicss.dev/components/file-diff).
 * Production use requires a valid AIcss license per https://www.aicss.dev/pricing
 */
import { cn } from "@nakama/ui/utils";
import styles from "./file-diff.module.css";
import type { FileDiffRow } from "./file-diff.shared";

export { buildFileDiffRows, buildPatchHunks } from "./file-diff.shared";

export function FileDiff({
  className,
  rows,
  onComment,
  newFile = rows.length > 0 && rows.every((row) => row.old == null),
  wrap = false,
}: {
  className?: string;
  newFile?: boolean;
  onComment?: (row: FileDiffRow) => void;
  rows: FileDiffRow[];
  wrap?: boolean;
}) {
  return (
    <div
      className={cn(
        styles.diff,
        wrap && styles.wrap,
        newFile && styles.newFile,
        className
      )}
    >
      {rows.length === 0 ? (
        <p className={styles.diffEmpty}>No line changes.</p>
      ) : (
        <div className={styles.diffLines}>
          {rows.map((row) => (
            <div
              className={cn(styles.diffRow, styles[row.type])}
              key={`${row.type}-${row.old ?? "x"}-${row.cur ?? "x"}`}
            >
              {newFile ? null : (
                <span className={cn(styles.ln, styles.old)}>
                  {row.old ?? ""}
                </span>
              )}
              <span className={cn(styles.ln, styles.new)}>{row.cur ?? ""}</span>
              <span className={styles.sign}>
                {row.type === "add" ? "+" : row.type === "del" ? "-" : ""}
              </span>
              <code>{row.text}</code>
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
          ))}
        </div>
      )}
    </div>
  );
}
