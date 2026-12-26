import { NakamaApiError } from "@nakama/core/api-error";
import type { ReportClientErrorRequest } from "@nakama/core/contract";
import { client } from "@/lib/client";

const MAX_REPORTS_PER_PAGE = 5;

/** The network, a cancelled request, or a stale chunk: not a bug in the page. */
const EXPECTED_ERROR =
  /failed to fetch|load failed|networkerror|loading chunk|dynamically imported module/i;

/** Reports a web UI crash through the local server. Only the desktop app does this. */
export function createClientErrorReporter(
  send: (report: ReportClientErrorRequest) => Promise<void>
) {
  const seen = new Set<string>();

  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- A rejection can hold any value; only an Error is reported.
  return (error: unknown) => {
    if (
      !(window.nakamaDesktop && error instanceof Error) ||
      error instanceof NakamaApiError ||
      error.name === "AbortError" ||
      EXPECTED_ERROR.test(error.message) ||
      seen.has(error.message) ||
      seen.size >= MAX_REPORTS_PER_PAGE
    ) {
      return;
    }

    seen.add(error.message);
    void deliver(send, error);
  };
}

async function deliver(
  send: (report: ReportClientErrorRequest) => Promise<void>,
  error: Error
) {
  try {
    await send({
      message: error.message.slice(0, 4000),
      name: error.name.slice(0, 200),
      stack: error.stack?.slice(0, 16_000),
    });
  } catch (failure) {
    console.warn("Could not send the crash report:", failure);
  }
}

export const reportClientError = createClientErrorReporter((report) =>
  client.reportClientError(report)
);

export function installClientErrorHandlers() {
  window.addEventListener("error", (event) => reportClientError(event.error));
  window.addEventListener("unhandledrejection", (event) =>
    reportClientError(event.reason)
  );
}
