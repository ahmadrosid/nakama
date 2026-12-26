import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { ErrorReport } from "./error-tracking";
import { getErrorTrackingConfigDir } from "./error-tracking-config";
import { PRIVATE_DIR_MODE, PRIVATE_FILE_MODE } from "./fs";

/**
 * An uncaught exception kills the process before any async send can finish, so the
 * report is written here synchronously and delivered by whichever process starts next.
 * Measured, not assumed: with uncaughtExceptionMonitor even the "exit" handler does not
 * run, while a writeFileSync inside the monitor completes.
 *
 * A send that fails for any other reason leaves its entry behind too, so the queue
 * doubles as the retry.
 *
 * The server and every channel worker share this queue. Each report is its own file, so
 * a read-then-write in one process can never drop a report that another process wrote.
 */
export const MAX_PENDING_ERROR_REPORTS = 5;

const ErrorReportSchema = z.object({
  at: z.string(),
  cause: z.string().optional(),
  fingerprint: z.string(),
  id: z.string(),
  kind: z.enum(["crash", "http", "test", "tool", "turn"]),
  message: z.string(),
  name: z.string(),
  release: z.string().optional(),
  runtime: z.object({
    apiVersion: z.number(),
    arch: z.string(),
    bun: z.string(),
    platform: z.string(),
  }),
  source: z.string(),
  stack: z.string().optional(),
});

const ErrorReportsSchema = z.array(ErrorReportSchema);

/** One file per report, so no process ever rewrites a report another process wrote. */
export function getPendingErrorReportsDir(): string {
  return join(getErrorTrackingConfigDir(), "pending");
}

/** The single-file queue of earlier versions, moved into the directory on read. */
export function getLegacyPendingErrorReportsPath(): string {
  return join(getErrorTrackingConfigDir(), "pending.json");
}

const SAFE_ID = /^[A-Za-z0-9-]{1,64}$/;

let sequence = 0;

/** Sorts by time first; the sequence keeps reports of the same millisecond in order. */
function fileName(report: ErrorReport): string {
  const at = Date.parse(report.at);
  const time = String(Number.isFinite(at) ? at : 0).padStart(15, "0");
  sequence = (sequence + 1) % 1_000_000;

  return `${time}-${String(sequence).padStart(6, "0")}-${report.id}.json`;
}

/** The report id is what follows the `<time>-<sequence>-` prefix. */
function reportIdOf(name: string): string {
  return name.split("-").slice(2).join("-").slice(0, -".json".length);
}

function listReportFiles(): string[] {
  try {
    return readdirSync(getPendingErrorReportsDir())
      .filter((name) => name.endsWith(".json"))
      .sort();
  } catch {
    return [];
  }
}

function writeReport(report: ErrorReport): void {
  if (!SAFE_ID.test(report.id)) {
    throw new Error("Error report id is not safe for a file name.");
  }

  const dir = getPendingErrorReportsDir();
  mkdirSync(dir, { mode: PRIVATE_DIR_MODE, recursive: true });
  const path = join(dir, fileName(report));
  const temporaryPath = `${path}.${process.pid}.tmp`;
  writeFileSync(temporaryPath, JSON.stringify(report), {
    mode: PRIVATE_FILE_MODE,
  });
  // A rename is atomic, so a reader in another process never sees half a report.
  renameSync(temporaryPath, path);
}

function unlinkQuietly(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // Already gone: another process removed or trimmed it first.
  }
}

function migrateLegacyQueue(): void {
  const legacyPath = getLegacyPendingErrorReportsPath();

  if (!existsSync(legacyPath)) {
    return;
  }

  let reports: ErrorReport[] = [];

  try {
    const raw = readFileSync(legacyPath, "utf8");

    try {
      const parsed = ErrorReportsSchema.safeParse(JSON.parse(raw));
      reports = parsed.success ? parsed.data : [];
    } catch {
      // Corrupt: nothing to move, so the file can go.
    }

    const known = new Set(listReportFiles().map(reportIdOf));

    for (const report of reports) {
      if (SAFE_ID.test(report.id) && !known.has(report.id)) {
        writeReport(report);
      }
    }
  } catch (error) {
    // Kept for the next read: reports already moved are skipped by id then.
    console.error("[nakama:error-tracking] cannot move queued reports", error);

    return;
  }

  unlinkQuietly(legacyPath);
}

export function readPendingErrorReports(): ErrorReport[] {
  migrateLegacyQueue();

  const reports: ErrorReport[] = [];

  for (const name of listReportFiles()) {
    try {
      const parsed = ErrorReportSchema.safeParse(
        JSON.parse(
          readFileSync(join(getPendingErrorReportsDir(), name), "utf8")
        )
      );

      if (parsed.success) {
        reports.push(parsed.data);
      }
    } catch {
      // Missing, unreadable or corrupt all mean the same thing: nothing to deliver.
    }
  }

  return reports;
}

/** Synchronous on purpose. See the note above. */
export function appendPendingErrorReport(report: ErrorReport): void {
  try {
    writeReport(report);

    const files = listReportFiles();

    for (const name of files.slice(0, -MAX_PENDING_ERROR_REPORTS)) {
      unlinkQuietly(join(getPendingErrorReportsDir(), name));
    }
  } catch (error) {
    // A full or read-only config dir must not turn one crash into two, but swallowing it
    // outright leaves an operator with tracking on and no reports and no reason why.
    console.error("[nakama:error-tracking] cannot queue report", error);
  }
}

export function removePendingErrorReport(id: string): void {
  // Worst case the report is delivered twice, and the event id collapses it at the
  // ingest. That is strictly better than failing here.
  for (const name of listReportFiles()) {
    if (reportIdOf(name) === id) {
      unlinkQuietly(join(getPendingErrorReportsDir(), name));
    }
  }
}
