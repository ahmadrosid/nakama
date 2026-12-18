import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@nakama/ui/select";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  botTokenInputHandlers,
  buildChannelSaveRequest,
  channelSaveHint,
  hydrateAllowedUsers,
  settingsStatusLine,
} from "@/components/channel-settings.shared";
import { ChannelSettingsLoading } from "@/components/integration-settings.shared";
import { TelegramAllowedUsers } from "@/components/TelegramAllowedUsers";
import { TelegramSettingsCardContent } from "@/components/telegram-settings-card-content";
import { useAuth } from "@/context/use-auth";
import { useAgentGroupsQuery } from "@/hooks/use-agent-groups";
import {
  useChannelProfileId,
  useRegenerateTelegramHandshake,
  useSaveTelegramSettings,
  useTelegramSettings,
} from "@/hooks/use-app-queries";
import { useSystemStatusQuery } from "@/hooks/use-system-status";
import { useStartWorker } from "@/hooks/use-worker-actions";
import { client, formatError } from "@/lib/client";
import type { AllowedTelegramUser } from "@/lib/parse-allowed-telegram-users";
import { queryKeys } from "@/lib/query-keys";

interface TelegramSettingsCardProps {
  embedded?: boolean;
  onSaveSuccess?: () => void;
  submitLabel?: string;
}

const ANSWER_AS_AGENT = "agent";

/** Who the bot answers as: its own agent, or one of the caller's Agent Groups. */
function TelegramAgentGroupSelect({ profileId }: { profileId: string }) {
  const queryClient = useQueryClient();
  const { activeOrg } = useAuth();
  const api = client.forOrg(activeOrg?.id ?? null);

  // Under the Telegram settings key, like the card's other queries.
  const queryKey = [
    ...queryKeys.telegram.settings,
    "agent-group",
    activeOrg?.id,
    profileId,
  ];

  const groups = useAgentGroupsQuery();

  const target = useQuery({
    queryFn: () => api.getTelegramAgentGroup(profileId),
    queryKey,
  });

  const save = useMutation({
    mutationFn: (groupId: string | null) =>
      api.setTelegramAgentGroup(profileId, groupId),
    onSuccess: (data) => queryClient.setQueryData(queryKey, data),
  });

  // Unknown until the target loads: the select then shows no choice.
  const value = target.data ? (target.data.groupId ?? ANSWER_AS_AGENT) : "";
  const selected = groups.data?.find((group) => group.id === value);
  const error = target.error ?? save.error;

  return (
    <div className="space-y-1.5 py-3">
      <p className="font-medium text-sm">Answer as</p>
      <Select
        disabled={!target.data || save.isPending}
        onValueChange={(next) =>
          save.mutate(next === ANSWER_AS_AGENT ? null : next)
        }
        value={value}
      >
        <SelectTrigger aria-label="Answer as" className="w-64">
          <SelectValue>
            {value === ANSWER_AS_AGENT
              ? "This agent"
              : value && (selected?.name ?? "Agent Group")}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ANSWER_AS_AGENT}>This agent</SelectItem>
          {groups.data?.map((group) => (
            <SelectItem key={group.id} value={group.id}>
              {group.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {/* Kept: a group runs with the access of the person who picks it. */}
      <p className="text-muted-foreground text-xs">
        An Agent Group answers as you.
      </p>
      {error ? (
        <p className="text-destructive text-xs">{formatError(error)}</p>
      ) : null}
    </div>
  );
}

function useTelegramSettingsCard(onSaveSuccess?: () => void) {
  const ownerProfileId = useChannelProfileId();

  const {
    data: settings,
    isLoading,
    error: loadError,
    refetch,
  } = useTelegramSettings();

  const { data: status } = useSystemStatusQuery();
  const saveMutation = useSaveTelegramSettings();
  const startMutation = useStartWorker();
  const savingRef = useRef(false);
  const regenerateMutation = useRegenerateTelegramHandshake();

  const [botToken, setBotToken] = useState("");
  const [showBotToken, setShowBotToken] = useState(false);
  const [profileId, setProfileId] = useState("default");
  const [allowedUsers, setAllowedUsers] = useState<AllowedTelegramUser[]>([]);
  const [hint, setHint] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!settings) {
      return;
    }

    setProfileId(ownerProfileId ?? settings.profileId);
    setBotToken("");
    setAllowedUsers((current) =>
      hydrateAllowedUsers(current, settings.allowedUserIds)
    );
  }, [settings, ownerProfileId]);

  const configured = settings?.configured === true;
  const isPaired = (settings?.pairedUserIds.length ?? 0) > 0;
  const hasAllowedUsers = (settings?.allowedUserIds.length ?? 0) > 0;
  const hasLinkedUsers = isPaired || hasAllowedUsers;
  const pairingCode = settings?.handshakeCode ?? null;
  const worker = status?.telegramWorker;
  const running = worker?.running === true;
  useEffect(() => {
    if (worker?.paired && !hasLinkedUsers) {
      void refetch();
    }
  }, [worker?.paired, hasLinkedUsers, refetch]);

  async function copyHandshakeCode() {
    if (!pairingCode) {
      return;
    }

    try {
      await navigator.clipboard.writeText(pairingCode);
      setHint("Code copied — paste it in Telegram.");
    } catch {
      setHint("Copy the code manually.");
    }
  }

  async function handleSave(token = botToken) {
    if (savingRef.current || !token.trim()) {
      return;
    }

    savingRef.current = true;
    setFormError(null);
    setHint(null);

    try {
      const saved = await saveMutation.mutateAsync(
        buildChannelSaveRequest(allowedUsers, profileId, token)
      );

      setBotToken("");

      if (!configured && worker?.process?.managed) {
        await startMutation.mutateAsync("telegram");
      }

      setHint(channelSaveHint(saved));
      onSaveSuccess?.();
    } catch (err) {
      setFormError(formatError(err));
    } finally {
      savingRef.current = false;
    }
  }

  function handleRegenerateHandshake() {
    setFormError(null);
    setHint(null);

    regenerateMutation.mutate(undefined, {
      onError: (err) => {
        setFormError(formatError(err));
      },
      onSuccess: () => {
        setHint("New code ready — send it to your bot in Telegram.");
      },
    });
  }

  return {
    allowedUsers,
    botToken,
    canSave: botToken.trim().length > 0,
    configured,
    copyHandshakeCode,
    formError,
    handleRegenerateHandshake,
    handleSave,
    hasLinkedUsers,
    isLoading,
    isPaired,
    loadError,
    pairingCode,
    profileId,
    regeneratePending: regenerateMutation.isPending,
    running,
    savePending: saveMutation.isPending || startMutation.isPending,
    setAllowedUsers,
    setBotToken,
    setFormError,
    setHint,
    setShowBotToken,
    settings,
    showBotToken,
    statusLine: settingsStatusLine(hint, formError, loadError),
    worker,
  };
}

