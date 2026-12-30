import type { AgentChatSession } from "@nakama/agent";
import {
  CHATGPT_SIGN_IN_EXPIRED_CODE,
  type ChatContextUsage,
  type ChatTurnUsage,
  formatServerError,
  NakamaApiError,
  ProviderStalledError,
  reportError,
  resolveChatFirstTokenTimeoutMs,
  resolveChatStreamTimeoutMs,
  type SendMessageInput,
  type StreamEvent,
  type ToolContext,
} from "@nakama/core";
import type { StoredSessionRecord } from "@nakama/db";
import { z } from "zod";
import { WRITE_PLAN_TOOL_NAME } from "../tools/plan-tool";
import { sessionKind } from "./session-runtime";
import {
  type SessionTurnRegistry,
  sessionTurnRegistry,
} from "./session-turn-registry";

/** How a turn ended. `status` is the HTTP status a JSON reply answers with. */
export type TurnEnd =
  | {
      contextUsage?: ChatContextUsage;
      kind: "done";
      reply: string;
      usage?: ChatTurnUsage;
    }
  | {
      /** The `NakamaApiError` code, so a client can offer a fix for it. */
      code?: string;
      kind: "error";
      message: string;
      /** `stalled`: the provider sent nothing before the first-token deadline. */
      reason: "cancelled" | "failed" | "stalled" | "timeout";
      status: number;
      usage?: ChatTurnUsage;
    };

/** The part of a chat a turn uses. */
export type TurnChat = Pick<
  AgentChatSession,
  "getContextUsage" | "getTurnUsage" | "sendStream"
>;

export type TurnStart =
  | { status: "busy" }
  | { status: "not_found" }
  | { done: Promise<TurnEnd>; status: "started" };

export interface TurnOptions {
  approvePlan?: { revision: number; userId: string };
  /** Every event of the turn, in order, ending with `done` or `error`. */
  onEvent?(event: StreamEvent): void;
  /** Aborting it stops the turn, as a closed tab or a stopped parent does. */
  signal?: AbortSignal;
  timeoutMs?: number;
  whatsappMessage?: ToolContext["whatsappMessage"];
}

export interface TurnRunnerDeps {
  claimApprovedBuild?(sessionId: string, promptId: string): Promise<void>;
  completePlanTurn?(record: StoredSessionRecord): Promise<void>;
  firstTokenTimeoutMs?: number;
  /** Null when the session is missing or belongs to another org. */
  loadRecord(
    sessionId: string,
    orgId: string
  ): Promise<StoredSessionRecord | null>;
  /** Runs when a turn is over: done, failed, timed out or stopped. */
  onTurnEnd?(sessionId: string): void;
  /** Runs once the turn holds the lock, before the chat is fetched. */
  prepare(record: StoredSessionRecord, orgId: string): Promise<void>;
  preparePlanTurn?(
    record: StoredSessionRecord,
    input: SendMessageInput,
    approval: TurnOptions["approvePlan"]
  ): Promise<SendMessageInput>;
  registry?: SessionTurnRegistry;
  reportError?: typeof reportError;
  scheduleSkillReview(sessionId: string): void;
  scheduleTitle(sessionId: string): void;
  sessions: {
    get(sessionId: string, orgId: string): Promise<TurnChat | null>;
  };
  timeoutMs?: number;
  /** Runs once the user's message is stored. */
  titleFirstMessage?(
    record: StoredSessionRecord,
    message: string
  ): Promise<void>;
  /**
   * Runs before the chat is sent; what it returns runs before the last event.
   * Neither may throw.
   */
  trackChanges?(record: StoredSessionRecord): Promise<() => Promise<void>>;
  /** Reports the tool call the chat waits for the user on. Returns its stop. */
  watchPermissions?(
    sessionId: string,
    watcher: (event: StreamEvent) => void
  ): () => void;
}

const agentTodoResultSchema = z.object({
  todos: z.array(
    z.object({
      content: z.string(),
      id: z.string(),
      status: z.enum(["pending", "in_progress", "completed", "cancelled"]),
    })
  ),
});

const planResultSchema = z.object({ plan: z.string() });

