import { SETTINGS_CARD_LOADING_SKELETON } from "@/components/integration-settings.shared";
import { WhatsAppAllowedPhonesDialog } from "@/components/WhatsAppAllowedPhonesDialog";
import { WhatsAppSettingsCardContent } from "@/components/whatsapp-settings-card-content";
import { useAuth } from "@/context/use-auth";
import { useWhatsAppSettingsCard } from "@/hooks/use-whatsapp-settings-card";

interface WhatsAppSettingsCardProps {
  embedded?: boolean;
  onSaveSuccess?: () => void;
  submitLabel?: string;
}

export function WhatsAppSettingsCard(props: WhatsAppSettingsCardProps) {
  const { activeOrg } = useAuth();

  return <WhatsAppSettingsCardForOrg key={activeOrg?.id} {...props} />;
}

function WhatsAppSettingsCardForOrg({
  embedded = false,
  submitLabel,
  onSaveSuccess,
}: WhatsAppSettingsCardProps) {
  const card = useWhatsAppSettingsCard({ onSaveSuccess, submitLabel });

  if (card.isLoading) {
    if (embedded) {
      return SETTINGS_CARD_LOADING_SKELETON;
    }

    return <div className="py-3">{SETTINGS_CARD_LOADING_SKELETON}</div>;
  }

  const allowedPhonesDialog = (
    <WhatsAppAllowedPhonesDialog
      allowedPhoneDetails={card.allowedPhoneDetails}
      allowedPhones={card.allowedPhones}
      onAllowedPhonesChange={card.onAllowedPhonesChange}
      onError={card.onError}
      onOpenChange={card.onAllowedPhonesOpenChange}
      onSaved={card.onSavedAllowedPhones}
      open={card.allowedPhonesOpen}
      profileId={card.profileId}
    />
  );

  const content = (
    <WhatsAppSettingsCardContent
      actionLabel={card.actionLabel}
      allowAnyone={card.allowAnyone}
      allowedPhoneSummary={card.allowedPhoneSummary}
      allowUnpairedGroupMembers={card.allowUnpairedGroupMembers}
      awaitingQr={card.awaitingQr}
      canSave={card.canSave}
      configured={card.configured}
      connected={card.connected}
      copied={card.copied}
      formError={card.formError}
      linkError={card.linkError}
      linkedNumber={card.linkedNumber}
      linkingAfterScan={card.linkingAfterScan}
      linkOwner={card.linkOwner}
      loadError={card.loadError}
      onAllowAnyoneChange={card.onAllowAnyoneChange}
      onAllowUnpairedGroupMembersChange={card.onAllowUnpairedGroupMembersChange}
      onCopyPairingCode={card.onCopyPairingCode}
      onManageAllowedPhones={card.onManageAllowedPhones}
      onReconnect={card.onReconnect}
      onRegeneratePairingCode={card.onRegeneratePairingCode}
      onRequireGroupMentionChange={card.onRequireGroupMentionChange}
      onSave={card.onSave}
      onSingleMessageRepliesChange={card.onSingleMessageRepliesChange}
      paired={card.paired}
      pairingCode={card.pairingCode}
      qrCode={card.qrCode}
      reconnectPending={card.reconnectPending}
      regeneratePending={card.regeneratePending}
      requireGroupMention={card.requireGroupMention}
      running={card.running}
      savePending={card.savePending}
      showQr={card.showQr}
      showReconnect={card.showReconnect}
      singleMessageReplies={card.singleMessageReplies}
      statusLine={card.statusLine}
      worker={card.worker}
    />
  );

  if (embedded) {
    return (
      <>
        {content}
        {allowedPhonesDialog}
      </>
    );
  }

  return (
    <>
      {content}
      {allowedPhonesDialog}
    </>
  );
}
