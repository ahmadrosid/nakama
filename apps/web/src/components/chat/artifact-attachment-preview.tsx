import { Button } from "@nakama/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@nakama/ui/tooltip";
import { cn } from "@nakama/ui/utils";
import {
  Csv02Icon,
  File01Icon,
  Globe02Icon,
  Image01Icon,
  Video01Icon,
  ViewIcon,
  Xls02Icon,
} from "hugeicons-react";
import { useState } from "react";
import { useArtifactAttachmentPreviewPanel } from "@/components/chat/use-artifact-attachment-preview-panel";
import { useAuthenticatedImagePreview } from "@/components/chat/use-artifact-preview-content";
import { useCodeArtifactSessionId } from "@/context/chat-attachment-panel-context-shared";
import { isXlsxFile } from "@/lib/artifact-spreadsheet";
import type { ChatArtifactRef } from "@/lib/chat-artifacts";
import { formatBytes } from "@/lib/knowledge-base-files";

interface ArtifactAttachmentPreviewProps {
  artifact: ChatArtifactRef;
  className?: string;
  id: string;
  profileId: string;
  /** `overlay` makes the containing file card the preview target. */
  variant?: "chip" | "icon" | "overlay";
}

export function ArtifactAttachmentPreview({
  profileId,
  id,
  artifact,
  className,
  variant = "chip",
}: ArtifactAttachmentPreviewProps) {
  const ownerProfileId = artifact.ownerProfileId ?? profileId;
  const codeSessionId = useCodeArtifactSessionId(artifact.ownerProfileId);

  const { isImage, isVideo, openPanel } = useArtifactAttachmentPreviewPanel({
    artifact,
    id,
    // Preview, download, share and save all go through this id.
    profileId: ownerProfileId,
  });

  // An image file shows the image itself; only the chip variant does.
  const showImage = isImage && variant === "chip";

  const image = useAuthenticatedImagePreview(
    showImage ? ownerProfileId : null,
    showImage ? artifact.path : null,
    codeSessionId
  );

  if (variant === "overlay") {
    return (
      <button
        aria-label={`View ${artifact.filename}`}
        className={cn(
          "absolute inset-0 cursor-pointer rounded-[inherit] focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset",
          className
        )}
        onClick={openPanel}
        type="button"
      />
    );
  }

  if (variant === "icon") {
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              aria-label="View"
              className={className}
              onClick={openPanel}
              size="icon-sm"
              title="View"
              type="button"
              variant="outline"
            >
              <ViewIcon aria-hidden className="size-3.5" />
            </Button>
          }
        />
        <TooltipContent side="top" sideOffset={8}>
          View
        </TooltipContent>
      </Tooltip>
    );
  }

  return (
    <FilePreviewCard
      artifact={artifact}
      className={className}
      // A failed load falls back to the file chip.
      imageUrl={showImage && !image.error ? (image.url ?? "") : null}
      isImage={isImage}
      isVideo={isVideo}
      onOpen={openPanel}
    />
  );
}

const SHEET_ICON_COLOR = "text-emerald-700 dark:text-emerald-300";

/** The icon and icon color that stand for one file. */
function fileCardKind(
  artifact: ChatArtifactRef,
  isImage: boolean,
  isVideo: boolean
) {
  const extension = artifact.filename.split(".").pop()?.toLowerCase() ?? "";

  if (extension === "csv") {
    return { Icon: Csv02Icon, iconColor: SHEET_ICON_COLOR, sheet: true };
  }

  if (extension === "tsv" || isXlsxFile(artifact.filename, artifact.mimeType)) {
    return { Icon: Xls02Icon, iconColor: SHEET_ICON_COLOR, sheet: true };
  }

  if (!(isImage || isVideo) && ["htm", "html"].includes(extension)) {
    return { Icon: Globe02Icon, iconColor: "text-sky-500", sheet: false };
  }

  return {
    Icon: isImage ? Image01Icon : isVideo ? Video01Icon : File01Icon,
    iconColor: "text-muted-foreground",
    sheet: false,
  };
}

