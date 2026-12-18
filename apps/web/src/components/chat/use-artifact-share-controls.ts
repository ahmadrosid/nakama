import { toast } from "@nakama/ui/toast";
import { useEffect, useReducer, useState } from "react";
import { useAuth } from "@/context/use-auth";
import {
  useArtifactShareStatusQuery,
  usePublishArtifactShareMutation,
  useRevokeArtifactShareMutation,
} from "@/hooks/use-resource-mutations";
import {
  clearStoredArtifactShare,
  readStoredArtifactShare,
  writeStoredArtifactShare,
} from "@/lib/artifact-share-storage";
import { formatError } from "@/lib/client";

export type PublishIntent = "publish" | "refresh" | "view" | "recover";

/** The link a publish returned, and why it only works in this browser. */
type PublishedShareLink = { url: string | null; warning: string | null };

export function useArtifactShareControls({
  profileId,
  artifactPath,
}: {
  profileId: string;
  artifactPath: string;
}) {
  const { activeOrg, user } = useAuth();
  const userId = user?.id ?? "";
  const orgId = activeOrg?.id ?? "";
  const [copied, setCopied] = useState(false);

  const [, refreshStoredShare] = useReducer(
    (revision: number) => revision + 1,
    0
  );

  const [publishDialogOpen, setPublishDialogOpen] = useState(false);
  const [publishIntent, setPublishIntent] = useState<PublishIntent>("publish");
  const [publishedUrl, setPublishedUrl] = useState<string | null>(null);
  const [publishWarning, setPublishWarning] = useState<string | null>(null);

  useEffect(() => {
    setCopied(false);
    setPublishDialogOpen(false);
    setPublishedUrl(null);
    setPublishWarning(null);
  }, [orgId, userId]);

  const statusQuery = useArtifactShareStatusQuery(
    profileId,
    artifactPath,
    orgId
  );

  const publishMutation = usePublishArtifactShareMutation();
  const revokeMutation = useRevokeArtifactShareMutation();

  const stored =
    orgId && userId
      ? readStoredArtifactShare({ artifactPath, orgId, profileId, userId })
      : null;

  const shareUrl = stored?.shareUrl ?? null;
  const isShared = Boolean(statusQuery.data?.active || shareUrl);
  const publishDialogSucceeded = publishedUrl !== null;

  const busy =
    publishMutation.isPending ||
    revokeMutation.isPending ||
    statusQuery.isLoading;

  useEffect(() => {
    if (!copied) {
      return;
    }

    const timer = window.setTimeout(() => setCopied(false), 2000);

    return () => window.clearTimeout(timer);
  }, [copied]);

  function openPublishDialog(
    intent: Exclude<PublishIntent, "view" | "recover">
  ) {
    setPublishIntent(intent);
    setPublishedUrl(null);
    setPublishWarning(null);
    setPublishDialogOpen(true);
  }

  function openViewShareDialog() {
    if (shareUrl) {
      setPublishIntent("view");
      setPublishedUrl(shareUrl);
      setPublishWarning(null);
      setPublishDialogOpen(true);

      return;
    }

    if (isShared) {
      setPublishIntent("recover");
      setPublishedUrl(null);
      setPublishWarning(null);
      setPublishDialogOpen(true);

      return;
    }

    toast("Publish this artifact to create a share link.");
  }

  function openRefreshFromDialog() {
    setPublishIntent("refresh");
    setPublishedUrl(null);
    setPublishWarning(null);
  }

  function handleShareClick() {
    if (isShared) {
      openViewShareDialog();

      return;
    }

    openPublishDialog("publish");
  }

  async function handleRevokeFromDialog() {
    await handleRevoke();
    closePublishDialog();
  }

  function closePublishDialog() {
    setPublishDialogOpen(false);
    setPublishedUrl(null);
    setPublishWarning(null);
  }

  async function copyLink(url: string) {
    await navigator.clipboard.writeText(url);
    setCopied(true);
    toast("Share link copied");
  }

  function persistShareUrl(shareId: string, url: string) {
    writeStoredArtifactShare({
      artifactPath,
      orgId,
      profileId,
      shareId,
      shareUrl: url,
      userId,
    });
    refreshStoredShare();
  }

  /** Saves the link a publish returned; null when it returned none. */
  function persistPublishedUrl(result: {
    id: string;
    sharePath?: string | null;
    shareUrl?: string | null;
    webPublicUrlConfigured?: boolean;
  }): PublishedShareLink {
    if (result.shareUrl) {
      persistShareUrl(result.id, result.shareUrl);

      return { url: result.shareUrl, warning: null };
    }

    if (!result.webPublicUrlConfigured && result.sharePath) {
      const url = `${window.location.origin}${result.sharePath}`;

      persistShareUrl(result.id, url);

      return {
        url,
        warning: "Set Web Public URL in Settings for external sharing.",
      };
    }

    return { url: null, warning: null };
  }

  async function confirmPublish() {
    if (!orgId) {
      return;
    }

    try {
      const result = await publishMutation.mutateAsync({
        path: artifactPath,
        profileId,
      });

      const published = persistPublishedUrl(result);
      const warning = published.warning;
      let nextUrl = published.url;

      if (!nextUrl && result.refreshed && shareUrl) {
        nextUrl = shareUrl;
      }

      if (nextUrl) {
        setPublishedUrl(nextUrl);
        setPublishWarning(warning);

        return;
      }

      closePublishDialog();
      toast(
        result.refreshed ? "Shared snapshot updated" : "Artifact published"
      );
    } catch (error) {
      toast(formatError(error));
    }
  }

  async function handleCopyExisting() {
    if (shareUrl) {
      await copyLink(shareUrl);

      return;
    }

    if (isShared) {
      openViewShareDialog();

      return;
    }

    toast("Publish this artifact to create a share link.");
  }

  async function handleRotateLink() {
    const shareId = statusQuery.data?.id ?? stored?.shareId;

    if (!(orgId && shareId)) {
      return;
    }

    try {
      const { revoked } = await revokeMutation.mutateAsync({
        path: artifactPath,
        profileId,
        shareId,
      });

      clearStoredArtifactShare({ artifactPath, orgId, profileId, userId });
      refreshStoredShare();

      if (!revoked) {
        closePublishDialog();
        toast("This share link was already revoked. Open sharing again.");

        return;
      }

      const result = await publishMutation.mutateAsync({
        path: artifactPath,
        profileId,
      });

      const { url: nextUrl, warning } = persistPublishedUrl(result);

      if (nextUrl) {
        setPublishIntent("view");
        setPublishedUrl(nextUrl);
        setPublishWarning(warning);

        return;
      }

      closePublishDialog();
      toast("Share link changed. Open sharing again.");
    } catch (error) {
      toast(formatError(error));
    }
  }

  async function handleRevoke() {
    const shareId = statusQuery.data?.id ?? stored?.shareId;

    if (!(orgId && shareId)) {
      return;
    }

    const { revoked } = await revokeMutation.mutateAsync({
      path: artifactPath,
      profileId,
      shareId,
    });

    clearStoredArtifactShare({ artifactPath, orgId, profileId, userId });
    refreshStoredShare();
    toast(
      revoked ? "Share link revoked" : "This share link was already revoked."
    );
  }

  return {
    busy,
    closePublishDialog,
    confirmPublish,
    copied,
    copyLink,
    handleCopyExisting,
    handleRevoke,
    handleRevokeFromDialog,
    handleRotateLink,
    handleShareClick,
    isShared,
    openPublishDialog,
    openRefreshFromDialog,
    openViewShareDialog,
    orgId,
    publishDialogOpen,
    publishDialogSucceeded,
    publishedUrl,
    publishIntent,
    publishMutation,
    publishWarning,
    revokeMutation,
  };
}

export type ArtifactShareControlsState = ReturnType<
  typeof useArtifactShareControls
>;
