import { ProviderStalledError } from "@nakama/core";

/** How long the first try may stay silent. The retry gets the full deadline. */
const FIRST_TRY_SILENCE_MS = 45_000;

/** The silence allowed on each try. Empty when the first-token deadline is off. */
export function silenceLimits(firstTokenTimeoutMs: number): number[] {
  return firstTokenTimeoutMs > 0
    ? [Math.min(FIRST_TRY_SILENCE_MS, firstTokenTimeoutMs), firstTokenTimeoutMs]
    : [];
}

/**
 * Sends the request again when the provider sends no data at all. Nothing was
 * shown and no tool ran yet, so the second request cannot repeat anything.
 * `request` calls `onData` when the first data arrives.
 */
export async function retrySilentRequest<Result>(
  request: (
    signal: AbortSignal | undefined,
    onData: () => void
  ) => Promise<Result>,
  options: {
    label: string;
    limitsMs: number[];
    onRetry?: () => void;
    signal?: AbortSignal;
  }
): Promise<Result> {
  for (const [attempt, limitMs] of options.limitsMs.entries()) {
    // oxlint-disable-next-line bun/prefer-timeout-signal -- The first data must stop this deadline, and AbortSignal.timeout cannot be stopped.
    const silence = new AbortController();
    const deadline = setTimeout(() => silence.abort(), limitMs);

    try {
      return await request(
        options.signal
          ? AbortSignal.any([options.signal, silence.signal])
          : silence.signal,
        () => clearTimeout(deadline)
      );
    } catch (error) {
      if (!silence.signal.aborted || options.signal?.aborted) {
        throw error;
      }

      if (attempt === options.limitsMs.length - 1) {
        throw new ProviderStalledError(
          `${options.label} sent nothing for ${Math.round(limitMs / 1000)}s.`
        );
      }

      options.onRetry?.();
    } finally {
      clearTimeout(deadline);
    }
  }

  return request(options.signal, () => undefined);
}
