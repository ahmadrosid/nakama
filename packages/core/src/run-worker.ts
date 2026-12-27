import { installErrorHandlers, reportError } from "./error-tracking";
import { installErrorTrackingSink } from "./error-tracking-sentry";

/**
 * Turns error reports on before the worker's own modules load. Imports run before the
 * first line of the file that has them, so a worker that installs its handlers itself
 * crashes with no report when one of its dependencies fails to load.
 */
export async function runWorker(
  source: string,
  load: () => Promise<object>
): Promise<void> {
  installErrorHandlers(source);
  await installErrorTrackingSink();

  try {
    await load();
  } catch (error) {
    await reportError(error, { source });
    process.exit(1);
  }
}
