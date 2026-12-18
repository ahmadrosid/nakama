/**
 * Bun fetch `idleTimeout` is in seconds (max 255). Long LLM completions and
 * automation HTTP waits can sit quiet longer than the default (10s), which
 * surfaces as "The socket connection was closed unexpectedly".
 */
export const BUN_FETCH_DISABLE_IDLE_TIMEOUT_S = 0;

/** Hard cap for one outbound LLM HTTP call after idle timeout is disabled. */
export const LLM_FETCH_TIMEOUT_MS = 600_000;

export type BunFetchInit = RequestInit & { idleTimeout?: number };

export function withDisabledFetchIdle(init?: RequestInit): BunFetchInit {
  return { ...init, idleTimeout: BUN_FETCH_DISABLE_IDLE_TIMEOUT_S };
}

export function withLlmFetchDeadline(init?: RequestInit): BunFetchInit {
  const deadline = AbortSignal.timeout(LLM_FETCH_TIMEOUT_MS);

  const signal = init?.signal
    ? AbortSignal.any([init.signal, deadline])
    : deadline;

  return withDisabledFetchIdle({ ...init, signal });
}

export function fetchWithoutIdleTimeout(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  return fetch(input, withLlmFetchDeadline(init));
}

/**
 * Reads a response stream into one buffer. Past `maxBytes` it cancels the
 * stream and throws `tooLarge()`.
 */
export async function readStreamCapped(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  maxBytes: number,
  tooLarge: () => Error
): Promise<Uint8Array<ArrayBuffer>> {
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();

    if (done) {
      break;
    }

    if (!value || value.byteLength === 0) {
      continue;
    }

    total += value.byteLength;

    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge();
    }

    chunks.push(value);
  }

  const merged = new Uint8Array(total);
  let offset = 0;

  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return merged;
}