function TelegramSettingsCardLoaded({
  card,
  embedded,
  submitLabel,
}: {
  card: ReturnType<typeof useTelegramSettingsCard>;
  embedded: boolean;
  submitLabel: string;
}) {
  const content = (
    <TelegramSettingsCardContent
      allowedUsersPanel={
        <TelegramAllowedUsers
          allowedUsers={card.allowedUsers}
          onAllowedUsersChange={card.setAllowedUsers}
          onError={card.setFormError}
          onSaved={() => {
            card.setHint("Allowed users saved.");
            card.setFormError(null);
          }}
          profileId={card.profileId}
        />
      }
      botToken={card.botToken}
      formError={card.formError}
      loadError={card.loadError}
      {...botTokenInputHandlers(card)}
      onCopyHandshakeCode={() => void card.copyHandshakeCode()}
      onRegenerateHandshake={card.handleRegenerateHandshake}
      onSave={() => void card.handleSave()}
      onToggleShowBotToken={() => card.setShowBotToken((current) => !current)}
      pairingCode={card.pairingCode}
      profileId={card.profileId}
      settings={card.settings}
      statusLine={card.statusLine}
      submitLabel={submitLabel}
      view={{
        canSave: card.canSave,
        configured: card.configured,
        embedded,
        hasLinkedUsers: card.hasLinkedUsers,
        isPaired: card.isPaired,
        regeneratePending: card.regeneratePending,
        running: card.running,
        savePending: card.savePending,
        showBotToken: card.showBotToken,
      }}
      worker={card.worker}
    />
  );

  return card.configured ? (
    <>
      {content}
      <TelegramAgentGroupSelect profileId={card.profileId} />
    </>
  ) : (
    content
  );
}

export function TelegramSettingsCard({
  embedded = false,
  submitLabel = "Save changes",
  onSaveSuccess,
}: TelegramSettingsCardProps) {
  const card = useTelegramSettingsCard(onSaveSuccess);

  if (card.isLoading) {
    return <ChannelSettingsLoading embedded={embedded} />;
  }

  return (
    <TelegramSettingsCardLoaded
      card={card}
      embedded={embedded}
      submitLabel={submitLabel}
    />
  );
}