const questionnaireResultSchema = z.object({
  questionnaire: z.object({
    id: z.string(),
    questions: z.array(
      z.object({
        allowCustomAnswer: z.boolean(),
        blocking: z.boolean().optional(),
        choices: z.array(
          z.object({
            id: z.string(),
            label: z.string(),
            recommended: z.boolean().optional(),
          })
        ),
        id: z.string(),
        placeholder: z.string().optional(),
        prompt: z.string(),
      })
    ),
    title: z.string(),
  }),
});

/** Maps chat callbacks to stream events. */
function agentHandlers(
  send: (event: StreamEvent) => void
): Parameters<TurnChat["sendStream"]>[1] {
  return {
    onChunk: (delta) => send({ delta, type: "chunk" }),
    onSubAgentActivity: (event) =>
      send({
        label: event.label,
        parentToolCallId: event.parentToolCallId,
        sessionId: event.sessionId,
        type: "sub_agent_activity",
      }),
    onProviderRetry: () => send({ type: "provider_retry" }),
    onThinking: (delta) => send({ delta, type: "thinking" }),
    onToolEnd: (event) => {
      send({
        images: event.images,
        result: event.result,
        tool: event.tool,
        toolCallId: event.toolCallId,
        toolGroupId: event.toolGroupId,
        type: "tool_end",
      });

      if (event.tool === "todo_write") {
        const parsed = agentTodoResultSchema.safeParse(event.result);

        if (parsed.success) {
          send({ todos: parsed.data.todos, type: "todos_updated" });
        }
      }

      if (event.tool === WRITE_PLAN_TOOL_NAME) {
        const parsed = planResultSchema.safeParse(event.result);

        if (parsed.success) {
          send({ plan: parsed.data.plan, type: "plan_updated" });
        }
      }

      if (event.tool === "ask_user_question") {
        const parsed = questionnaireResultSchema.safeParse(event.result);

        if (parsed.success) {
          send({
            questionnaire: parsed.data.questionnaire,
            type: "questionnaire_updated",
          });
        }
      }
    },
    onToolInputDelta: (event) =>
      send({
        accumulatedArguments: event.accumulatedArguments,
        delta: event.delta,
        tool: event.tool,
        toolCallId: event.toolCallId,
        toolGroupId: event.toolGroupId,
        type: "tool_input_delta",
      }),
    onToolStart: (event) =>
      send({
        input: event.input,
        tool: event.tool,
        toolCallId: event.toolCallId,
        toolGroupId: event.toolGroupId,
        type: "tool_start",
      }),
    onUsage: (usage) => send({ type: "usage", usage }),
  };
}

/** What a turn ends with when it was stopped rather than failed. */
export const TURN_CANCELLED_ERROR = "Turn cancelled.";

/** The `done` or `error` event a turn end is shown as. */
export function terminalEvent(end: TurnEnd): StreamEvent {
  if (end.kind === "done") {
    const event: Extract<StreamEvent, { type: "done" }> = {
      reply: end.reply,
      type: "done",
    };

    if (end.contextUsage) {
      event.contextUsage = end.contextUsage;
    }

    if (end.usage) {
      event.usage = end.usage;
    }

    return event;
  }

  const event: Extract<StreamEvent, { type: "error" }> = {
    error: end.message,
    type: "error",
  };

  if (end.code) {
    event.code = end.code;
    event.status = end.status;
  }

  if (end.usage) {
    event.usage = end.usage;
  }

  return event;
}

function cancelledEnd(usage?: ChatTurnUsage): TurnEnd {
  return {
    kind: "error",
    message: TURN_CANCELLED_ERROR,
    reason: "cancelled",
    status: 499,
    usage,
  };
}

/**
 * Runs one turn of a session from lock to post-turn work. Callers only choose
 * how to show it: an SSE stream, a JSON reply, or a sub-agent result.
 */
export class TurnRunner {
  private readonly firstTokenTimeoutMs: number;
  private readonly registry: SessionTurnRegistry;
  private readonly report: typeof reportError;
  private readonly timeoutMs: number;

  constructor(private readonly deps: TurnRunnerDeps) {
    this.firstTokenTimeoutMs =
      deps.firstTokenTimeoutMs ?? resolveChatFirstTokenTimeoutMs();
    this.registry = deps.registry ?? sessionTurnRegistry;
    this.report = deps.reportError ?? reportError;
    this.timeoutMs = deps.timeoutMs ?? resolveChatStreamTimeoutMs();
  }

