import {
  fallbackSessionTitleFromMessages,
  generateSessionTitleFromMessages,
} from "@nakama/agent";
import type { ChatMessage, UserConfig } from "@nakama/core";
import type { DatabaseAdapter } from "@nakama/db";
import { createProviderForProfile } from "./provider-instance-helpers";

const SESSION_TITLE_FALLBACK = "Untitled";

const MAX_FIRST_TITLES = 500;

export class SessionTitleService {
  private readonly firstTitles = new Map<string, string>();
  private readonly inFlight = new Set<string>();

  constructor(
    private readonly db: DatabaseAdapter,
    private readonly getUserConfig: () => UserConfig | null
  ) {}

  async saveFirstTitle(sessionId: string, message: string): Promise<void> {
    const stored = await this.db.listMessagesForSession(sessionId);

    const title = fallbackSessionTitleFromMessages([
      // SAFETY: The message store only contains ChatMessage payloads.
      ...stored.map((record) => record.payload as ChatMessage),
      { content: message, role: "user" },
    ]);

    if (!(title && (await this.db.updateSessionTitle(sessionId, title)))) {
      return;
    }

    for (const oldest of this.firstTitles.keys()) {
      if (this.firstTitles.size < MAX_FIRST_TITLES) {
        break;
      }

      this.firstTitles.delete(oldest);
    }

    this.firstTitles.set(sessionId, title);
  }

  keepTitle(sessionId: string): void {
    this.firstTitles.delete(sessionId);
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

  private async generateSessionTitle(sessionId: string): Promise<void> {
    if (this.inFlight.has(sessionId)) {
      return;
    }

    this.inFlight.add(sessionId);

    try {
      const session = await this.db.getSession(sessionId);
      const firstTitle = this.firstTitles.get(sessionId) ?? null;

      if (!session || session.title !== firstTitle) {
        return;
      }

      const storedMessages = await this.db.listMessagesForSession(sessionId);

      const messages = storedMessages.map(
        // SAFETY: The message store only contains ChatMessage payloads.
        (record) => record.payload as ChatMessage
      );

      if (!hasCompletedFirstTurn(messages)) {
        return;
      }

      try {
        const provider = await createProviderForProfile(
          this.db,
          session.profileId,
          this.getUserConfig(),
          { sessionId }
        );

        const title = await generateSessionTitleFromMessages(messages, {
          provider: provider ?? undefined,
        });

        if (firstTitle === null) {
          await this.db.updateSessionTitle(
            sessionId,
            title ?? SESSION_TITLE_FALLBACK
          );
        } else if (
          title &&
          title !== fallbackSessionTitleFromMessages(messages) &&
          this.firstTitles.get(sessionId) === firstTitle
        ) {
          await this.db.updateSessionTitle(sessionId, title, firstTitle);
        }
      } finally {
        this.firstTitles.delete(sessionId);
      }
    } finally {
      this.inFlight.delete(sessionId);
    }
  }
}

function hasCompletedFirstTurn(messages: readonly ChatMessage[]): boolean {
  const hasUser = messages.some((message) => message.role === "user");

  const hasAssistant = messages.some(
    (message) =>
      message.role === "assistant" && message.content.trim().length > 0
  );

  return hasUser && hasAssistant;
}
