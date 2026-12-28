import type { StreamHandlers } from "@nakama/client";
import { NakamaApiError } from "@nakama/core/api-error";
import type { SessionStatusResponse } from "@nakama/core/contract";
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

/** One reply stream of the page, and who follows its turn once it closes. */
export interface ReplyStream {
  abort: AbortController;
  /** Call it when the server has the message: the turn runs on by itself. */
  accept: () => void;
  accepted: Promise<void>;
  /**
   * Set when the page closed the stream before its turn ended. "reconnect":
   * a new stream follows the turn. "watch": `watchTurn` has to.
   */
  followedBy: "reconnect" | "watch" | null;
}

export function createReplyStream(): ReplyStream {
  const accepted = Promise.withResolvers<void>();

  return {
    abort: new AbortController(),
    accept: accepted.resolve,
    accepted: accepted.promise,
    followedBy: null,
  };
}

/**
 * Until the server has the message, the stream is the message (it can still
 * wait behind a running turn), so it closes only after that.
 */
function closeStream(
  stream: ReplyStream,
  followedBy: "reconnect" | "watch"
): void {
  void stream.accepted.then(() => {
    stream.followedBy = followedBy;
    stream.abort.abort();
  });
}

/**
 * Streams of chats the page left, oldest first. A browser opens at most six
 * HTTP/1.1 connections to a host, and each stream holds one: without a limit
 * they use all six, and the next chat waits forever for its messages.
 */
const backgroundStreams = new Map<string, ReplyStream>();

const MAX_BACKGROUND_STREAMS = 3;

/** Keep the stream of a chat the page leaves, so its reply can be announced. */
export function keepBackgroundStream(
  sessionId: string,
  stream: ReplyStream
): void {
  closeBackgroundStream(sessionId);
  backgroundStreams.set(sessionId, stream);

  const [oldest] = backgroundStreams;

  if (oldest && backgroundStreams.size > MAX_BACKGROUND_STREAMS) {
    backgroundStreams.delete(oldest[0]);
    closeStream(oldest[1], "watch");
  }
}

/** Close a chat's background stream, as the page opens a new one for it. */
export function closeBackgroundStream(sessionId: string): void {
  const stream = backgroundStreams.get(sessionId);

  if (stream) {
    backgroundStreams.delete(sessionId);
    closeStream(stream, "reconnect");
  }
}

/** Forget a stream that ended. */
export function forgetBackgroundStream(
  sessionId: string,
  stream: ReplyStream
): void {
  if (backgroundStreams.get(sessionId) === stream) {
    backgroundStreams.delete(sessionId);
  }
}

type TurnEndHandler = (status: SessionStatusResponse) => void;

/** Turns that run on with no stream open. */
const watchedTurns = new Map<string, TurnEndHandler>();

const TURN_CHECK_MS = 10_000;

const MAX_FAILED_CHECKS = 30;

/** Look at a turn that has no stream until it ends, with short requests. */
export async function watchTurn(
  sessionId: string,
  onEnd: TurnEndHandler,
  checkMs = TURN_CHECK_MS
): Promise<void> {
  watchedTurns.set(sessionId, onEnd);

  // After this the turn still settles when its chat is opened.
  for (let failedChecks = 0; failedChecks < MAX_FAILED_CHECKS;) {
    await new Promise((resolve) => setTimeout(resolve, checkMs));

    if (watchedTurns.get(sessionId) !== onEnd) {
      return;
    }

    try {
      const status = await client.getSessionStatus(sessionId);
      failedChecks = 0;

      if (!status.active && watchedTurns.get(sessionId) === onEnd) {
        settleWatchedTurn(sessionId, status);
      }
    } catch (err) {
      failedChecks += 1;
      console.error("Could not check a background chat", err);
    }
  }
}

/** Stop watching a turn. True when it had ended, and its end was handled. */
export function settleWatchedTurn(
  sessionId: string,
  status: SessionStatusResponse
): boolean {
  const onEnd = watchedTurns.get(sessionId);
  watchedTurns.delete(sessionId);

  if (!onEnd || status.active) {
    return false;
  }

  onEnd(status);

  return true;
}

export async function reconnectActiveSessionStream(input: {
  sessionId: string;
  messages: ChatListItem[];
  handlers: StreamHandlers;
  signal?: AbortSignal;
}): Promise<{ reconnected: boolean }> {
  const status = await client.getSessionStatus(input.sessionId);

  if (!status.active) {
    // It failed between the page's own check and this one.
    if (status.failure) {
      const { code, error, status: httpStatus = 400 } = status.failure;
      input.handlers.onError?.(error);

      throw code
        ? new NakamaApiError(error, httpStatus, undefined, undefined, { code })
        : new Error(error);
    }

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
