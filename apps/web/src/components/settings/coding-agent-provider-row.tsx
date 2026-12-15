import type { CodingAgentProviderSummary } from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { Checkbox } from "@nakama/ui/checkbox";
import { TableCell, TableRow } from "@nakama/ui/table";
import { toast } from "@nakama/ui/toast";
import { Delete02Icon, Settings02Icon } from "hugeicons-react";
import { useState } from "react";
import { ProviderLogo } from "@/components/coding-agent-logos";
import { useUpdateCodingAgentProviderMutation } from "@/hooks/use-app-queries";
import { formatError } from "@/lib/client";
import { ProviderConnectedBadge } from "./provider-instance-card";
import { ProviderManageModelsDialog } from "./provider-instance-dialogs";
import { providerModelCountLabel } from "./provider-instance-labels";

/** A coding agent in the providers table. Manage picks the models the agent picker shows. */
export function CodingAgentProviderRow({
  busy,
  onRemove,
  provider,
}: {
  busy: boolean;
  onRemove: () => Promise<void>;
  provider: CodingAgentProviderSummary;
}) {
  const [manageOpen, setManageOpen] = useState(false);
  const [draft, setDraft] = useState<ReadonlySet<string>>(new Set());
  const [dialogError, setDialogError] = useState<string | null>(null);
  const updateMutation = useUpdateCodingAgentProviderMutation();

  const dirty =
    draft.size !== provider.enabledModelIds.length ||
    provider.enabledModelIds.some((id) => !draft.has(id));

  return (
    <TableRow>
      <TableCell className="max-w-64">
        <div className="flex min-w-0 items-center gap-2.5">
          <ProviderLogo label={provider.label} type="acp" />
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
          onClick={() => {
            setDraft(new Set(provider.enabledModelIds));
            setDialogError(null);
            setManageOpen(true);
          }}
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
        <ProviderManageModelsDialog
          busy={updateMutation.isPending}
          dialogError={dialogError}
          dirty={dirty}
          onOpenChange={setManageOpen}
          onSave={() => {
            setDialogError(null);
            updateMutation.mutate(
              { agent: provider.agent, enabledModelIds: [...draft] },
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
          title={`${provider.label} models`}
        >
          <ul className="max-h-80 divide-y divide-border overflow-y-auto rounded-lg border border-border">
            {provider.models.map((model) => (
              <li key={model.id}>
                <label className="flex cursor-pointer items-center gap-3 px-3 py-2.5 text-sm">
                  <Checkbox
                    checked={draft.has(model.id)}
                    disabled={updateMutation.isPending}
                    onCheckedChange={(checked) =>
                      setDraft((current) => {
                        const next = new Set(current);

                        if (checked) {
                          next.add(model.id);
                        } else {
                          next.delete(model.id);
                        }

                        return next;
                      })
                    }
                  />
                  <span className="min-w-0 flex-1 truncate text-foreground">
                    {model.name}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </ProviderManageModelsDialog>
      </TableCell>
    </TableRow>
  );
}
