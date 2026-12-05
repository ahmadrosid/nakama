import { Button } from "@nakama/ui/button";
import { ConfirmDialog } from "@nakama/ui/dialog";
import { Spinner } from "@nakama/ui/spinner";
import { cn } from "@nakama/ui/utils";
import {
  AlertCircleIcon,
  CheckmarkCircle01Icon,
  Copy01Icon,
  QrCodeScanIcon,
  RefreshIcon,
} from "hugeicons-react";
import { QRCodeSVG } from "qrcode.react";
import { type ReactNode, useState } from "react";
import { SettingsRow } from "@/components/integration-settings.shared";

function WhatsAppPairingCodeControls({
  copied,
  onCopyPairingCode,
  onRegeneratePairingCode,
  pairingCode,
  regeneratePending,
  savePending,
}: {
  copied: boolean;
  onCopyPairingCode: () => void;
  onRegeneratePairingCode: () => void;
  pairingCode: string | null;
  regeneratePending: boolean;
  savePending: boolean;
}) {
  if (pairingCode) {
    return (
      <div className="flex flex-wrap items-center justify-end gap-2">
        <code className="rounded-md border border-border bg-background px-2.5 py-1 text-sm tracking-widest">
          {pairingCode}
        </code>
        <Button
          onClick={onCopyPairingCode}
          size="sm"
          type="button"
          variant="outline"
        >
          {copied ? (
            <CheckmarkCircle01Icon
              aria-hidden
              className="size-3.5 text-emerald-600 dark:text-emerald-400"
            />
          ) : (
            <Copy01Icon aria-hidden className="size-3.5" />
          )}
          {copied ? "Copied" : "Copy"}
        </Button>
        <Button
          disabled={regeneratePending || savePending}
          onClick={onRegeneratePairingCode}
          size="sm"
          type="button"
          variant="outline"
        >
          {regeneratePending ? (
            <Spinner />
          ) : (
            <>
              <RefreshIcon aria-hidden="true" className="size-3.5" />
              New code
            </>
          )}
        </Button>
      </div>
    );
  }

  return (
    <Button
      disabled={regeneratePending || savePending}
      onClick={onRegeneratePairingCode}
      size="sm"
      type="button"
      variant="outline"
    >
      {regeneratePending ? (
        <>
          <Spinner className="size-3" />
          Generating…
        </>
      ) : (
        "Get pairing code"
      )}
    </Button>
  );
}

/**
 * The QR scan links the agent's own number. A person who chats from another
 * phone pairs it by sending this code to that number in a private chat.
 */
export function WhatsAppPairPhoneRow({
  copied,
  onCopyPairingCode,
  onRegeneratePairingCode,
  pairingCode,
  regeneratePending,
  savePending,
}: {
  copied: boolean;
  onCopyPairingCode: () => void;
  onRegeneratePairingCode: () => void;
  pairingCode: string | null;
  regeneratePending: boolean;
  savePending: boolean;
}) {
  return (
    <div>
      <SettingsRow
        description={
          pairingCode
            ? "The code works for 10 minutes and replaces the phone paired before."
            : "Use this when the agent has its own number."
        }
        label="Chat from your own WhatsApp"
      >
        <WhatsAppPairingCodeControls
          copied={copied}
          onCopyPairingCode={onCopyPairingCode}
          onRegeneratePairingCode={onRegeneratePairingCode}
          pairingCode={pairingCode}
          regeneratePending={regeneratePending}
          savePending={savePending}
        />
      </SettingsRow>
      {pairingCode ? (
        <ol
          aria-label="Steps to pair your WhatsApp"
          className="list-decimal space-y-1 px-4 pb-3 pl-8 text-muted-foreground text-xs"
        >
          <li>
            Open <strong>WhatsApp</strong> on the phone you chat from
          </li>
          <li>
            Send this code as a message to the{" "}
            <strong>{"agent’s WhatsApp number"}</strong>
          </li>
          <li>
            Wait for the reply <strong>Linked successfully</strong>
          </li>
        </ol>
      ) : null}
    </div>
  );
}

function WhatsAppReconnectRow({
  onReconnect,
  paired,
  reconnectPending,
  regeneratePending,
  rowClassName,
  savePending,
}: {
  onReconnect: () => void;
  paired: boolean;
  reconnectPending: boolean;
  regeneratePending: boolean;
  rowClassName?: string;
  savePending: boolean;
}) {
  return (
    <SettingsRow
      className={rowClassName}
      description={
        paired
          ? "Disconnects this account until you scan the new QR code"
          : "Try linking your account again with a QR code"
      }
      label="Reconnect"
    >
      <Button
        disabled={reconnectPending || savePending || regeneratePending}
        onClick={onReconnect}
        size="sm"
        type="button"
        variant="outline"
      >
        {reconnectPending ? (
          <>
            <Spinner className="size-3" />
            Resetting…
          </>
        ) : (
          <>
            <QrCodeScanIcon aria-hidden="true" className="size-3.5" />
            Scan a new QR code
          </>
        )}
      </Button>
    </SettingsRow>
  );
}

