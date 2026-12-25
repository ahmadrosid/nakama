import { randomUUID } from "node:crypto";
import type { JsonValue, ToolContext } from "@nakama/core";
import { z } from "zod";

const desktopResponse = z.object({
  /** The simulator that a build is for. */
  device: z.string().optional(),
  error: z.string().optional(),
  id: z.string(),
  image: z.string().optional(),
  result: z.string().optional(),
  type: z.enum(["code-browser-result", "code-simulator-result"]),
});

/** Sends one command to the desktop app, and waits for its answer. */
export function askDesktop(
  kind: "browser" | "simulator",
  command: Record<
    string,
    JsonValue | Record<string, JsonValue | undefined> | undefined
  >,
  context: ToolContext,
  timeoutMs: number
): Promise<{ device?: string; image?: string; result: string }> {
  if (
    context.channel !== "code" ||
    !context.sessionId ||
    !process.send ||
    !process.connected ||
    context.signal?.aborted
  ) {
    return Promise.reject(new Error(`The Desktop ${kind} is unavailable.`));
  }

  const id = randomUUID();
  const sessionId = context.sessionId;

  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timeout);
      process.off("message", onMessage);
      process.off("disconnect", onAbort);
      context.signal?.removeEventListener("abort", onAbort);
    };

    const onAbort = () => {
      cleanup();
      reject(new Error(`The ${kind} command was cancelled.`));
    };

    const onMessage = (message: z.input<typeof desktopResponse>) => {
      const parsed = desktopResponse.safeParse(message);

      if (!parsed.success || parsed.data.id !== id) {
        return;
      }

      cleanup();
      const { device, error, image, result } = parsed.data;

      if (result === undefined) {
        reject(new Error(error ?? `The ${kind} command failed.`));
      } else {
        resolve({ device, image, result });
      }
    };

    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error(`The ${kind} did not respond in time.`));
    }, timeoutMs);

    process.on("message", onMessage);
    process.once("disconnect", onAbort);
    context.signal?.addEventListener("abort", onAbort, { once: true });

    try {
      process.send?.(
        { ...command, id, sessionId, type: `code-${kind}-command` },
        (error) => {
          if (error) {
            cleanup();
            reject(error);
          }
        }
      );
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}
