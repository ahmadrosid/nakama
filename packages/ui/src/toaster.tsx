import { AlertCircleIcon, CheckmarkCircle01Icon } from "hugeicons-react";
import { useToasts } from "./toast";
import { cn } from "./utils";

export function Toaster() {
  const toasts = useToasts();

  return (
    <div
      aria-live="polite"
      aria-relevant="additions"
      className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-full max-w-sm flex-col gap-2"
    >
      {toasts.map((item) => (
        <div
          className={cn(
            "pointer-events-auto flex items-start gap-3 rounded-lg border border-border bg-card px-4 py-3 shadow-lg",
            "fade-in-0 slide-in-from-bottom-2 animate-in"
          )}
          key={item.id}
          role="status"
        >
          {item.kind === "error" ? (
            <AlertCircleIcon
              aria-hidden="true"
              className="mt-0.5 size-5 shrink-0 text-destructive"
            />
          ) : (
            <CheckmarkCircle01Icon
              aria-hidden="true"
              className="mt-0.5 size-5 shrink-0 text-emerald-400"
            />
          )}
          <p className="flex-1 text-foreground text-sm">{item.message}</p>
          {item.action ? (
            <button
              className="font-medium text-foreground text-sm underline underline-offset-2"
              onClick={item.action.onClick}
              type="button"
            >
              {item.action.label}
            </button>
          ) : null}
        </div>
      ))}
    </div>
  );
}
