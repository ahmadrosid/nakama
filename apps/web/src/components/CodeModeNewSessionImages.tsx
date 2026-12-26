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
    <div className="flex flex-wrap gap-x-1.5 gap-y-2.5 pt-1">
      {files.map((file) => (
        <div className="relative size-11 shrink-0" key={file.id}>
          <img
            alt={file.filename ?? "Pasted image"}
            className="size-full rounded-md border border-border bg-muted object-cover"
            src={file.url}
          />
          <button
            aria-label={`Remove ${file.filename ?? "image"}`}
            className={cn(
              composerHitTargetClass,
              "absolute -top-1.5 -right-1.5 flex size-4 items-center after:size-6 justify-center rounded-full bg-foreground text-background ring-2 ring-card hover:bg-foreground/80"
            )}
            onClick={() => onRemove(file.id)}
            type="button"
          >
            <Cancel01Icon aria-hidden className="size-2.5" strokeWidth={2.5} />
          </button>
        </div>
      ))}
    </div>
  );
}