export function WhatsAppSettingsLinkingSection({
  paired,
  savePending,
  regeneratePending,
  showReconnect,
  reconnectPending,
  onReconnect,
  rowClassName,
}: {
  paired: boolean;
  savePending: boolean;
  regeneratePending: boolean;
  showReconnect: boolean;
  reconnectPending: boolean;
  onReconnect: () => void;
  rowClassName?: string;
}) {
  const [confirmRelink, setConfirmRelink] = useState(false);

  if (!showReconnect) {
    return null;
  }

  return (
    <div className="divide-y divide-border border-border border-t">
      {confirmRelink ? (
        <ConfirmDialog
          confirmLabel="Relink WhatsApp"
          description="This will disconnect the current account. Your agent cannot receive WhatsApp messages until you link it again."
          onClose={() => setConfirmRelink(false)}
          onConfirm={async () => {
            onReconnect();
          }}
          title="Relink WhatsApp?"
        />
      ) : null}
      <WhatsAppReconnectRow
        onReconnect={() => (paired ? setConfirmRelink(true) : onReconnect())}
        paired={paired}
        reconnectPending={reconnectPending}
        regeneratePending={regeneratePending}
        rowClassName={rowClassName}
        savePending={savePending}
      />
    </div>
  );
}

type WhatsAppLinkView =
  | "error"
  | "idle"
  | "linking"
  | "preparing"
  | "qr"
  | "setup"
  | "refused"
  | "start";

const LINK_BADGES: Record<
  WhatsAppLinkView,
  { label: string; tone: "danger" | "neutral" | "waiting" }
> = {
  error: { label: "Not linked", tone: "danger" },
  idle: { label: "Not linked", tone: "neutral" },
  linking: { label: "Linking", tone: "waiting" },
  preparing: { label: "Getting QR code", tone: "neutral" },
  qr: { label: "Waiting for scan", tone: "waiting" },
  refused: { label: "Not linked", tone: "danger" },
  setup: { label: "Not set up", tone: "neutral" },
  start: { label: "Offline", tone: "neutral" },
};

function resolveWhatsAppLinkView({
  awaitingQr,
  configured,
  connectionRefused,
  linkError,
  linkingAfterScan,
  running,
  showQr,
}: {
  awaitingQr: boolean;
  configured: boolean;
  connectionRefused: boolean;
  linkError: string | null;
  linkingAfterScan: boolean;
  running: boolean;
  showQr: boolean;
}): WhatsAppLinkView {
  if (!configured) {
    return "setup";
  }

  if (!running) {
    return "start";
  }

  if (linkError) {
    return "error";
  }

  if (showQr) {
    return "qr";
  }

  if (connectionRefused) {
    return "refused";
  }

  if (linkingAfterScan) {
    return "linking";
  }

  if (awaitingQr) {
    return "preparing";
  }

  return "idle";
}

interface WhatsAppLinkOwner {
  agentName: string;
  orgName: string;
}

