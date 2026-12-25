import { cn } from "@nakama/ui/utils";
import { Cancel01Icon } from "hugeicons-react";
import type { PastedImage } from "@/components/CodeModeNewSessionModel";
import { composerHitTargetClass } from "@/lib/chat-stream";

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
