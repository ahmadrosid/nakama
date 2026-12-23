import {
  fallbackSessionTitleFromMessages,
  generateSessionTitleFromMessages,
} from "@nakama/agent";
import {
  type ChatMessage,
  getUserMessageText,
  type UserConfig,
} from "@nakama/core";
import type { DatabaseAdapter } from "@nakama/db";
import { createProviderForProfile } from "./provider-instance-helpers";

const SESSION_TITLE_FALLBACK = "Untitled";

const MAX_SETTLED_TITLES = 500;

export class SessionTitleService {
  private readonly inFlight = new Set<string>();
  /** Chats whose title is final, also when it reads like the first message. */
  private readonly settled = new Set<string>();

  constructor(
    private readonly db: DatabaseAdapter,
    private readonly getUserConfig: () => UserConfig | null
  ) {}

  /** Call it after the message is stored, so a refused one gives no title. */
  async saveFirstTitle(sessionId: string, message: string): Promise<void> {
    // A title on its way for an earlier turn expects the row to be untitled.
    if (!message.trim() || this.inFlight.has(sessionId)) {
      return;
    }

    const title = firstMessageTitle(await this.storedMessages(sessionId));

    if (title) {
      await this.db.updateSessionTitle(sessionId, title);
    }
  }

  keepTitle(sessionId: string): void {
    for (const oldest of this.settled) {
      if (this.settled.size < MAX_SETTLED_TITLES) {
        break;
      }

      this.settled.delete(oldest);
    }

    this.settled.add(sessionId);
  }

  scheduleSessionTitleGeneration(sessionId: string): void {
    void this.generateSessionTitle(sessionId).catch((error) => {
      console.error(
        `Failed to generate session title for ${sessionId}:`,
        error
      );
    });
  }

  /** A title for messages kept outside the session store, such as a group chat. */
  async titleFor(
    profileId: string,
    messages: readonly ChatMessage[]
  ): Promise<string | null> {
    const provider = await createProviderForProfile(
      this.db,
      profileId,
      this.getUserConfig()
    );

    return provider
      ? generateSessionTitleFromMessages(messages, { provider })
      : null;
  }

  private async storedMessages(sessionId: string): Promise<ChatMessage[]> {
    const stored = await this.db.listMessagesForSession(sessionId);

    // SAFETY: The message store only contains ChatMessage payloads.
    return stored.map((record) => record.payload as ChatMessage);
  }

  private async generateSessionTitle(sessionId: string): Promise<void> {
    if (this.inFlight.has(sessionId)) {
      return;
    }

    this.inFlight.add(sessionId);

    try {
      const session = await this.db.getSession(sessionId);

      if (
        !session ||
        (session.title !== null &&
          (session.channel !== "code" || this.settled.has(sessionId)))
      ) {
        return;
      }

      const messages = await this.storedMessages(sessionId);

      if (!hasCompletedFirstTurn(messages)) {
        return;
      }

      if (
        session.title !== null &&
        session.title !== firstMessageTitle(messages)
      ) {
        this.keepTitle(sessionId);

        return;
      }

      const provider = await createProviderForProfile(
        this.db,
        session.profileId,
        this.getUserConfig(),
        { sessionId }
      );

      const title = await generateSessionTitleFromMessages(messages, {
        provider: provider ?? undefined,
      });

      // A rename to the same text while the title was generated still counts.
      if (session.title === null || !this.settled.has(sessionId)) {
        await this.db.updateSessionTitle(
          sessionId,
          title ?? SESSION_TITLE_FALLBACK,
          session.title
        );
      }

      this.keepTitle(sessionId);
    } finally {
      this.inFlight.delete(sessionId);
    }
  }
}

/** Text only: "Image" would stop matching once a later message has text. */
function firstMessageTitle(messages: readonly ChatMessage[]): string | null {
  return fallbackSessionTitleFromMessages(
    messages.flatMap((message) =>
      message.role === "user"
        ? [{ content: getUserMessageText(message.content), role: "user" }]
        : []
    )
  );
}

function hasCompletedFirstTurn(messages: readonly ChatMessage[]): boolean {
  const hasUser = messages.some((message) => message.role === "user");

  const hasAssistant = messages.some(
    (message) =>
      message.role === "assistant" && message.content.trim().length > 0
  );

  return hasUser && hasAssistant;
}
