import type { UpdateDiscordSettingsRequest } from "@nakama/core/contract";
import { formatError } from "@/lib/client";

/** Keeps known details of users who stay on the allow list. */
export function hydrateAllowedUsers(
  current: { id: string; username?: string }[],
  allowedUserIds: Array<string | number>
): { id: string; username?: string }[] {
  const existing = new Map(current.map((user) => [user.id, user]));

  return allowedUserIds.map((id) => {
    const stringId = String(id);

    return existing.get(stringId) ?? { id: stringId };
  });
}

export function settingsStatusLine(
  hint: string | null,
  formError: string | null,
  loadError: Error | null
): string | null {
  if (hint) {
    return hint;
  }

  if (formError) {
    return formError;
  }

  if (loadError) {
    return formatError(loadError);
  }

  return null;
}

export function channelSaveHint(saved: {
  allowedUserIds: unknown[];
  handshakeCode?: string | null;
  pairedUserIds: unknown[];
}): string {
  const savedHasLinkedUsers =
    saved.pairedUserIds.length > 0 || saved.allowedUserIds.length > 0;

  if (saved.handshakeCode && !savedHasLinkedUsers) {
    return "Saved. Send the pairing code to your bot.";
  }

  if (savedHasLinkedUsers) {
    return "Saved.";
  }

  return "Saved. Get a pairing code if you still need to link.";
}

export function buildChannelSaveRequest(
  allowedUsers: { id: string }[],
  profileId: string,
  botToken: string
): UpdateDiscordSettingsRequest {
  const request: UpdateDiscordSettingsRequest = {
    allowedUserIds: allowedUsers.map((user) => user.id).join(","),
    profileId: profileId.trim() || "default",
  };

  if (botToken.trim()) {
    request.botToken = botToken.trim();
  }

  return request;
}

/** Typing a token clears the notes; pasting one saves it. */
export function botTokenInputHandlers(card: {
  formError: string | null;
  handleSave: (token?: string) => Promise<void>;
  setBotToken: (value: string) => void;
  setFormError: (value: string | null) => void;
  setHint: (value: string | null) => void;
}) {
  return {
    onBotTokenChange: (value: string) => {
      card.setBotToken(value);
      card.setHint(null);

      if (card.formError) {
        card.setFormError(null);
      }
    },
    onBotTokenPaste: (value: string) => {
      card.setBotToken(value);
      void card.handleSave(value);
    },
  };
}