/** A long name is cut before its last letters, so the file type stays visible. */
function FileName({ filename }: { filename: string }) {
  const nameEnd = filename.match(/.{0,6}(\.\w{1,8})?$/u)?.[0] ?? "";
  const nameStart = filename.slice(0, filename.length - nameEnd.length);

  return (
    <span
      className="flex min-w-0 whitespace-pre font-medium text-13 text-foreground"
      title={filename}
    >
      <span className="overflow-hidden text-ellipsis">{nameStart}</span>
      <span className="shrink-0">{nameEnd}</span>
    </span>
  );
}

/** A file the agent sent: a chip that opens it, or the image on its own. */
export function FilePreviewCard({
  artifact,
  className,
  imageUrl = null,
  isImage,
  isVideo,
  onOpen,
}: {
  artifact: ChatArtifactRef;
  className?: string;
  /** Shows the image in place of the chip; "" while it loads. */
  imageUrl?: string | null;
  isImage: boolean;
  isVideo: boolean;
  onOpen: () => void;
}) {
  const { filename } = artifact;

  if (imageUrl != null) {
    return (
      <button
        aria-label={`View ${filename}`}
        className={cn(
          // The border keeps a white screenshot visible on a white page.
          "flex max-w-[min(100%,22.5rem)] cursor-pointer overflow-hidden rounded-2xl border border-border bg-muted outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
          // As wide as the image, so a narrow or small image gets no side bars.
          // While it loads, hold a 16:9 slot (an agent-browser screenshot is
          // 1280x720), so the reply does not jump on load.
          imageUrl ? "w-fit" : "aspect-video w-full",
          className
        )}
        onClick={onOpen}
        type="button"
      >
        {imageUrl ? (
          <img
            alt={filename}
            className="block max-h-96 w-auto max-w-full object-contain"
            src={imageUrl}
          />
        ) : null}
      </button>
    );
  }

  const { Icon, iconColor } = fileCardKind(artifact, isImage, isVideo);

  return (
    <button
      aria-label={`Open ${filename}`}
      className={cn(
        "flex h-10 w-fit max-w-full cursor-pointer items-center gap-2 rounded-full bg-muted pr-4 pl-3.5 text-left outline-none transition-colors hover:bg-foreground/10 focus-visible:ring-3 focus-visible:ring-ring/50",
        className
      )}
      onClick={onOpen}
      type="button"
    >
      <Icon aria-hidden className={cn("size-4 shrink-0", iconColor)} />
      <FileName filename={filename} />
      {artifact.sizeBytes > 0 ? (
        <span className="shrink-0 text-13 text-muted-foreground">
          {formatBytes(artifact.sizeBytes)}
        </span>
      ) : null}
    </button>
  );
}

/** A small chip that opens a file the user sent. An image shows itself. */
export function CompactFileCard({
  artifact,
  className,
  imageUrl,
  isImage,
  isVideo,
  onOpen,
}: {
  artifact: ChatArtifactRef;
  className?: string;
  imageUrl?: string;
  isImage: boolean;
  isVideo: boolean;
  onOpen: () => void;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  const { Icon, iconColor, sheet } = fileCardKind(artifact, isImage, isVideo);
  const { filename } = artifact;
  const thumbnail = isImage && imageUrl && imageUrl !== failedUrl;

  return (
    <button
      aria-label={`Preview ${filename}`}
      className={cn(
        "flex min-w-0 items-center rounded-xl border border-border bg-background text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring dark:bg-secondary",
        thumbnail
          ? "size-16 shrink-0 overflow-hidden"
          : "h-10 max-w-68.75 gap-2 pr-3 pl-1 hover:bg-muted/50",
        className
      )}
      onClick={onOpen}
      type="button"
    >
      {thumbnail ? (
        <img
          alt=""
          className="size-full object-cover"
          onError={() => setFailedUrl(imageUrl)}
          src={imageUrl}
        />
      ) : (
        <>
          <span
            className={cn(
              "flex size-8 shrink-0 items-center justify-center rounded-lg",
              sheet
                ? "bg-emerald-50 dark:bg-emerald-950"
                : "bg-muted dark:bg-foreground/10",
              iconColor
            )}
          >
            <Icon aria-hidden className="size-4" />
          </span>
          <FileName filename={filename} />
        </>
      )}
    </button>
  );
}
