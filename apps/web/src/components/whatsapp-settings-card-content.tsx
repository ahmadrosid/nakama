import type { SessionSummary, WhatsAppConversation } from "@nakama/core";
import { Button } from "@nakama/ui/button";
import { Card, CardContent } from "@nakama/ui/card";
import { Switch } from "@nakama/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@nakama/ui/table";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowDown01Icon,
  ArrowRight01Icon,
  ArrowUpRight01Icon,
  BubbleChatIcon,
} from "hugeicons-react";
import { type ReactNode, useState } from "react";
import { Link } from "react-router-dom";
import {
  ChannelConnectionStep,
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
import { buildChatPath, formatSessionRelativeTime } from "@/lib/chat-history";
import { client, formatError } from "@/lib/client";
import { queryKeys } from "@/lib/query-keys";

const CONVERSATION_ROW_LIMIT = 5;

function conversationTitle(conversation: WhatsAppConversation): string {
  if (conversation.name) {
    return conversation.name;
  }

  if (conversation.phone) {
    return `+${conversation.phone}`;
  }

  return conversation.group ? "Group chat" : "Hidden number";
}

function sessionTitle(session: SessionSummary): string {
  return session.title || session.preview || "New chat";
}

function ChatLink({ session }: { session: SessionSummary }) {
  return (
    <Link
      className="flex items-center gap-3 px-4 py-3 hover:bg-muted/50"
      to={buildChatPath(session.profileId, session.id)}
    >
      <span className="min-w-0 flex-1 truncate font-medium text-sm">
        {sessionTitle(session)}
      </span>
      <span className="shrink-0 text-muted-foreground text-xs">
        {formatSessionRelativeTime(session.updatedAt)}
      </span>
      <ArrowUpRight01Icon
        aria-hidden
        className="size-3.5 shrink-0 text-muted-foreground"
      />
    </Link>
  );
}

function NumberRow({ conversation }: { conversation: WhatsAppConversation }) {
  const [open, setOpen] = useState(false);
  const latest = conversation.sessions[0];
  const count = conversation.sessions.length;

  return (
    <div>
      <button
        aria-expanded={open}
        className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-muted/50"
        onClick={() => setOpen(!open)}
        type="button"
      >
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className="truncate font-semibold text-sm">
              {conversationTitle(conversation)}
            </span>
            {conversation.name && conversation.phone ? (
              <span className="shrink-0 text-muted-foreground text-xs">
                +{conversation.phone}
              </span>
            ) : null}
          </span>
          <span className="block truncate text-muted-foreground text-xs">
            {latest ? sessionTitle(latest) : null}
          </span>
        </span>
        <span className="shrink-0 text-muted-foreground text-xs">
          {count} {count === 1 ? "chat" : "chats"}
        </span>
        <span className="w-14 shrink-0 text-right text-muted-foreground text-xs">
          {latest ? formatSessionRelativeTime(latest.updatedAt) : null}
        </span>
        <ArrowRight01Icon
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground transition-transform data-[open=true]:rotate-90"
          data-open={open}
        />
      </button>
      {open ? (
        <div className="divide-y divide-border border-border border-t bg-muted/30">
          {conversation.sessions.map((session) => (
            <ChatLink key={session.id} session={session} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function WhatsAppConversations() {
  const profileId = useChannelProfileId();
  const { activeOrg } = useAuth();
  const orgId = activeOrg?.id ?? null;
  const [view, setView] = useState<"numbers" | "chats">("chats");
  const [showAll, setShowAll] = useState(false);

  const { data, error, isPending } = useQuery({
    queryFn: () => client.forOrg(orgId).listWhatsAppConversations(profileId),
    queryKey: [...queryKeys.whatsapp.conversations, orgId, profileId],
    staleTime: 30_000,
  });

  const conversations = data?.conversations ?? [];

  const chats = conversations
    .flatMap((conversation) =>
      conversation.sessions.map((session) => ({
        session,
        source: conversationTitle(conversation),
      }))
    )
    .sort((a, b) => b.session.updatedAt.localeCompare(a.session.updatedAt));

  const total = view === "chats" ? chats.length : conversations.length;
  const hidden = showAll ? 0 : Math.max(0, total - CONVERSATION_ROW_LIMIT);
  const shown = total - hidden;

  const showMore =
    hidden > 0 ? (
      <Button
        className="w-full rounded-none text-primary text-xs"
        onClick={() => setShowAll(true)}
        type="button"
        variant="ghost"
      >
        Show {hidden} more {view === "chats" ? "chats" : "numbers"}
      </Button>
    ) : null;

  let body: ReactNode;

  if (error) {
    body = (
      <p className="text-destructive text-sm" role="alert">
        {formatError(error)}
      </p>
    );
  } else if (isPending) {
    body = <p className="text-muted-foreground text-sm">Loading…</p>;
  } else if (conversations.length === 0) {
    body = (
      <div className="flex flex-col items-center gap-2 rounded-xl border border-border border-dashed px-4 py-8 text-center">
        <span className="flex size-9 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <BubbleChatIcon aria-hidden className="size-4" />
        </span>
        <p className="font-medium text-sm">No conversations yet</p>
        <p className="text-muted-foreground text-xs">
          Chats show here when someone messages the agent.
        </p>
      </div>
    );
  } else if (view === "chats") {
    body = (
      <Table className="table-fixed bg-sidebar">
        <TableHeader>
          <TableRow>
            <TableHead>Chat</TableHead>
            <TableHead className="w-2/5">From</TableHead>
            <TableHead className="w-28 text-right">Last active</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {chats.slice(0, shown).map(({ session, source }) => (
            <TableRow key={session.id}>
              <TableCell className="truncate">
                <Link
                  className="font-medium hover:underline"
                  to={buildChatPath(session.profileId, session.id)}
                >
                  {sessionTitle(session)}
                </Link>
              </TableCell>
              <TableCell className="truncate text-muted-foreground">
                {source}
              </TableCell>
              <TableCell className="whitespace-nowrap text-right text-muted-foreground text-xs">
                {formatSessionRelativeTime(session.updatedAt)}
              </TableCell>
            </TableRow>
          ))}
          {showMore ? (
            <TableRow>
              <TableCell className="p-0" colSpan={3}>
                {showMore}
              </TableCell>
            </TableRow>
          ) : null}
        </TableBody>
      </Table>
    );
  } else {
    body = (
      <Card className="w-full overflow-hidden bg-sidebar shadow-none">
        <CardContent className="divide-y divide-border p-0">
          {conversations.slice(0, shown).map((conversation) => (
            <NumberRow conversation={conversation} key={conversation.id} />
          ))}
          {showMore}
        </CardContent>
      </Card>
    );
  }

  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-medium text-sm">Conversations</h2>
        {conversations.length > 0 ? (
          <div
            aria-label="Conversation view"
            className="flex gap-0.5 rounded-lg bg-muted p-0.5"
            role="tablist"
          >
            {(
              [
                ["numbers", "Numbers", conversations.length],
                ["chats", "Chats", chats.length],
              ] as const
            ).map(([value, label, count]) => (
              <Button
                aria-selected={view === value}
                className={view === value ? undefined : "text-muted-foreground"}
                key={value}
                onClick={() => {
                  setView(value);
                  setShowAll(false);
                }}
                role="tab"
                size="xs"
                type="button"
                variant={view === value ? "outline" : "ghost"}
              >
                {label}
                <span className="text-muted-foreground">{count}</span>
              </Button>
            ))}
          </div>
        ) : null}
      </div>
      {body}
      <p className="text-muted-foreground text-xs" hidden={!data?.truncated}>
        Older conversations are not shown.
      </p>
    </section>
  );
}

function WhatsAppStatusRow({
  actions,
  connected,
  linkedNumber,
  refused,
}: {
  actions: ReactNode;
  connected: boolean;
  linkedNumber: string | null;
  refused: boolean;
}) {
  return (
    <div
      className="group flex flex-wrap items-center justify-between gap-x-3 gap-y-2"
      data-connected={connected}
    >
      <div className="flex min-w-0 items-center gap-2">
        <span
          aria-hidden
          className="size-2 shrink-0 rounded-full bg-amber-500 group-data-[connected=true]:bg-emerald-600"
        />
        <p className="shrink-0 font-semibold text-sm">
          {connected ? "Connected" : "Offline"}
        </p>
        <p
          className="truncate text-muted-foreground text-xs"
          hidden={!linkedNumber}
        >
          {linkedNumber}
        </p>
      </div>
      {actions}
      {refused ? (
        <p className="basis-full text-muted-foreground text-xs" role="alert">
          WhatsApp refused the connection. Trying again…
        </p>
      ) : null}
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
  singleMessageReplies,
  onSingleMessageRepliesChange,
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
  singleMessageReplies: boolean;
  onSingleMessageRepliesChange: (value: boolean) => void;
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
    <div className="space-y-4">
      <WhatsAppStatusRow
        actions={workerActions}
        connected={isConnected}
        linkedNumber={linkedNumber}
        refused={running && connectionRefused}
      />
      <Card className="w-full overflow-hidden border-border dark:border-border/40 bg-sidebar shadow-none">
        <CardContent className="divide-y divide-border dark:divide-border/40 p-0">
          {linking}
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
              size="sm"
            />
          </SettingsRow>
          {allowAnyone ? null : (
            <WhatsAppPairPhoneRow
              copied={copied}
              onCopyPairingCode={onCopyPairingCode}
              onRegeneratePairingCode={onRegeneratePairingCode}
              pairingCode={pairingCode}
              regeneratePending={regeneratePending}
              savePending={savePending}
            />
          )}
          <details className="group">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-muted-foreground text-sm outline-none marker:hidden hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
              More settings
              <ArrowDown01Icon
                aria-hidden
                className="size-4 transition-transform group-open:rotate-180"
              />
            </summary>
            <div className="divide-y divide-border dark:divide-border/40 border-border dark:border-border/40 border-t">
              <SettingsRow label="Only reply when mentioned in groups">
                <Switch
                  aria-label="Only reply when mentioned in groups"
                  checked={requireGroupMention}
                  disabled={savePending}
                  id="whatsapp-require-group-mention"
                  onCheckedChange={onRequireGroupMentionChange}
                  size="sm"
                />
              </SettingsRow>
              <SettingsRow label="Reply to unpaired group members">
                <Switch
                  aria-label="Reply to unpaired group members"
                  checked={allowUnpairedGroupMembers}
                  disabled={savePending}
                  id="whatsapp-allow-unpaired-group-members"
                  onCheckedChange={onAllowUnpairedGroupMembersChange}
                  size="sm"
                />
              </SettingsRow>
              <SettingsRow label="Send long replies as one message">
                <Switch
                  aria-label="Send long replies as one message"
                  checked={singleMessageReplies}
                  disabled={savePending}
                  id="whatsapp-single-message-replies"
                  onCheckedChange={onSingleMessageRepliesChange}
                  size="sm"
                />
              </SettingsRow>
            </div>
          </details>
        </CardContent>
      </Card>

      {footer}
      <WhatsAppConversations />
    </div>
  );
}
