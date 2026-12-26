import {
  CODING_AGENT_LABELS,
  type CodingAgentId,
  type CodingAgentProviderSummary,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@nakama/ui/dropdown-menu";
import { Spinner } from "@nakama/ui/spinner";
import { TableCell, TableRow } from "@nakama/ui/table";
import { toast } from "@nakama/ui/toast";
import {
  Delete02Icon,
  MoreHorizontalIcon,
  Settings02Icon,
} from "hugeicons-react";
import { useState } from "react";
import {
  useRefreshCodingAgentProviderMutation,
  useUpdateCodingAgentProviderMutation,
} from "@/hooks/use-app-queries";
import { formatError } from "@/lib/client";
import {
  type CodingAgentModelChoice,
  CodingAgentModelPicker,
} from "./coding-agent-models";
import { ProviderConnectedBadge } from "./provider-instance-card";
import { ProviderManageModelsDialog } from "./provider-instance-dialogs";
import { providerModelCountLabel } from "./provider-instance-labels";

/** The unsaved choice after a refresh, without what the agent no longer offers. */
function choiceAfterRefresh(
  choice: CodingAgentModelChoice,
  refreshed: CodingAgentProviderSummary
): CodingAgentModelChoice {
  const enabledModelIds = choice.enabledModelIds.filter((id) =>
    refreshed.models.some((model) => model.id === id)
  );

  return {
    enabledModelIds:
      enabledModelIds.length > 0 ? enabledModelIds : refreshed.enabledModelIds,
    modelEfforts: Object.fromEntries(
      refreshed.models.flatMap((model) => {
        const effort = [
          choice.modelEfforts[model.id],
          refreshed.modelEfforts[model.id],
        ].find((id) => model.efforts.some((entry) => entry.id === id));

        return effort ? [[model.id, effort]] : [];
      })
    ),
  };
}

/** Hold the place of coding agents until the server has saved them. */
export function AddingCodingAgentRows({
  agents,
  compact,
}: {
  agents: CodingAgentId[];
  compact: boolean;
}) {
  return (
    <>
      {agents.map((agent) => (
        <AddingCodingAgentRow
          compact={compact}
          key={agent}
          label={CODING_AGENT_LABELS[agent]}
        />
      ))}
    </>
  );
}

function AddingCodingAgentRow({
  compact,
  label,
}: {
  compact: boolean;
  label: string;
}) {
  const status = (
    <span
      className="flex items-center gap-2 text-muted-foreground text-xs"
      role="status"
    >
      <Spinner />
      Adding…
    </span>
  );

  if (compact) {
    return (
      <div className="flex h-11 items-center gap-2.5 px-3">
        <span className="truncate font-medium text-[13px] text-foreground">
          {label}
        </span>
        {status}
      </div>
    );
  }

  return (
    <TableRow>
      <TableCell className="max-w-64">
        <p className="truncate font-medium text-foreground">{label}</p>
        <p className="text-muted-foreground text-xs">Coding agent</p>
      </TableCell>
      <TableCell className="whitespace-nowrap text-muted-foreground">
        Host login
      </TableCell>
      <TableCell />
      <TableCell>{status}</TableCell>
      <TableCell />
    </TableRow>
  );
}

/**
 * A coding agent in the providers table, or on one line with its actions in a
 * menu (`compact`). Manage picks the models the agent picker shows.
 */
export function CodingAgentProviderRow({
  busy,
  compact = false,
  onRemove,
  provider,
}: {
  busy: boolean;
  compact?: boolean;
  onRemove: () => Promise<void>;
  provider: CodingAgentProviderSummary;
}) {
  const [manageOpen, setManageOpen] = useState(false);

  const [draft, setDraft] = useState<CodingAgentModelChoice>({
    enabledModelIds: provider.enabledModelIds,
    modelEfforts: provider.modelEfforts,
  });

  const [dialogError, setDialogError] = useState<string | null>(null);
  const updateMutation = useUpdateCodingAgentProviderMutation();
  const refreshMutation = useRefreshCodingAgentProviderMutation();
  const dialogBusy = updateMutation.isPending || refreshMutation.isPending;

  const dirty =
    draft.enabledModelIds.join("\u0000") !==
      provider.enabledModelIds.join("\u0000") ||
    JSON.stringify(draft.modelEfforts) !==
      JSON.stringify(provider.modelEfforts);

  const openManage = () => {
    setDraft({
      enabledModelIds: provider.enabledModelIds,
      modelEfforts: provider.modelEfforts,
    });
    setDialogError(null);
    setManageOpen(true);
  };

  const refreshModels = () => {
    setDialogError(null);
    refreshMutation.mutate(provider.agent, {
      onError: (error) => setDialogError(formatError(error)),
      onSuccess: (refreshed) =>
        setDraft((current) => choiceAfterRefresh(current, refreshed)),
    });
  };

  const manageDialog = (
    <ProviderManageModelsDialog
      busy={dialogBusy}
      dialogError={dialogError}
      dirty={dirty}
      onOpenChange={setManageOpen}
      onSave={() => {
        setDialogError(null);
        updateMutation.mutate(
          { agent: provider.agent, ...draft },
          {
            onError: (error) => setDialogError(formatError(error)),
            onSuccess: () => {
              setManageOpen(false);
              toast("Models updated.");
            },
          }
        );
      }}
      open={manageOpen}
      saveSummary={`${draft.enabledModelIds.length} of ${provider.models.length} models on`}
      title={provider.label}
    >
      <CodingAgentModelPicker
        agentLabel={provider.label}
        disabled={dialogBusy}
        loadingEfforts={provider.loadingModels}
        models={provider.models}
        onChange={setDraft}
        onRefresh={refreshModels}
        refreshing={refreshMutation.isPending}
        value={draft}
      />
    </ProviderManageModelsDialog>
  );

  if (compact) {
    return (
      <div className="flex h-11 items-center gap-2.5 px-3">
        <span
          aria-hidden
          className="size-2 shrink-0 rounded-full bg-emerald-500"
        />
        <span className="truncate font-medium text-[13px] text-foreground">
          {provider.label}
        </span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground text-xs">
          Host login ·{" "}
          {providerModelCountLabel(provider.enabledModelIds.length)}
        </span>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                aria-label={`${provider.label} actions`}
                className="text-muted-foreground hover:text-foreground"
                disabled={busy}
                size="icon-sm"
                type="button"
                variant="ghost"
              />
            }
          >
            <MoreHorizontalIcon aria-hidden className="size-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={openManage}>Manage</DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => void onRemove()}
              variant="destructive"
            >
              Remove
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {manageDialog}
      </div>
    );
  }

  return (
    <TableRow>
      <TableCell className="max-w-64">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="min-w-0">
            <p className="truncate font-medium text-foreground">
              {provider.label}
            </p>
            <p className="text-muted-foreground text-xs">Coding agent</p>
          </div>
        </div>
      </TableCell>
      <TableCell className="whitespace-nowrap text-muted-foreground">
        Host login
      </TableCell>
      <TableCell className="whitespace-nowrap">
        {providerModelCountLabel(provider.enabledModelIds.length)}
      </TableCell>
      <TableCell>
        <ProviderConnectedBadge ok />
      </TableCell>
      <TableCell className="whitespace-nowrap py-1.5 pr-2 text-right">
        <Button
          aria-label={`Manage ${provider.label}`}
          className="text-muted-foreground hover:text-foreground"
          onClick={openManage}
          size="icon"
          title={`Manage ${provider.label}`}
          type="button"
          variant="ghost"
        >
          <Settings02Icon aria-hidden className="size-4" />
        </Button>
        <Button
          aria-label={`Remove ${provider.label}`}
          className="text-destructive hover:text-destructive"
          disabled={busy}
          onClick={() => void onRemove()}
          size="icon"
          title={`Remove ${provider.label}`}
          type="button"
          variant="ghost"
        >
          <Delete02Icon aria-hidden className="size-4" />
        </Button>
        {manageDialog}
      </TableCell>
    </TableRow>
  );
}