  /**
   * Takes the session's turn and starts it. The record is checked before the
   * lock, so a busy session in another org still answers not_found.
   */
  async start(
    sessionId: string,
    orgId: string,
    input: SendMessageInput,
    options: TurnOptions = {}
  ): Promise<TurnStart> {
    const record = await this.deps.loadRecord(sessionId, orgId);

    if (!record) {
      return { status: "not_found" };
    }

    if (!this.registry.beginTurn(sessionId).started) {
      return { status: "busy" };
    }

    // Attached before prepare, so a stop or close_session sent while the chat
    // is prepared still reaches the turn.
    const abort = new AbortController();
    this.registry.attachAbort(sessionId, abort);

    const sentMessage = input.message;
    let chat: TurnChat | null;

    try {
      await this.deps.prepare(record, orgId);
      chat = await this.deps.sessions.get(sessionId, orgId);

      if (chat && this.deps.preparePlanTurn) {
        abort.signal.throwIfAborted();
        input = await this.deps.preparePlanTurn(
          record,
          input,
          options.approvePlan
        );
      }
    } catch (error) {
      this.registry.cancelTurn(sessionId);
      throw error;
    }

    if (!chat) {
      this.registry.cancelTurn(sessionId);

      return { status: "not_found" };
    }

    // Last, so nothing can fail between it and `run`, which ends it.
    const endChanges = await this.deps.trackChanges?.(record);

    return {
      done: this.run(
        record,
        chat,
        input,
        sentMessage,
        options,
        abort,
        endChanges
      ),
      status: "started",
    };
  }

