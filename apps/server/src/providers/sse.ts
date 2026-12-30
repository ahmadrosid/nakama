import {
  MODEL_CONNECTION_CLOSED_MESSAGE,
  ProviderStreamInterruptedError,
} from "@nakama/core";

interface SseEvent {
  data: string;
  event: string;
}

export async function readSseEvents(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: SseEvent) => void | Promise<void>
): Promise<boolean> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let sawDone = false;

  while (true) {
    const { done, value } = await readStreamChunk(reader);

    if (value) {
      buffer += decoder.decode(value, { stream: true });
    }

    if (done) {
      buffer += decoder.decode();
    }

    while (true) {
      const boundary = findSseBoundary(buffer);

      if (!boundary) {
        break;
      }

      const eventBlock = buffer.slice(0, boundary.index);
      buffer = buffer.slice(boundary.index + boundary.length);
      sawDone = (await emitSseEvent(eventBlock, onEvent)) || sawDone;
    }

    if (done) {
      break;
    }
  }

  if (buffer.trim()) {
    sawDone = (await emitSseEvent(buffer, onEvent)) || sawDone;
  }

  return sawDone;
}

// A socket that drops mid-stream (ECONNRESET) becomes an interruption, so the
// chat loop retries once. Cancels and deadlines keep their own errors.
async function readStreamChunk(
  reader: ReadableStreamDefaultReader<Uint8Array>
): ReturnType<ReadableStreamDefaultReader<Uint8Array>["read"]> {
  try {
    return await reader.read();
  } catch (error) {
    if (
      error instanceof Error &&
      (error.name === "AbortError" || error.name === "TimeoutError")
    ) {
      throw error;
    }

    throw Object.assign(
      new ProviderStreamInterruptedError(MODEL_CONNECTION_CLOSED_MESSAGE),
      { cause: error }
    );
  }
}

async function emitSseEvent(
  eventBlock: string,
  onEvent: (event: SseEvent) => void | Promise<void>
): Promise<boolean> {
  let event = "message";
  const dataLines: string[] = [];

  for (const line of eventBlock.split(/\r?\n/)) {
    const eventValue = readSseField(line, "event:");

    if (eventValue !== null) {
      event = eventValue.trim() || "message";
      continue;
    }

    const dataValue = readSseField(line, "data:");

    if (dataValue !== null) {
      dataLines.push(dataValue);
    }
  }

  const data = dataLines.join("\n");
  const normalized = data.trim();

  if (normalized === "[DONE]") {
    return true;
  }

  if (!normalized) {
    return false;
  }

  await onEvent({ data, event });

  return false;
}

function findSseBoundary(
  buffer: string
): { index: number; length: number } | null {
  const match = /\r?\n\r?\n/.exec(buffer);

  if (!match || match.index === undefined) {
    return null;
  }

  return {
    index: match.index,
    length: match[0].length,
  };
}

function readSseField(line: string, prefix: string): string | null {
  if (!line.startsWith(prefix)) {
    return null;
  }

  let value = line.slice(prefix.length);

  if (value.startsWith(" ")) {
    value = value.slice(1);
  }

  return value;
}
