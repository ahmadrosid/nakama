import { z } from "zod";
import { loadTelegramConfigFile } from "../telegram-config";
import { splitMessageChunks } from "./message-format";
import {
  renderTelegramPlainText,
  renderTelegramRichText,
  splitTelegramRichChunks,
} from "./telegram-rich-text";
import type {
  ChannelSendFailure,
  ChannelSendResult,
  TelegramOutboundAdapter,
} from "./types";

const TelegramRetryAfterSchema = z.object({
  parameters: z.object({ retry_after: z.number().nonnegative() }),
});

/** Telegram puts the wait in the body: `parameters.retry_after`, in seconds. */
function readTelegramRetryAfterMs(body: string): number | undefined {
  try {
    const parsed = TelegramRetryAfterSchema.safeParse(JSON.parse(body));

    return parsed.success
      ? parsed.data.parameters.retry_after * 1000
      : undefined;
  } catch {
    // A body that is not JSON carries no wait.
    return undefined;
  }
}

interface TelegramMessagePayload {
  chat_id: number | string;
  message_thread_id?: number;
  parse_mode?: "HTML";
  text: string;
}

export interface TelegramOutboundOptions {
  fetchImpl?: typeof fetch;
}

export function createTelegramOutboundAdapter(
  options: TelegramOutboundOptions = {}
): TelegramOutboundAdapter {
  const fetchImpl = options.fetchImpl ?? fetch;

  return {
    async send(input): Promise<ChannelSendResult> {
      try {
        if (!(input.orgId && input.profileId)) {
          return {
            error: "Choose an agent connection before sending.",
            ok: false,
          };
        }

        const owner = { orgId: input.orgId, profileId: input.profileId };
        const config = await loadTelegramConfigFile(owner);
        const token = config?.botToken.trim();

        if (!token) {
          return { error: "Telegram bot token is not configured.", ok: false };
        }

        const targets =
          input.resume ??
          (input.chatIds && input.chatIds.length > 0
            ? input.chatIds
            : (config?.pairedUserIds ?? [])
          ).map((chatId) => ({ fromChunk: 0, target: String(chatId) }));

        if (targets.length === 0) {
          return { error: "No Telegram chat is paired.", ok: false };
        }

        const chunks =
          input.parseMode === "HTML"
            ? splitTelegramRichChunks(input.text)
            : splitMessageChunks(input.text);

        if (chunks.length === 0) {
          return { error: "Message text is empty.", ok: false };
        }

        const url = `https://api.telegram.org/bot${token}/sendMessage`;

        const post = (payload: TelegramMessagePayload) =>
          fetchImpl(url, {
            body: JSON.stringify(payload),
            headers: { "Content-Type": "application/json" },
            method: "POST",
          });

        // A chat that blocked the bot must not stop the other chats.
        const failures: ChannelSendFailure[] = [];

        for (const { fromChunk, target } of targets) {
          const chatId = Number(target);

          for (let index = fromChunk; index < chunks.length; index++) {
            const chunk = chunks[index] ?? "";
            const html = input.parseMode === "HTML";

            const payload: TelegramMessagePayload = {
              chat_id: chatId,
              text: html ? renderTelegramRichText(chunk) : chunk,
            };

            if (input.parseMode) {
              payload.parse_mode = input.parseMode;
            }

            if (input.topicId) {
              payload.message_thread_id = input.topicId;
            }

            let response: Response;

            try {
              response = await post(payload);

              // Telegram rejects unsupported HTML with 400: resend this chunk
              // as plain text so the delivery still reaches the chat.
              if (html && response.status === 400) {
                const plainPayload: TelegramMessagePayload = {
                  chat_id: chatId,
                  text: renderTelegramPlainText(chunk),
                };

                if (input.topicId) {
                  plainPayload.message_thread_id = input.topicId;
                }

                response = await post(plainPayload);
              }
            } catch (error) {
              // A network error: this chunk may not have reached the chat.
              failures.push({
                error: error instanceof Error ? error.message : String(error),
                fromChunk: index,
                target,
                transient: true,
              });
              break;
            }

            if (!response.ok) {
              const body = await response.text();

              const failure: ChannelSendFailure = {
                error: `Telegram API error (${response.status}): ${body.slice(0, 200)}`,
                fromChunk: index,
                target,
                transient: response.status === 429 || response.status >= 500,
              };

              const retryAfterMs = readTelegramRetryAfterMs(body);

              if (retryAfterMs !== undefined) {
                failure.retryAfterMs = retryAfterMs;
              }

              failures.push(failure);
              break;
            }
          }
        }

        return failures.length === 0
          ? { ok: true }
          : {
              error: failures[0]?.error,
              failures,
              ok: false,
              transient: failures.some((failure) => failure.transient),
            };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);

        return { error: message, ok: false };
      }
    },
  };
}
