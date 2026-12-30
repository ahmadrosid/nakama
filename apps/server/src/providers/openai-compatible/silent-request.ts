/** The most silence allowed before the request is sent again. */
const MAX_SILENCE_MS = 45_000;

/**
 * The silence allowed before the request is sent again. At most half of the
 * first-token deadline, which ends the turn, so the retry always comes first.
 * Undefined when that deadline is off.
 */
export function silenceLimit(firstTokenTimeoutMs: number): number | undefined {
  return firstTokenTimeoutMs > 0
    ? Math.min(MAX_SILENCE_MS, firstTokenTimeoutMs / 2)
    : undefined;
}

/**
 * Sends the request again, once, when the provider sends no data at all.
 * Nothing of this reply was shown, so the second request cannot repeat
 * anything. The second one has no limit here: the deadlines of the turn end it.
 * `request` calls `onData` when the first data arrives.
 */
export async function retrySilentRequest<Result>(
  request: (
    signal: AbortSignal | undefined,
    onData: () => void
  ) => Promise<Result>,
  options: {
    limitMs: number | undefined;
    onRetry?: () => void;
    signal?: AbortSignal;
  }
): Promise<Result> {
  if (options.limitMs !== undefined) {
    // oxlint-disable-next-line bun/prefer-timeout-signal -- The first data must stop this deadline, and AbortSignal.timeout cannot be stopped.
    const silence = new AbortController();
    const deadline = setTimeout(() => silence.abort(), options.limitMs);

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

      options.onRetry?.();
    } finally {
      clearTimeout(deadline);
    }
  }

  return request(options.signal, () => undefined);
}
