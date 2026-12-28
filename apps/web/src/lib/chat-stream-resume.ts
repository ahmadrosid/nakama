import type { StreamHandlers } from "@nakama/client";
import type { ChatListItem } from "@/lib/chat-history";
import { client } from "@/lib/client";
import { createClientId } from "@/lib/client-id";

export function materializedToolCallIds(messages: ChatListItem[]): Set<string> {
  const ids = new Set<string>();

  for (const message of messages) {
    if (message.role === "tool" && message.toolCallId) {
      ids.add(message.toolCallId);
    }
  }

  return ids;
}

export function seedStreamingStateForActiveTurn(
  messages: ChatListItem[]
): ChatListItem[] {
  const last = messages[messages.length - 1];

  if (!last) {
    return messages;
  }

  const needsAssistantShell = last.role === "user" || last.role === "tool";

  if (!needsAssistantShell) {
    return messages;
  }

  if (
    messages.some(
      (message) => message.role === "assistant" && message.streaming
    )
  ) {
    return messages;
  }

  return [
    ...messages,
    {
      content: "",
      id: createClientId(),
      role: "assistant",
      streaming: true,
    },
  ];
}

export function createReplayAwareHandlers(
  handlers: StreamHandlers,
  materializedTools: Set<string>
): StreamHandlers {
  return {
    ...handlers,
    onToolEnd: (event) => {
      if (materializedTools.has(event.toolCallId)) {
        return;
      }

      handlers.onToolEnd?.(event);
    },
    onToolInputDelta: (event) => {
      if (materializedTools.has(event.toolCallId)) {
        return;
      }

      handlers.onToolInputDelta?.(event);
    },
    onToolStart: (event) => {
      if (materializedTools.has(event.toolCallId)) {
        return;
      }

      handlers.onToolStart?.(event);
    },
  };
}

/**
 * Streams of chats the page left, oldest first. A browser opens at most six
 * HTTP/1.1 connections to a host, and each stream holds one: without a limit
 * they use all six, and the next chat waits forever for its messages.
 */
const backgroundStreams = new Map<string, AbortController>();

const MAX_BACKGROUND_STREAMS = 3;

/** Keep the stream of a chat the page leaves, so its reply can be announced. */
export function keepBackgroundStream(
  sessionId: string,
  stream: AbortController
): void {
  closeBackgroundStream(sessionId);
  backgroundStreams.set(sessionId, stream);

  const [oldest] = backgroundStreams;

  if (!oldest || backgroundStreams.size <= MAX_BACKGROUND_STREAMS) {
    return;
  }

  const [oldestId, oldestStream] = oldest;
  backgroundStreams.delete(oldestId);

  // The server runs the turn on without its stream, but only once it has the
  // message. Until then the stream is the message, so it stays open.
  void client
    .getSessionStatus(oldestId)
    .then(({ active }) => {
      if (active) {
        oldestStream.abort();
      }
    })
    .catch((err) => {
      console.error("Could not close a background chat stream", err);
    });
}

/** Close a chat's background stream, as the page opens a new one for it. */
export function closeBackgroundStream(sessionId: string): void {
  backgroundStreams.get(sessionId)?.abort();
  backgroundStreams.delete(sessionId);
}

/** Forget a stream that ended by itself. */
export function forgetBackgroundStream(
  sessionId: string,
  stream: AbortController
): void {
  if (backgroundStreams.get(sessionId) === stream) {
    backgroundStreams.delete(sessionId);
  }
}

export async function reconnectActiveSessionStream(input: {
  sessionId: string;
  messages: ChatListItem[];
  handlers: StreamHandlers;
  signal?: AbortSignal;
}): Promise<{ reconnected: boolean }> {
  const status = await client.getSessionStatus(input.sessionId);

  if (!status.active) {
    return { reconnected: false };
  }

  const replayHandlers = createReplayAwareHandlers(
    input.handlers,
    materializedToolCallIds(input.messages)
  );

  const result = await client.subscribeSessionStream(
    input.sessionId,
    replayHandlers,
    {
      signal: input.signal,
    }
  );

  return { reconnected: result.reconnected };
}

export function isActiveTurnConflictError(message: string): boolean {
  return message.includes("already in progress");
}
