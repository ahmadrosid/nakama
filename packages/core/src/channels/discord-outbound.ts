import { z } from "zod";
import {
  DISCORD_API_BASE_URL,
  DISCORD_USER_AGENT,
  loadDiscordConfigFile,
} from "../discord-config";
import { splitMessageChunks } from "./message-format";
import type {
  ChannelSendFailure,
  ChannelSendResult,
  DiscordOutboundAdapter,
} from "./types";

const DISCORD_MESSAGE_MAX_LENGTH = 2000;

interface DiscordAllowedMentions {
  parse: string[];
}

const DISCORD_ALLOWED_MENTIONS: DiscordAllowedMentions = { parse: [] };

const DiscordDmChannelResponseSchema = z.object({ id: z.string().min(1) });

const DiscordRetryAfterBodySchema = z.object({
  retry_after: z.number().nonnegative(),
});

type DiscordFailure = Omit<ChannelSendFailure, "target">;

/** Discord sends the wait in the `Retry-After` header and the body, in seconds. */
function readDiscordRetryAfterMs(
  response: Response,
  body: string
): number | undefined {
  const header = Number(response.headers.get("retry-after") ?? Number.NaN);

  if (Number.isFinite(header) && header >= 0) {
    return header * 1000;
  }

  try {
    const parsed = DiscordRetryAfterBodySchema.safeParse(JSON.parse(body));

    return parsed.success ? parsed.data.retry_after * 1000 : undefined;
  } catch {
    // A body that is not JSON carries no wait.
    return undefined;
  }
}

async function toDiscordFailure(
  response: Response,
  fromChunk: number
): Promise<DiscordFailure> {
  const body = await response.text();

  const failure: DiscordFailure = {
    error: `Discord API error (${response.status}): ${body.slice(0, 200)}`,
    fromChunk,
    transient: response.status === 429 || response.status >= 500,
  };

  const retryAfterMs = readDiscordRetryAfterMs(response, body);

  if (retryAfterMs !== undefined) {
    failure.retryAfterMs = retryAfterMs;
  }

  return failure;
}

/** A thrown fetch is a network error: the chunk may not have arrived. */
function toNetworkFailure<ErrorValue>(
  error: ErrorValue,
  fromChunk: number
): DiscordFailure {
  return {
    error: error instanceof Error ? error.message : String(error),
    fromChunk,
    transient: true,
  };
}

export interface DiscordOutboundOptions {
  fetchImpl?: typeof fetch;
}

function discordHeaders(token: string) {
  return {
    Authorization: `Bot ${token}`,
    "Content-Type": "application/json",
    "User-Agent": DISCORD_USER_AGENT,
  };
}

export function createDiscordOutboundAdapter(
  options: DiscordOutboundOptions = {}
): DiscordOutboundAdapter {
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
        const config = await loadDiscordConfigFile(owner);
        const token = config?.botToken.trim();

        if (!token) {
          return { error: "Discord bot token is not configured.", ok: false };
        }

        const chunks = splitMessageChunks(
          input.text,
          DISCORD_MESSAGE_MAX_LENGTH
        );

        if (chunks.length === 0) {
          return { error: "Message text is empty.", ok: false };
        }

        const channelId = input.channelId?.trim();
        const failures: ChannelSendFailure[] = [];

        if (channelId) {
          const fromChunk = input.resume?.[0]?.fromChunk ?? 0;

          const failure = await sendChunksToChannel(
            fetchImpl,
            token,
            channelId,
            chunks,
            fromChunk
          );

          if (failure) {
            failures.push({ ...failure, target: channelId });
          }
        } else {
          const targets =
            input.resume ??
            (config?.pairedUserIds ?? []).map((userId) => ({
              fromChunk: 0,
              target: userId,
            }));

          if (targets.length === 0) {
            return { error: "No Discord user is paired.", ok: false };
          }

          // A user who does not accept DMs must not stop the other users.
          for (const { fromChunk, target } of targets) {
            const dm = await openDmChannel(fetchImpl, token, target);

            const failure =
              "channelId" in dm
                ? await sendChunksToChannel(
                    fetchImpl,
                    token,
                    dm.channelId,
                    chunks,
                    fromChunk
                  )
                : { ...dm, fromChunk };

            if (failure) {
              failures.push({ ...failure, target });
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

async function openDmChannel(
  fetchImpl: typeof fetch,
  token: string,
  recipientId: string
): Promise<{ channelId: string } | DiscordFailure> {
  let response: Response;

  try {
    response = await fetchImpl(`${DISCORD_API_BASE_URL}/users/@me/channels`, {
      body: JSON.stringify({ recipient_id: recipientId }),
      headers: discordHeaders(token),
      method: "POST",
    });
  } catch (error) {
    return toNetworkFailure(error, 0);
  }

  if (!response.ok) {
    return toDiscordFailure(response, 0);
  }

  const payload = DiscordDmChannelResponseSchema.safeParse(
    await response.json()
  );

  if (!payload.success) {
    return {
      error: "Discord DM channel response was missing an id.",
      fromChunk: 0,
      transient: false,
    };
  }

  return { channelId: payload.data.id };
}

/** Sends `chunks` from `fromChunk` on; returns the first failure, or null. */
async function sendChunksToChannel(
  fetchImpl: typeof fetch,
  token: string,
  channelId: string,
  chunks: string[],
  fromChunk: number
): Promise<DiscordFailure | null> {
  for (let index = fromChunk; index < chunks.length; index++) {
    let response: Response;

    try {
      response = await fetchImpl(
        `${DISCORD_API_BASE_URL}/channels/${channelId}/messages`,
        {
          body: JSON.stringify({
            allowed_mentions: DISCORD_ALLOWED_MENTIONS,
            content: chunks[index],
          }),
          headers: discordHeaders(token),
          method: "POST",
        }
      );
    } catch (error) {
      return toNetworkFailure(error, index);
    }

    if (!response.ok) {
      return toDiscordFailure(response, index);
    }
  }

  return null;
}
