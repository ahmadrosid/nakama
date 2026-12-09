import { Button } from "@nakama/ui/button";
import { Card, CardContent } from "@nakama/ui/card";
import { Switch } from "@nakama/ui/switch";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { Link } from "react-router-dom";
import {
  ChannelConnectionStep,
  ChannelSettings,
  IntegrationSettingsFooter,
  SettingsRow,
} from "@/components/integration-settings.shared";
import { WorkerActionBar } from "@/components/WorkerActionBar";
import {
  WhatsAppLinkStatusCard,
  WhatsAppPairPhoneRow,
  WhatsAppSettingsLinkingSection,
} from "@/components/whatsapp-settings-linking-section";
import { useAuth } from "@/context/use-auth";
import { useChannelProfileId } from "@/hooks/use-app-queries";
import { formatSessionRelativeTime } from "@/lib/chat-history";
import { client, formatError } from "@/lib/client";
import { queryKeys } from "@/lib/query-keys";

function WhatsAppConversations() {
  const profileId = useChannelProfileId();
  const { activeOrg } = useAuth();
  const orgId = activeOrg?.id ?? null;

  const { data, error, isPending } = useQuery({
    queryFn: () => client.forOrg(orgId).listWhatsAppConversations(profileId),
    queryKey: [...queryKeys.whatsapp.conversations, orgId, profileId],
  });

  if (error) {
    return (
      <p className="text-destructive text-sm" role="alert">
        {formatError(error)}
      </p>
    );
  }

  if (isPending) {
    return <p className="text-muted-foreground text-sm">Loading…</p>;
  }

  if (data.conversations.length === 0) {
    return <p className="text-muted-foreground text-sm">No conversations</p>;
  }

  return (
    <div className="space-y-4">
      <p className="text-muted-foreground text-sm" hidden={!data.truncated}>
        Older conversations are not shown.
      </p>
      {data.conversations.map((conversation) => (
        <Card
          className="w-full overflow-hidden shadow-none"
          key={conversation.id}
        >
          <CardContent className="divide-y divide-border p-0">
            <div className="flex flex-wrap items-baseline gap-2 px-4 py-3">
              <h3 className="font-semibold text-sm">
                {conversation.phone
                  ? `+${conversation.phone}`
                  : conversation.group
                    ? "Group chat"
                    : "Hidden number"}
              </h3>
              <span
                className="text-muted-foreground text-xs"
                hidden={!conversation.name}
              >
                {conversation.name}
              </span>
            </div>
            {conversation.sessions.map((session) => (
              <Link
                className="flex items-center justify-between gap-3 px-4 py-3 text-sm hover:bg-muted/50"
                key={session.id}
                to={`/chat/${session.profileId}/${session.id}`}
              >
                <span className="min-w-0 truncate">
                  {session.title || session.preview || "New chat"}
                </span>
                <span className="shrink-0 text-muted-foreground text-xs">
                  {formatSessionRelativeTime(session.updatedAt)}
                </span>
              </Link>
            ))}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

function WhatsAppSections({ children }: { children: ReactNode }) {
  const [tab, setTab] = useState<"settings" | "conversations">("settings");

  return (
    <div className="space-y-4">
      <div aria-label="WhatsApp sections" className="flex gap-1" role="tablist">
        {(
          [
            ["settings", "Settings"],
            ["conversations", "Conversations"],
          ] as const
        ).map(([value, label]) => (
          <Button
            aria-selected={tab === value}
            className={tab === value ? undefined : "text-muted-foreground"}
            key={value}
            onClick={() => setTab(value)}
            role="tab"
            size="sm"
            type="button"
            variant={tab === value ? "secondary" : "ghost"}
          >
            {label}
          </Button>
        ))}
      </div>
      {tab === "conversations" ? <WhatsAppConversations /> : children}
    </div>
  );
}

export function WhatsAppSettingsCardContent({
  connected,
  configured,
  paired,
  running,
  showQr,
  linkedNumber,
  savePending,
  pairingCode,
  copied,
  onCopyPairingCode,
  onRegeneratePairingCode,
  regeneratePending,
  qrCode,
  linkingAfterScan,
  awaitingQr,
  linkError,
  linkOwner,
  showReconnect,
  onReconnect,
  reconnectPending,
  worker,
  statusLine,
  formError,
  loadError,
  canSave,
  actionLabel,
  allowAnyone,
  onAllowAnyoneChange,
  allowedPhoneSummary,
  onManageAllowedPhones,
  requireGroupMention,
  onRequireGroupMentionChange,
  allowUnpairedGroupMembers,
  onAllowUnpairedGroupMembersChange,
  onSave,
}: {
  connected: boolean;
  configured: boolean;
  paired: boolean;
  running: boolean;
  showQr: boolean;
  linkedNumber: string | null;
  savePending: boolean;
  pairingCode: string | null;
  copied: boolean;
  onCopyPairingCode: () => void;
  onRegeneratePairingCode: () => void;
  regeneratePending: boolean;
  qrCode: string | null;
  linkingAfterScan: boolean;
  awaitingQr: boolean;
  linkError: string | null;
  linkOwner: { agentName: string; orgName: string } | null;
  showReconnect: boolean;
  onReconnect: () => void;
  reconnectPending: boolean;
  worker:
    | {
        connectionRefused?: boolean;
        process?: { error?: string; managed?: boolean };
      }
    | null
    | undefined;
  statusLine: string | null;
  formError: string | null;
  loadError: unknown;
  canSave: boolean;
  actionLabel: string;
  allowAnyone: boolean;
  onAllowAnyoneChange: (value: boolean) => void;
  allowedPhoneSummary: string;
  onManageAllowedPhones: () => void;
  requireGroupMention: boolean;
  onRequireGroupMentionChange: (value: boolean) => void;
  allowUnpairedGroupMembers: boolean;
  onAllowUnpairedGroupMembersChange: (value: boolean) => void;
  onSave: () => void;
}) {
  const paneItemClass = "px-4 py-3";

  const linking = (
    <WhatsAppSettingsLinkingSection
      onReconnect={onReconnect}
      paired={paired}
      reconnectPending={reconnectPending}
      regeneratePending={regeneratePending}
      rowClassName={paneItemClass}
      savePending={savePending}
      showReconnect={showReconnect}
    />
  );

  const footer = (
    <IntegrationSettingsFooter
      canSave={canSave}
      className={paneItemClass}
      formError={formError}
      loadError={loadError}
      onSave={onSave}
      savePending={savePending}
      showSave={canSave || savePending}
      statusLine={statusLine}
      submitLabel={actionLabel}
    />
  );

  const linkingInProgress = showQr || awaitingQr || linkingAfterScan;

  const isConnected = running && connected;
  const connectionRefused = !connected && worker?.connectionRefused === true;
  const managed = worker?.process?.managed === true;

  const workerActions = (
    <WorkerActionBar
      compact
      pm2Error={worker?.process?.error}
      pm2Managed={managed}
      running={running}
      workerName="whatsapp"
    />
  );

  if (!(configured && paired) || linkingInProgress) {
    return (
      <WhatsAppLinkStatusCard
        awaitingQr={awaitingQr}
        configured={configured}
        connectionRefused={connectionRefused}
        footer={statusLine || canSave || savePending ? footer : null}
        linkError={linkError}
        linkingAfterScan={linkingAfterScan}
        linkOwner={linkOwner}
        onReconnect={onReconnect}
        qrCode={qrCode}
        reconnectPending={reconnectPending}
        running={running}
        savePending={savePending}
        showQr={showQr}
        startConnection={
          <ChannelConnectionStep
            managed={managed}
            platform="whatsapp"
            running={running}
            starting={savePending}
          >
            {workerActions}
          </ChannelConnectionStep>
        }
      />
    );
  }

  return (
    <WhatsAppSections>
      <div
        className="group flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/5 px-5 py-4 data-[connected=true]:border-border data-[connected=true]:bg-card"
        data-connected={isConnected}
      >
        <div className="flex min-w-0 items-center gap-3">
          <span
            aria-hidden
            className="size-2.5 shrink-0 rounded-full bg-amber-500 group-data-[connected=true]:bg-emerald-600"
          />
          <div className="min-w-0">
            <p className="font-semibold text-sm">
              {isConnected ? "Connected" : "Offline"}
            </p>
            {running && connectionRefused && (
              <p className="text-muted-foreground text-xs" role="alert">
                WhatsApp refused the connection. Trying again…
              </p>
            )}
            <p
              className="break-all text-muted-foreground text-xs"
              hidden={!linkedNumber}
            >
              {linkedNumber}
            </p>
          </div>
        </div>
        {workerActions}
      </div>
      <Card className="w-full overflow-hidden shadow-none">
        <CardContent className="divide-y divide-border p-0">
          <SettingsRow label="Who can message this agent?">
            <div className="flex flex-wrap items-center justify-end gap-2">
              <span className="text-muted-foreground text-xs">
                {allowedPhoneSummary}
              </span>
              <Button
                disabled={savePending}
                onClick={onManageAllowedPhones}
                size="sm"
                type="button"
                variant="outline"
              >
                Edit
              </Button>
            </div>
          </SettingsRow>
          <SettingsRow label="Let anyone chat with this agent">
            <Switch
              aria-label="Let anyone chat with this agent"
              checked={allowAnyone}
              disabled={savePending}
              id="whatsapp-allow-anyone"
              onCheckedChange={onAllowAnyoneChange}
            />
          </SettingsRow>
          <WhatsAppPairPhoneRow
            copied={copied}
            onCopyPairingCode={onCopyPairingCode}
            onRegeneratePairingCode={onRegeneratePairingCode}
            pairingCode={pairingCode}
            regeneratePending={regeneratePending}
            savePending={savePending}
          />
        </CardContent>
      </Card>
      <ChannelSettings>
        <SettingsRow label="Only reply when mentioned in groups">
          <Switch
            aria-label="Only reply when mentioned in groups"
            checked={requireGroupMention}
            disabled={savePending}
            id="whatsapp-require-group-mention"
            onCheckedChange={onRequireGroupMentionChange}
          />
        </SettingsRow>
        <SettingsRow label="Reply to unpaired group members">
          <Switch
            aria-label="Reply to unpaired group members"
            checked={allowUnpairedGroupMembers}
            disabled={savePending}
            id="whatsapp-allow-unpaired-group-members"
            onCheckedChange={onAllowUnpairedGroupMembersChange}
          />
        </SettingsRow>
        {linking}
      </ChannelSettings>

      {footer}
    </WhatsAppSections>
  );
}
