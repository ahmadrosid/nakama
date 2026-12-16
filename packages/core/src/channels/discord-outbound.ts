import { z } from "zod";
import {
  DISCORD_API_BASE_URL,
  DISCORD_USER_AGENT,
  loadDiscordConfigFile,
} from "../discord-config";
import { splitMessageChunks } from "./message-format";
import type { ChannelSendResult, DiscordOutboundAdapter } from "./types";

const DISCORD_MESSAGE_MAX_LENGTH = 2000;

interface DiscordAllowedMentions {
  parse: string[];
}

const DISCORD_ALLOWED_MENTIONS: DiscordAllowedMentions = { parse: [] };

const DiscordDmChannelResponseSchema = z.object({ id: z.string().min(1) });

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

        if (channelId) {
          return sendChunksToChannel(fetchImpl, token, channelId, chunks);
        }

        const userIds = config?.pairedUserIds ?? [];

        if (userIds.length === 0) {
          return { error: "No Discord user is paired.", ok: false };
        }

        // A user who does not accept DMs must not stop the other users.
        let firstError: string | null = null;

        for (const userId of userIds) {
          const dm = await openDmChannel(fetchImpl, token, userId);

          if (!dm.ok) {
            firstError ??= dm.error;
            continue;
          }

          const sent = await sendChunksToChannel(
            fetchImpl,
            token,
            dm.channelId,
            chunks
          );

          if (!sent.ok) {
            firstError ??= sent.error ?? "Discord DM failed.";
          }
        }

        return firstError === null
          ? { ok: true }
          : { error: firstError, ok: false };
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
): Promise<{ ok: true; channelId: string } | { error: string; ok: false }> {
  const response = await fetchImpl(
    `${DISCORD_API_BASE_URL}/users/@me/channels`,
    {
      body: JSON.stringify({ recipient_id: recipientId }),
      headers: discordHeaders(token),
      method: "POST",
    }
  );

  if (!response.ok) {
    const body = await response.text();

    return {
      error: `Discord API error (${response.status}): ${body.slice(0, 200)}`,
      ok: false,
    };
  }

  const payload = DiscordDmChannelResponseSchema.safeParse(
    await response.json()
  );

  if (!payload.success) {
    return {
      error: "Discord DM channel response was missing an id.",
      ok: false,
    };
  }

  return { channelId: payload.data.id, ok: true };
}

async function sendChunksToChannel(
  fetchImpl: typeof fetch,
  token: string,
  channelId: string,
  chunks: string[]
): Promise<ChannelSendResult> {
  for (const chunk of chunks) {
    const response = await fetchImpl(
      `${DISCORD_API_BASE_URL}/channels/${channelId}/messages`,
      {
        body: JSON.stringify({
          allowed_mentions: DISCORD_ALLOWED_MENTIONS,
          content: chunk,
        }),
        headers: discordHeaders(token),
        method: "POST",
      }
    );

    if (!response.ok) {
      const body = await response.text();

      return {
        error: `Discord API error (${response.status}): ${body.slice(0, 200)}`,
        ok: false,
      };
    }
  }

  return { ok: true };
}
