import { cn } from "@nakama/ui/utils";
import { AlertCircleIcon, BulbIcon } from "hugeicons-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";

const TIPS = [
  "Use the Super Nakama profile to create your own agents and tools.",
  "Type / to use a skill — a quick shortcut for common tasks.",
  "Switch profiles from the composer to give the agent a different personality and tools.",
];

const TIP_INTERVAL_MS = 10_000;

export function ChatComposerNotice({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className="-mb-3 px-4">
      <div
        className={cn(
          "relative overflow-hidden rounded-t-xl border-border border-x border-t bg-card px-3 pt-1.5 pb-4.5",
          className
        )}
      >
        {children}
      </div>
    </div>
  );
}

export function ChatComposerError({ message }: { message: string }) {
  const [before, after] = message.split("Settings");

  return (
    <div
      className="mb-2 flex items-start gap-2 px-1 text-[13px] text-destructive leading-[18px]"
      role="alert"
    >
      <AlertCircleIcon aria-hidden className="mt-px size-4 shrink-0" />
      <span className="min-w-0 break-words">
        {after === undefined ? (
          message
        ) : (
          <>
            {before}
            <Link
              className="font-medium underline underline-offset-2"
              to="/settings/preferences"
            >
              Settings
            </Link>
            {after}
          </>
        )}
      </span>
    </div>
  );
}

export function ChatTips({ className }: { className?: string }) {
  const [index, setIndex] = useState(0);

  useEffect(() => {
    const id = setInterval(() => {
      setIndex((current) => (current + 1) % TIPS.length);
    }, TIP_INTERVAL_MS);

    return () => clearInterval(id);
  }, []);

  return (
    <ChatComposerNotice className={className}>
      <div className="flex items-center gap-2 text-muted-foreground text-xs">
        <BulbIcon aria-hidden className="size-3 shrink-0 text-primary/80" />
        <div className="relative min-h-4 flex-1 overflow-hidden">
          <span
            aria-live="polite"
            className="chat-tip-slide-up block truncate"
            key={index}
          >
            {TIPS[index]}
          </span>
        </div>
      </div>
    </ChatComposerNotice>
  );
}
