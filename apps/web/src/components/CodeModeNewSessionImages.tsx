import { MAX_ATTACHMENTS_PER_MESSAGE } from "@nakama/core/message-content";
import { cn } from "@nakama/ui/utils";
import { Cancel01Icon } from "hugeicons-react";
import type { Dispatch, SetStateAction } from "react";
import type { FileUIPart } from "@/lib/ai-ui-types";
import { composerHitTargetClass } from "@/lib/chat-stream";
import { createClientId } from "@/lib/client-id";
import { prepareChatUploadFiles } from "@/lib/compress-image";
import { readFileAsDataUrl } from "@/lib/read-file-as-data-url";

/** A pasted image, with the id its thumbnail uses for remove. */
export type PastedImage = FileUIPart & { id: string };

/** The images in the box, as data URLs the chat page can send. */
export function PastedImages({
  files,
  onRemove,
}: {
  files: PastedImage[];
  onRemove: (id: string) => void;
}) {
  if (files.length === 0) {
    return null;
  }

  return (
    <div className="flex flex-wrap gap-2">
      {files.map((file) => (
        <div
          className="relative size-[4.5rem] shrink-0 overflow-hidden rounded-lg bg-muted outline outline-1 outline-black/10 dark:outline-white/10"
          key={file.id}
        >
          <img
            alt={file.filename ?? "Pasted image"}
            className="size-full object-cover"
            src={file.url}
          />
          <button
            aria-label={`Remove ${file.filename ?? "image"}`}
            className={cn(
              composerHitTargetClass,
              "absolute top-1 right-1 flex size-7 items-center justify-center rounded-full border border-border/60 bg-background/90 text-foreground shadow-sm backdrop-blur-sm hover:bg-background"
            )}
            onClick={() => onRemove(file.id)}
            type="button"
          >
            <Cancel01Icon aria-hidden className="size-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}

/** Image files from a clipboard event. Text pastes return an empty list. */
export function pastedImageFiles(event: {
  clipboardData: { items: DataTransferItemList };
}): File[] {
  const images: File[] = [];

  for (const item of event.clipboardData.items) {
    const file = item.kind === "file" ? item.getAsFile() : null;

    if (file?.type.startsWith("image/")) {
      images.push(file);
    }
  }

  return images;
}

/** Reads pasted images into data URLs, under the per-message limit. */
export async function addPastedImages({
  files,
  images,
  onChange,
  onError,
}: {
  files: PastedImage[];
  images: File[];
  onChange: Dispatch<SetStateAction<PastedImage[]>>;
  onError: (message: string | null) => void;
}): Promise<void> {
  const room = MAX_ATTACHMENTS_PER_MESSAGE - files.length;

  if (room <= 0) {
    onError(`At most ${MAX_ATTACHMENTS_PER_MESSAGE} images per task.`);

    return;
  }

  const kept = images.slice(0, room);

  onError(
    kept.length < images.length
      ? `At most ${MAX_ATTACHMENTS_PER_MESSAGE} images per task.`
      : null
  );

  try {
    const prepared = await prepareChatUploadFiles(kept);

    const parts: PastedImage[] = await Promise.all(
      prepared.map(async (file) => ({
        filename: file.name,
        id: createClientId(),
        mediaType: file.type,
        type: "file" as const,
        url: await readFileAsDataUrl(file),
      }))
    );

    onChange((current) => [...current, ...parts]);
  } catch (error) {
    onError(
      error instanceof Error ? error.message : "Could not read the image."
    );
  }
}