function WhatsAppLinkBody({
  linkError,
  linkOwner,
  onReconnect,
  qrCode,
  reconnectPending,
  savePending,
  startConnection,
  view,
}: {
  linkError: string | null;
  linkOwner: WhatsAppLinkOwner | null;
  onReconnect: () => void;
  qrCode: string | null;
  reconnectPending: boolean;
  savePending: boolean;
  startConnection: ReactNode;
  view: WhatsAppLinkView;
}) {
  const reconnectIcon = reconnectPending ? (
    <Spinner className="size-3" />
  ) : (
    <QrCodeScanIcon aria-hidden className="size-4" />
  );

  if (view === "start") {
    return startConnection;
  }

  if (view === "setup") {
    return (
      <p className="px-4 py-5 text-muted-foreground text-sm">
        Connect WhatsApp to let people message this agent.
      </p>
    );
  }

  if (view === "error") {
    return (
      <div className="flex gap-4 px-4 py-5" role="alert">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-destructive/10 text-destructive">
          <AlertCircleIcon aria-hidden className="size-5" />
        </span>
        <div className="min-w-0 space-y-2">
          <h2 className="font-semibold text-base">
            Could not link this number
          </h2>
          {linkOwner ? (
            <p className="text-pretty text-muted-foreground text-sm">
              <strong className="text-foreground">{linkOwner.agentName}</strong>{" "}
              in{" "}
              <strong className="text-foreground">{linkOwner.orgName}</strong>{" "}
              already uses this number. Scan with a different number, or unlink
              it from {linkOwner.agentName} first.
            </p>
          ) : (
            <p className="text-pretty text-muted-foreground text-sm">
              {linkError} Scan again with a different WhatsApp number.
            </p>
          )}
          <Button
            className="mt-2"
            disabled={reconnectPending || savePending}
            onClick={onReconnect}
            type="button"
          >
            {reconnectIcon}
            Scan with another number
          </Button>
        </div>
      </div>
    );
  }

  if (view === "qr") {
    return (
      <div className="flex flex-wrap items-center gap-6 px-4 py-5">
        <div className="rounded-xl border border-border bg-white p-3">
          <QRCodeSVG size={180} title="WhatsApp QR code" value={qrCode!} />
        </div>
        <div className="min-w-56 flex-1 basis-56 space-y-3">
          <h2 className="font-semibold text-base">Scan with your phone</h2>
          <ol
            aria-label="Steps to connect WhatsApp"
            className="list-decimal space-y-1.5 pl-5 text-muted-foreground text-sm"
          >
            <li>
              Open <strong className="text-foreground">WhatsApp</strong>
            </li>
            <li>
              Go to{" "}
              <strong className="text-foreground">
                Settings › Linked devices
              </strong>
            </li>
            <li>
              Tap <strong className="text-foreground">Link a device</strong> and
              scan this code
            </li>
          </ol>
        </div>
      </div>
    );
  }

  if (view === "idle") {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-5">
        <p className="text-muted-foreground text-sm">No QR code yet.</p>
        <Button
          disabled={reconnectPending || savePending}
          onClick={onReconnect}
          type="button"
          variant="outline"
        >
          {reconnectIcon}
          Get a QR code
        </Button>
      </div>
    );
  }

  if (view === "refused") {
    return (
      <div
        className="flex items-center gap-3 px-4 py-5 text-muted-foreground text-sm"
        role="alert"
      >
        <AlertCircleIcon
          aria-hidden
          className="size-5 shrink-0 text-destructive"
        />
        WhatsApp refused the connection. Trying again…
      </div>
    );
  }

  return (
    <div className="flex items-center gap-3 px-4 py-5 text-muted-foreground text-sm">
      <Spinner className="size-4" />
      {view === "linking" ? "Linking your account…" : "Getting a QR code…"}
    </div>
  );
}

export function WhatsAppLinkStatusCard({
  awaitingQr,
  configured,
  connectionRefused,
  footer,
  linkError,
  linkOwner,
  linkingAfterScan,
  onReconnect,
  qrCode,
  reconnectPending,
  running,
  savePending,
  showQr,
  startConnection,
}: {
  awaitingQr: boolean;
  configured: boolean;
  connectionRefused: boolean;
  footer: ReactNode;
  linkError: string | null;
  linkOwner: WhatsAppLinkOwner | null;
  linkingAfterScan: boolean;
  onReconnect: () => void;
  qrCode: string | null;
  reconnectPending: boolean;
  running: boolean;
  savePending: boolean;
  showQr: boolean;
  startConnection: ReactNode;
}) {
  const view = resolveWhatsAppLinkView({
    awaitingQr,
    configured,
    connectionRefused,
    linkError,
    linkingAfterScan,
    running,
    showQr,
  });

  const badge = LINK_BADGES[view];

  return (
    <section
      aria-label="WhatsApp link status"
      className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card"
    >
      <div className="flex items-center justify-between gap-3 bg-muted/40 px-4 py-3">
        <span className="font-medium text-sm">Link status</span>
        <span
          className={cn(
            "rounded-full px-2.5 py-0.5 font-medium text-xs",
            badge.tone === "danger" && "bg-destructive/10 text-destructive",
            badge.tone === "waiting" &&
              "bg-amber-500/10 text-amber-800 dark:text-amber-200",
            badge.tone === "neutral" && "bg-muted text-muted-foreground"
          )}
        >
          {badge.label}
        </span>
      </div>
      <WhatsAppLinkBody
        linkError={linkError}
        linkOwner={linkOwner}
        onReconnect={onReconnect}
        qrCode={qrCode}
        reconnectPending={reconnectPending}
        savePending={savePending}
        startConnection={startConnection}
        view={view}
      />
      {footer}
    </section>
  );
}
