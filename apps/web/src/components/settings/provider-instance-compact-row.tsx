import type { ProviderInstanceSummary } from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@nakama/ui/dropdown-menu";
import { MoreHorizontalIcon } from "hugeicons-react";
import { useEffect, useRef } from "react";
import {
  providerAuthLabel,
  providerKeyActionLabel,
  providerModelCountLabel,
  useProviderCheck,
} from "@/components/settings/provider-instance-labels";
import type { useProviderInstanceCard } from "@/components/settings/use-provider-instance-card";

/** The dot colour and the text before the model count in a compact row. */
function compactProviderState(
  check: ReturnType<typeof useProviderCheck>,
  connected: boolean,
  detail: string
) {
  if (check.warning) {
    const soft = check.status === "error" || check.status === "unreachable";

    return {
      dot: soft ? "bg-amber-500" : "bg-destructive",
      text: check.warning,
      tone: soft ? "text-amber-700 dark:text-amber-300" : "text-destructive",
    };
  }

  if (connected || check.status === "ok") {
    return {
      dot: "bg-emerald-500",
      text: detail,
      tone: "text-muted-foreground",
    };
  }

  return {
    dot: "bg-destructive",
    text: "Not connected",
    tone: "text-muted-foreground",
  };
}

/** One line per provider, with its actions in a menu. */
export function ProviderInstanceCompactRow({
  instance,
  card,
  canManage,
  isDefault,
  autoFocus,
  onMakeDefault,
}: {
  instance: ProviderInstanceSummary;
  card: ReturnType<typeof useProviderInstanceCard>;
  canManage: boolean;
  isDefault: boolean;
  autoFocus: boolean;
  onMakeDefault?: () => void;
}) {
  // A provider just added takes focus, so a keyboard user lands on it.
  const rowRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (autoFocus) {
      rowRef.current?.focus();
    }
  }, [autoFocus]);

  const connected =
    instance.hasApiKey || instance.secretSource === "environment";

  const check = useProviderCheck(instance, connected || card.isCompatibleLike);

  const state = compactProviderState(
    check,
    connected,
    instance.baseUrl?.trim() || providerAuthLabel(card, instance)
  );

  const fromEnvironment = instance.secretSource === "environment";

  return (
    <div
      className="flex h-11 items-center gap-2.5 px-3 outline-none focus-visible:bg-muted"
      ref={rowRef}
      tabIndex={-1}
    >
      <span
        aria-hidden
        className={`size-2 shrink-0 rounded-full ${state.dot}`}
      />
      <span className="truncate font-medium text-[13px] text-foreground">
        {instance.label}
      </span>
      {isDefault ? (
        <span className="shrink-0 rounded-md border border-border px-1.5 text-muted-foreground text-xs">
          Default
        </span>
      ) : null}
      <span
        className={`min-w-0 flex-1 truncate text-xs ${state.tone}`}
        title={instance.baseUrl ?? undefined}
      >
        {state.text} · {providerModelCountLabel(instance.modelCount)}
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              aria-label={`${instance.label} actions`}
              className="text-muted-foreground hover:text-foreground"
              disabled={card.busy}
              size="icon-sm"
              type="button"
              variant="ghost"
            />
          }
        >
          <MoreHorizontalIcon aria-hidden className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {card.isCompatibleLike || canManage ? (
            <DropdownMenuItem
              onClick={card.isCompatibleLike ? card.openEdit : card.openManage}
            >
              Manage
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem
            disabled={fromEnvironment}
            onClick={() => card.setReplaceKeyOpen(true)}
          >
            {fromEnvironment
              ? `Key from ${instance.secretEnvName}`
              : providerKeyActionLabel(card, instance.hasApiKey)}
          </DropdownMenuItem>
          {onMakeDefault && !isDefault ? (
            <DropdownMenuItem onClick={onMakeDefault}>
              Make default
            </DropdownMenuItem>
          ) : null}
          {check.warning ? (
            <DropdownMenuItem
              disabled={check.checking}
              onClick={() => void check.checkAgain()}
            >
              Check again
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem
            onClick={() => card.setDeleteOpen(true)}
            variant="destructive"
          >
            Remove
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
