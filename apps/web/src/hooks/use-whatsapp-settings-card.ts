import { toast } from "@nakama/ui/toast";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  useChannelProfileId,
  useReconnectWhatsApp,
  useRegenerateWhatsAppPairingCode,
  useSaveWhatsAppSettings,
  useWhatsAppSettings,
} from "@/hooks/use-app-queries";
import { useSystemStatusQuery } from "@/hooks/use-system-status";
import { useStartWorker } from "@/hooks/use-worker-actions";
import { formatError } from "@/lib/client";
import { invalidateQueries } from "@/lib/query-client";
import { queryKeys } from "@/lib/query-keys";

const NO_PHONE_DETAILS = {};

function formatAllowedPhoneSummary(count: number, anyone: boolean): string {
  if (anyone) {
    return "Anyone";
  }

  if (count === 0) {
    return "None";
  }

  return `${count} number${count === 1 ? "" : "s"}`;
}

function resolveWhatsAppStatusLine(
  formError: string | null,
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- Error causes may come from browser or network code and are narrowed by this handler.
  loadError: unknown
): string | null {
  if (formError) {
    return formError;
  }

  if (loadError) {
    return formatError(loadError);
  }

  return null;
}

function resolveWhatsAppLinkingState({
  configured,
  connected,
  linkError,
  paired,
  profileId,
  qrCode,
  qrWasVisible,
  running,
  settingsProfileId,
}: {
  configured: boolean;
  connected: boolean;
  linkError: string | null;
  paired: boolean;
  profileId: string;
  qrCode: string | null;
  qrWasVisible: boolean;
  running: boolean;
  settingsProfileId?: string;
}) {
  const useQrLinking = !linkError;
  const showQr = configured && running && Boolean(qrCode) && useQrLinking;

  const awaitingQr =
    configured &&
    !paired &&
    running &&
    !connected &&
    !qrCode &&
    !qrWasVisible &&
    useQrLinking;

  const linkingAfterScan =
    configured &&
    !paired &&
    running &&
    !qrCode &&
    (qrWasVisible || connected) &&
    useQrLinking;

  return {
    awaitingQr,
    canSave: !configured || profileId !== settingsProfileId,
    linkingAfterScan,
    showQr,
    showReconnect: configured && !showQr && !awaitingQr,
  };
}

function hintForSavedSettings(
  saved: { pairedJid?: string | null; pairingCode?: string | null },
  configured: boolean
): string {
  if (saved.pairedJid) {
    return "Saved.";
  }

  if (saved.pairingCode) {
    return "Saved. Use the pairing code in WhatsApp.";
  }

  if (configured) {
    return "Saved.";
  }

  return "WhatsApp enabled. Preparing the QR code.";
}

