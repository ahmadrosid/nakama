/** Where a later try picks up: a chat, user or channel id, and the first chunk it did not get. */
export interface ChannelResumePoint {
  fromChunk: number;
  target: string;
}

export interface ChannelSendFailure extends ChannelResumePoint {
  error: string;
  retryAfterMs?: number;
  transient: boolean;
}

export interface ChannelSendResult {
  error?: string;
  /** Multi-target channels: one entry per target that did not get the whole message. */
  failures?: ChannelSendFailure[];
  ok: boolean;
  /** The wait the server asked for before the next try. */
  retryAfterMs?: number;
  /** A 429, a 5xx or a network error: a later try can succeed. */
  transient?: boolean;
}

export interface EmailOutboundAdapter {
  send(input: {
    to: string;
    subject: string;
    text: string;
    profileId?: string;
    orgId?: string | null;
  }): Promise<ChannelSendResult>;
}

export interface TelegramOutboundAdapter {
  send(input: {
    text: string;
    orgId?: string | null;
    profileId?: string;
    chatIds?: number[];
    topicId?: number;
    parseMode?: "HTML";
    /** Send only to these chats, each from its first unsent chunk. */
    resume?: ChannelResumePoint[];
  }): Promise<ChannelSendResult>;
}

export interface WhatsAppOutboundAdapter {
  send(input: {
    profileId?: string;
    text: string;
    orgId?: string | null;
  }): Promise<ChannelSendResult>;
}

export interface DiscordOutboundAdapter {
  send(input: {
    orgId?: string | null;
    profileId?: string;
    text: string;
    channelId?: string;
    /** Send only to these users or this channel, each from its first unsent chunk. */
    resume?: ChannelResumePoint[];
  }): Promise<ChannelSendResult>;
}
