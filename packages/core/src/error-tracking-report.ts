import { z } from "zod";
import { flushPendingErrorReports, reportError } from "./error-tracking";
import { installErrorTrackingSink } from "./error-tracking-sentry";

/**
 * Sends one error from the desktop app's Electron process, read as JSON from stdin.
 * Electron runs this with the bundled Bun, so the scrubber, the off switch and the
 * queue are the server's own, and it works while the server is down.
 */
const input = z
  .object({ message: z.string(), name: z.string(), stack: z.string() })
  .parse(await Bun.stdin.json());

const error = new Error(input.message);

error.name = input.name;

error.stack = input.stack;

await installErrorTrackingSink();

await reportError(error, { source: "desktop" });

// A server that crashes at startup leaves its own report here.
await flushPendingErrorReports();