  private async run(
    record: StoredSessionRecord,
    chat: TurnChat,
    input: SendMessageInput,
    sentMessage: string,
    options: TurnOptions,
    abort: AbortController,
    endChanges?: () => Promise<void>
  ): Promise<TurnEnd> {
    const sessionId = record.id;

    const signal = options.signal
      ? AbortSignal.any([abort.signal, options.signal])
      : abort.signal;

    let planWritten = false;

    const send = (event: StreamEvent) => {
      if (event.type === "plan_updated") {
        planWritten = true;
      }

      this.registry.publish(sessionId, event);

      try {
        options.onEvent?.(event);
      } catch {
        // A caller that cannot show an event must not end the turn.
      }
    };

    // The caller left while the chat was being prepared. Sending now would
    // still write the message into history, so the turn ends untouched.
    if (signal.aborted) {
      const cancelled = cancelledEnd();

      await endChanges?.();
      this.finish(sessionId, cancelled, send);

      return cancelled;
    }

    // Anything the provider produces clears the first-token deadline.
    let sawOutput = false;
    // A deadline aborts the turn too, so the signal alone cannot tell a
    // cancel from a timeout.
    let timedOut: "stalled" | "timeout" | null = null;
    let turnTimer: ReturnType<typeof setTimeout> | undefined;

    const failTurn = (
      reject: (error: NakamaApiError) => void,
      error: NakamaApiError,
      reason: "stalled" | "timeout"
    ) => {
      timedOut = reason;
      reject(error);
      // After rejecting, so the race reports the timeout and not the
      // abort. Nothing else stops the open provider request.
      abort.abort();
    };

    const firstToken = Promise.withResolvers<never>();
    let firstTokenTimer: ReturnType<typeof setTimeout> | undefined;

    const startFirstTokenDeadline = () => {
      clearTimeout(firstTokenTimer);

      if (this.firstTokenTimeoutMs <= 0 || sawOutput) {
        return;
      }

      firstTokenTimer = setTimeout(() => {
        if (!sawOutput) {
          failTurn(
            firstToken.reject,
            new ProviderStalledError(
              `The provider sent nothing for ${Math.round(this.firstTokenTimeoutMs / 1000)}s. Try another model or check provider settings.`
            ),
            "stalled"
          );
        }
      }, this.firstTokenTimeoutMs);
    };

    let end: TurnEnd;

    const stopWatching = this.deps.watchPermissions?.(sessionId, send);

    try {
      if (options.approvePlan && input.promptId) {
        signal.throwIfAborted();
        await this.deps.claimApprovedBuild?.(sessionId, input.promptId);
      }

      const timeoutMs = options.timeoutMs ?? this.timeoutMs;

      const raced: Promise<string>[] = [
        chat.sendStream(
          input,
          agentHandlers((event) => {
            if (event.type === "provider_retry") {
              // A new request, so it gets the whole first-token deadline.
              startFirstTokenDeadline();
            } else {
              sawOutput = true;
            }

            send(event);
          }),
          {
            onUserMessage: async () => {
              try {
                await this.deps.titleFirstMessage?.(record, sentMessage);
              } catch (error) {
                void this.report(error, { kind: "turn", source: "server" });
              }
            },
            signal,
            whatsappMessage: options.whatsappMessage,
          }
        ),
        new Promise<never>((_, reject) => {
          turnTimer = setTimeout(
            () =>
              failTurn(
                reject,
                new NakamaApiError(
                  `Chat timed out after ${Math.round(timeoutMs / 1000)}s waiting for the provider. Try another model or check provider settings.`,
                  504
                ),
                "timeout"
              ),
            timeoutMs
          );
        }),
        firstToken.promise,
      ];

      startFirstTokenDeadline();

      const reply = await Promise.race(raced);

      end = {
        contextUsage: chat.getContextUsage() ?? undefined,
        kind: "done",
        reply,
        usage: chat.getTurnUsage() ?? undefined,
      };
    } catch (error) {
      const cancelled = signal.aborted && timedOut === null;

      // A 504 timeout is exactly what an operator needs, so only a 4xx
      // refusal and a cancel go unreported. A dead provider sign-in is a 4xx
      // the member cannot fix, so it is reported too.
      if (
        !(
          cancelled ||
          (error instanceof NakamaApiError &&
            error.status < 500 &&
            error.code !== CHATGPT_SIGN_IN_EXPIRED_CODE)
        )
      ) {
        void this.report(error, { kind: "turn", source: "server" });
      }

      // The provider charged for the calls that landed. Guarded because a
      // throw here would replace the real failure with a blank one.
      let usage: ChatTurnUsage | undefined;

      try {
        usage = chat.getTurnUsage() ?? undefined;
      } catch {
        usage = undefined;
      }

      end = cancelled
        ? cancelledEnd(usage)
        : {
            code: error instanceof NakamaApiError ? error.code : undefined,
            kind: "error",
            message: formatServerError(error),
            reason: timedOut ?? "failed",
            status: error instanceof NakamaApiError ? error.status : 500,
            usage,
          };
    } finally {
      clearTimeout(turnTimer);
      clearTimeout(firstTokenTimer);

      stopWatching?.();

      // Before the lock is free, so it cannot end what the next turn starts.
      this.deps.onTurnEnd?.(sessionId);
    }

    if (input.planMode && planWritten && end.kind === "done") {
      try {
        await this.deps.completePlanTurn?.(record);
      } catch (error) {
        void this.report(error, { kind: "turn", source: "server" });
        end = {
          kind: "error",
          message: formatServerError(error),
          reason: "failed",
          status: 500,
        };
      }
    }

    // Clients read the changes when they get the last event.
    await endChanges?.();
    this.finish(sessionId, end, send);

    // The turn is over and its lock is free; a failing hook must not turn a
    // finished reply into an error or an unhandled rejection.
    try {
      this.deps.scheduleTitle(sessionId);

      if (
        !input.planMode &&
        end.kind === "done" &&
        sessionKind(record) !== "child"
      ) {
        this.deps.scheduleSkillReview(sessionId);
      }
    } catch (error) {
      void this.report(error, { kind: "turn", source: "server" });
    }

    return end;
  }

  /** Sends the last event and frees the lock, even when sending fails. */
  private finish(
    sessionId: string,
    end: TurnEnd,
    send: (event: StreamEvent) => void
  ): void {
    const terminal = terminalEvent(end);

    try {
      send(terminal);
    } catch (error) {
      void this.report(error, { kind: "turn", source: "server" });
    } finally {
      this.registry.endTurn(
        sessionId,
        terminal,
        end.kind === "error" && end.reason !== "cancelled"
          ? { code: end.code, error: end.message, status: end.status }
          : undefined
      );
    }
  }
}