export function useWhatsAppSettingsCard({
  onSaveSuccess,
  submitLabel,
}: {
  onSaveSuccess?: () => void;
  submitLabel?: string;
}) {
  const ownerProfileId = useChannelProfileId();
  const queryClient = useQueryClient();
  const { data: settings, isLoading, error: loadError } = useWhatsAppSettings();
  const { data: status } = useSystemStatusQuery();
  const saveMutation = useSaveWhatsAppSettings();
  const startWorkerMutation = useStartWorker();
  const regenerateMutation = useRegenerateWhatsAppPairingCode();
  const reconnectMutation = useReconnectWhatsApp();

  const copyTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [profileId, setProfileId] = useState("default");
  const [formError, setFormError] = useState<string | null>(null);
  const [qrWasVisible, setQrWasVisible] = useState(false);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [allowedPhones, setAllowedPhones] = useState<string[]>([]);
  const [allowedPhonesOpen, setAllowedPhonesOpen] = useState(false);
  const [requireGroupMention, setRequireGroupMention] = useState(true);
  const [allowAnyone, setAllowAnyone] = useState(false);

  const [allowUnpairedGroupMembers, setAllowUnpairedGroupMembers] =
    useState(false);

  const [singleMessageReplies, setSingleMessageReplies] = useState(false);

  const settingsProfileId = ownerProfileId ?? settings?.profileId;
  const settingsAllowedPhones = settings?.allowedPhones;
  const settingsRequireGroupMention = settings?.requireGroupMention;
  const settingsAllowAnyone = settings?.allowAnyone;
  const settingsAllowUnpairedGroupMembers = settings?.allowUnpairedGroupMembers;
  const settingsSingleMessageReplies = settings?.singleMessageReplies;

  useEffect(() => {
    if (settingsProfileId !== undefined) {
      setProfileId(settingsProfileId);
    }
  }, [settingsProfileId]);

  useEffect(() => {
    if (settingsAllowedPhones) {
      setAllowedPhones(settingsAllowedPhones);
    }
  }, [settingsAllowedPhones]);

  useEffect(() => {
    if (settingsRequireGroupMention !== undefined) {
      setRequireGroupMention(settingsRequireGroupMention);
    }
  }, [settingsRequireGroupMention]);

  useEffect(() => {
    if (settingsAllowAnyone !== undefined) {
      setAllowAnyone(settingsAllowAnyone);
    }
  }, [settingsAllowAnyone]);

  useEffect(() => {
    if (settingsAllowUnpairedGroupMembers !== undefined) {
      setAllowUnpairedGroupMembers(settingsAllowUnpairedGroupMembers);
    }
  }, [settingsAllowUnpairedGroupMembers]);

  useEffect(() => {
    if (settingsSingleMessageReplies !== undefined) {
      setSingleMessageReplies(settingsSingleMessageReplies);
    }
  }, [settingsSingleMessageReplies]);

  const configured = settings?.configured === true;
  const worker = status?.whatsappWorker;
  const running = worker?.running === true;
  const connected = worker?.connected === true;
  const qrCode = worker?.qrCode ?? null;
  const linkError = worker?.linkError ?? null;
  const paired = Boolean(worker?.paired || settings?.pairedJid);
  const pairingCode = settings?.pairingCode ?? null;
  const copied = copiedCode !== null && copiedCode === pairingCode;

  useEffect(() => {
    if (qrCode) {
      setQrWasVisible(true);
    }

    if (paired) {
      setQrWasVisible(false);
    }
  }, [qrCode, paired]);

  useEffect(() => {
    if (worker?.paired && !settings?.pairedJid) {
      void invalidateQueries(queryClient, queryKeys.whatsapp.settings);

      return;
    }

    if (worker?.connected && !paired) {
      void invalidateQueries(queryClient, queryKeys.whatsapp.settings);
    }
  }, [
    worker?.paired,
    worker?.connected,
    settings?.pairedJid,
    paired,
    queryClient,
  ]);

  useEffect(
    () => () => {
      if (copyTimeoutRef.current) {
        clearTimeout(copyTimeoutRef.current);
      }
    },
    []
  );

  const linking = resolveWhatsAppLinkingState({
    configured,
    connected,
    linkError,
    paired,
    profileId,
    qrCode,
    qrWasVisible,
    running,
    settingsProfileId,
  });

  async function copyPairingCode() {
    if (!pairingCode) {
      return;
    }

    try {
      await navigator.clipboard.writeText(pairingCode);
      setCopiedCode(pairingCode);

      if (copyTimeoutRef.current) {
        clearTimeout(copyTimeoutRef.current);
      }

      copyTimeoutRef.current = setTimeout(() => {
        setCopiedCode(null);
        copyTimeoutRef.current = null;
      }, 2000);
    } catch {
      toast("Copy the code manually.");
    }
  }

  function handleSave() {
    setFormError(null);
    saveMutation.mutate(
      {
        allowUnpairedGroupMembers,
        profileId: profileId.trim() || "default",
        requireGroupMention,
      },
      {
        onError: (error) => {
          setFormError(formatError(error));
        },
        onSuccess: (saved) => {
          if (configured || running) {
            toast(hintForSavedSettings(saved, configured));
            onSaveSuccess?.();

            return;
          }

          toast("Starting WhatsApp…");
          startWorkerMutation.mutate("whatsapp", {
            onError: (error) => {
              setFormError(formatError(error));
            },
            onSuccess: () => {
              toast("WhatsApp is ready. Scan the QR code.");
              onSaveSuccess?.();
            },
          });
        },
      }
    );
  }

  function handleRegeneratePairingCode() {
    setFormError(null);
    regenerateMutation.mutate(undefined, {
      onError: (error) => {
        setFormError(formatError(error));
      },
      onSuccess: () => {
        toast("New code ready.");
      },
    });
  }

  function handleReconnect() {
    setFormError(null);
    setQrWasVisible(false);
    reconnectMutation.mutate(undefined, {
      onError: (error) => {
        setFormError(formatError(error));
      },
      onSuccess: () => {
        toast("Scan the new QR code when it appears.");
      },
    });
  }

  function handleRequireGroupMentionChange(next: boolean) {
    setRequireGroupMention(next);
    setFormError(null);

    if (!configured) {
      return;
    }

    saveMutation.mutate(
      { requireGroupMention: next },
      {
        onError: (error) => {
          setRequireGroupMention(!next);
          setFormError(formatError(error));
        },
        onSuccess: () => {
          toast("Group mention setting saved.");
        },
      }
    );
  }

  function handleAllowAnyoneChange(next: boolean) {
    setAllowAnyone(next);
    setFormError(null);

    saveMutation.mutate(
      { allowAnyone: next },
      {
        onError: (error) => {
          setAllowAnyone(!next);
          setFormError(formatError(error));
        },
        onSuccess: () => {
          toast(
            next
              ? "Anyone can chat with this agent now."
              : "Only your number and allowed numbers can chat now."
          );
        },
      }
    );
  }

  function handleAllowUnpairedGroupMembersChange(next: boolean) {
    setAllowUnpairedGroupMembers(next);
    setFormError(null);

    if (!configured) {
      return;
    }

    saveMutation.mutate(
      { allowUnpairedGroupMembers: next },
      {
        onError: (error) => {
          setAllowUnpairedGroupMembers(!next);
          setFormError(formatError(error));
        },
        onSuccess: () => {
          toast("Group access setting saved.");
        },
      }
    );
  }

  function handleSingleMessageRepliesChange(next: boolean) {
    setSingleMessageReplies(next);
    setFormError(null);

    saveMutation.mutate(
      { singleMessageReplies: next },
      {
        onError: (error) => {
          setSingleMessageReplies(!next);
          setFormError(formatError(error));
        },
        onSuccess: () => {
          toast("Reply setting saved.");
        },
      }
    );
  }

  return {
    actionLabel:
      submitLabel ?? (configured ? "Save changes" : "Connect WhatsApp"),
    allowAnyone,
    allowedPhoneDetails: settings?.allowedPhoneDetails ?? NO_PHONE_DETAILS,
    allowedPhoneSummary: formatAllowedPhoneSummary(
      allowedPhones.length,
      allowAnyone
    ),
    allowedPhones,
    allowedPhonesOpen,
    allowUnpairedGroupMembers,
    awaitingQr: linking.awaitingQr,
    canSave: linking.canSave,
    configured,
    connected,
    copied,
    formError,
    isLoading,
    linkError,
    linkedNumber: settings?.phoneNumberMasked ?? null,
    linkingAfterScan: linking.linkingAfterScan,
    linkOwner: worker?.linkOwner ?? null,
    loadError,
    onAllowedPhonesChange: setAllowedPhones,
    onAllowedPhonesOpenChange: setAllowedPhonesOpen,
    onAllowAnyoneChange: handleAllowAnyoneChange,
    onAllowUnpairedGroupMembersChange: handleAllowUnpairedGroupMembersChange,
    onCopyPairingCode: () => {
      void copyPairingCode();
    },
    onError: setFormError,
    onManageAllowedPhones: () => setAllowedPhonesOpen(true),
    onReconnect: handleReconnect,
    onRegeneratePairingCode: handleRegeneratePairingCode,
    onRequireGroupMentionChange: handleRequireGroupMentionChange,
    onSave: handleSave,
    onSavedAllowedPhones: () => {
      toast("Allowed numbers saved.");
      setFormError(null);
    },
    onSingleMessageRepliesChange: handleSingleMessageRepliesChange,
    paired,
    pairingCode,
    profileId,
    qrCode,
    reconnectPending: reconnectMutation.isPending,
    regeneratePending: regenerateMutation.isPending,
    requireGroupMention,
    running,
    savePending: saveMutation.isPending || startWorkerMutation.isPending,
    showQr: linking.showQr,
    showReconnect: linking.showReconnect,
    singleMessageReplies,
    statusLine: resolveWhatsAppStatusLine(formError, loadError),
    worker,
  };
}
