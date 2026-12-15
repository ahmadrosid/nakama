import {
  CODING_AGENT_IDS,
  CODING_AGENT_LABELS,
  type CodingAgentId,
  type CodingAgentProviderSummary,
  type ProviderInstanceSummary,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@nakama/ui/card";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@nakama/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@nakama/ui/table";
import { toast } from "@nakama/ui/toast";
import { Add01Icon, Alert02Icon, Delete02Icon } from "hugeicons-react";
import { useState } from "react";
import { ProviderLogo } from "@/components/coding-agent-logos";
import {
  ProviderSetupForm,
  ProviderSetupFormBody,
} from "@/components/ProviderSetupForm";
import {
  useCodingAgentProvidersQuery,
  useCreateCodingAgentProviderMutation,
  useDeleteCodingAgentProviderMutation,
  useDeleteProviderMutation,
  useModelsQuery,
  useProvidersQuery,
  useUpdateProviderMutation,
} from "@/hooks/use-app-queries";
import { useProviderSetupForm } from "@/hooks/use-provider-setup-form";
import { client, formatError } from "@/lib/client";
import type { SelectedProvider } from "@/lib/models";
import {
  ProviderConnectedBadge,
  ProviderInstanceCard,
} from "./provider-instance-card";
import { providerModelCountLabel } from "./provider-instance-labels";

const NO_CODING_AGENTS: CodingAgentProviderSummary[] = [];

interface ProviderSettingsCardProps {
  addOpen: boolean;
  /** One line per provider, with its actions in a menu. */
  compact?: boolean;
  formError: string | null;
  onAddOpenChange: (open: boolean) => void;
  onFormError: (error: string | null) => void;
}

export function ProviderSettingsCard({
  addOpen,
  compact = false,
  formError,
  onAddOpenChange: setAddOpen,
  onFormError,
}: ProviderSettingsCardProps) {
  // A new key after each close gives the next Add a fresh form.
  const [addFormKey, setAddFormKey] = useState(0);
  const [addedProviderId, setAddedProviderId] = useState<string | null>(null);

  const {
    data: providersResponse,
    isLoading: providersLoading,
    refetch: refetchProviders,
  } = useProvidersQuery();

  const {
    data: catalogResponse,
    isLoading: catalogLoading,
    error: catalogQueryError,
    refetch: refetchModels,
  } = useModelsQuery({
    enabled: (providersResponse?.providers.length ?? 0) > 0,
  });

  // Only the full table lists coding agents.
  const {
    data: codingAgents = NO_CODING_AGENTS,
    isLoading: codingAgentsLoading,
  } = useCodingAgentProvidersQuery({ enabled: !compact });

  const updateProviderMutation = useUpdateProviderMutation();
  const deleteProviderMutation = useDeleteProviderMutation();
  const deleteCodingAgentMutation = useDeleteCodingAgentProviderMutation();

  const providers = providersResponse?.providers ?? [];
  const catalog = catalogResponse?.models ?? [];
  const isConfigured = providers.length > 0 || codingAgents.length > 0;

  const catalogError = catalogQueryError
    ? formatError(catalogQueryError)
    : null;

  const displayError = formError ?? catalogError;

  if (providersLoading || catalogLoading || codingAgentsLoading) {
    return <ProviderSettingsSkeleton />;
  }

  const rows = providers.map((instance) => (
    <ProviderInstanceCard
      autoFocus={instance.id === addedProviderId}
      catalog={catalog}
      compact={compact}
      instance={instance}
      isDefault={providersResponse?.defaultProviderId === instance.id}
      isSole={providers.length === 1}
      key={instance.id}
      // The server makes the first other provider the default.
      nextDefaultLabel={
        providers.find((other) => other.id !== instance.id)?.label
      }
      onDelete={async (providerId) => {
        const result = await deleteProviderMutation.mutateAsync(providerId);

        const nextDefault =
          providersResponse?.defaultProviderId === providerId
            ? providers.find((other) => other.id === result.defaultProviderId)
                ?.label
            : undefined;

        toast(
          nextDefault
            ? `Removed ${instance.label}. ${nextDefault} is now the default.`
            : `Removed ${instance.label}.`
        );
        onFormError(null);
      }}
      onError={onFormError}
      onMakeDefault={
        providers.length > 1
          ? async () => {
              try {
                await client.setDefaultProvider(instance.id);
                await refetchProviders();
                toast(`${instance.label} is now the default.`);
                onFormError(null);
              } catch (error) {
                onFormError(formatError(error));
              }
            }
          : undefined
      }
      onManage={async (providerId, action) => {
        await client.manageProviderSecret(providerId, action);
        await Promise.all([refetchProviders(), refetchModels()]);
        onFormError(null);
      }}
      onUpdate={async (providerId, request) => {
        await updateProviderMutation.mutateAsync({
          providerId,
          request,
        });

        // A key save says its own result.
        if (!("apiKey" in request)) {
          toast("Provider updated.");
        }

        onFormError(null);
      }}
    />
  ));

  const codingAgentRows = codingAgents.map((provider) => (
    <CodingAgentProviderRow
      busy={deleteCodingAgentMutation.isPending}
      key={provider.agent}
      onRemove={async () => {
        try {
          await deleteCodingAgentMutation.mutateAsync(provider.agent);
          toast(`Removed ${provider.label}.`);
          onFormError(null);
        } catch (error) {
          onFormError(formatError(error));
        }
      }}
      provider={provider}
    />
  ));

  const addedAgents = new Set(codingAgents.map((provider) => provider.agent));

  return (
    <>
      {compact ? (
        // Code mode: one line per provider, and Add with no provider yet.
        <section aria-labelledby="providers-heading" className="space-y-2">
          <div className="flex items-center justify-between gap-3">
            <h2
              className="font-medium text-[13px] text-muted-foreground"
              id="providers-heading"
            >
              Providers
            </h2>
            <Button
              aria-label="Add provider"
              onClick={() => setAddOpen(true)}
              size="sm"
              type="button"
              variant="ghost"
            >
              <Add01Icon aria-hidden className="size-3.5" />
              Add
            </Button>
          </div>
          <div className="divide-y divide-border rounded-lg border border-border dark:divide-border/40 dark:border-border/40 dark:bg-sidebar">
            {isConfigured ? (
              rows
            ) : (
              <p className="flex h-11 items-center px-3 text-[13px] text-muted-foreground">
                No providers
              </p>
            )}
          </div>
        </section>
      ) : isConfigured ? (
        <section aria-labelledby="providers-heading" className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <h2
              className="font-semibold text-foreground text-sm"
              id="providers-heading"
            >
              Providers
            </h2>
            <Button
              onClick={() => setAddOpen(true)}
              size="sm"
              type="button"
              variant="outline"
            >
              <Add01Icon className="mr-1.5 size-4" />
              Add provider
            </Button>
          </div>
          <Table aria-labelledby="providers-heading" className="min-w-xl">
            <TableHeader>
              <TableRow className="text-xs hover:bg-transparent">
                <TableHead>Provider</TableHead>
                <TableHead>Auth</TableHead>
                <TableHead>Models</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows}
              {codingAgentRows}
            </TableBody>
          </Table>
        </section>
      ) : (
        <Card className="w-full border-border dark:border-border/40 dark:bg-sidebar shadow-none">
          <CardHeader className="border-border dark:border-border/40 border-b px-4 py-3">
            <CardTitle className="min-w-0 font-semibold text-sm leading-snug tracking-normal">
              Connected providers
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <div className="flex items-start gap-3 border-border dark:border-border/40 border-b px-4 py-3">
              <Alert02Icon
                aria-hidden="true"
                className="mt-0.5 size-5 shrink-0 text-amber-600 dark:text-amber-200"
              />
              <div className="min-w-0 space-y-0.5">
                <p className="font-medium text-amber-900 text-sm dark:text-amber-100">
                  No provider connected
                </p>
                <p className="text-amber-800 text-xs dark:text-amber-200/90">
                  Chat is offline until you add a provider below.
                </p>
              </div>
            </div>
            <div className="px-4 py-4">
              <ProviderSetupForm
                onSuccess={() => {
                  toast("Provider added.");
                  onFormError(null);
                }}
              />
            </div>
          </CardContent>
        </Card>
      )}

      {displayError ? (
        <p className="text-destructive text-sm" role="alert">
          {displayError}
        </p>
      ) : null}

      <AddProviderDialog
        codingAgents={
          compact
            ? undefined
            : {
                available: CODING_AGENT_IDS.filter(
                  (agent) => !addedAgents.has(agent)
                ),
                onAdded: (provider) => {
                  toast(`${provider.label} added.`);
                  onFormError(null);
                },
              }
        }
        key={addFormKey}
        onAdded={(provider) => {
          setAddedProviderId(provider.id);
          toast("Provider added.");
          onFormError(null);
        }}
        onClosed={() => setAddFormKey((key) => key + 1)}
        onOpenChange={setAddOpen}
        open={addOpen}
      />
    </>
  );
}

function CodingAgentProviderRow({
  busy,
  onRemove,
  provider,
}: {
  busy: boolean;
  onRemove: () => Promise<void>;
  provider: CodingAgentProviderSummary;
}) {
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
        {providerModelCountLabel(provider.models.length)}
      </TableCell>
      <TableCell>
        <ProviderConnectedBadge ok />
      </TableCell>
      <TableCell className="whitespace-nowrap py-1.5 pr-2 text-right">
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
      </TableCell>
    </TableRow>
  );
}

function ProviderSettingsSkeleton() {
  return (
    <Card aria-hidden="true" className="w-full animate-pulse shadow-none">
      <CardContent className="space-y-5 p-4">
        <div className="space-y-2">
          <div className="h-4 w-32 rounded bg-muted" />
          <div className="h-4 w-48 rounded bg-muted" />
        </div>
        <div className="h-10 max-w-sm rounded-lg bg-muted" />
      </CardContent>
    </Card>
  );
}

export function AddProviderDialog({
  codingAgents,
  open,
  onOpenChange,
  onAdded,
  onClosed,
  provider,
}: {
  /** Set to offer the coding agents not added yet. */
  codingAgents?: {
    available: readonly CodingAgentId[];
    onAdded: (provider: CodingAgentProviderSummary) => void;
  };
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAdded: (provider: ProviderInstanceSummary) => void;
  onClosed: () => void;
  /** The provider the form opens on. */
  provider?: SelectedProvider;
}) {
  const [codingAgent, setCodingAgent] = useState<CodingAgentId | null>(null);
  const [codingAgentError, setCodingAgentError] = useState<string | null>(null);
  const createCodingAgentMutation = useCreateCodingAgentProviderMutation();

  const form = useProviderSetupForm({
    initialProvider: provider,
    onSuccess: (result) => {
      onOpenChange(false);
      onAdded(result.provider);
    },
  });

  const [confirmingDiscard, setConfirmingDiscard] = useState(false);

  // Escape and Cancel ask first when the user typed something.
  const requestClose = () => {
    if (form.dirty) {
      setConfirmingDiscard(true);

      return;
    }

    onOpenChange(false);
  };

  return (
    // A click outside never closes it.
    <Dialog
      disablePointerDismissal
      onOpenChange={(nextOpen) => {
        if (nextOpen) {
          onOpenChange(true);
        } else {
          requestClose();
        }
      }}
      onOpenChangeComplete={(nextOpen) => {
        if (!nextOpen) {
          onClosed();
        }
      }}
      open={open}
    >
      <DialogContent className="w-[min(96vw,56rem)] scroll-pb-24 grid-cols-[minmax(0,1fr)] sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>Add provider</DialogTitle>
        </DialogHeader>
        <ProviderSetupFormBody
          codingAgent={
            codingAgents
              ? {
                  busy: createCodingAgentMutation.isPending,
                  error: codingAgentError,
                  onSelect: (agent) => {
                    setCodingAgent(agent);
                    setCodingAgentError(null);
                  },
                  onSubmit: async () => {
                    if (!codingAgent) {
                      return;
                    }

                    setCodingAgentError(null);

                    try {
                      const created =
                        await createCodingAgentMutation.mutateAsync(
                          codingAgent
                        );

                      onOpenChange(false);
                      codingAgents.onAdded(created);
                    } catch (error) {
                      setCodingAgentError(formatError(error));
                    }
                  },
                  options: codingAgents.available.map((agent) => ({
                    id: agent,
                    label: CODING_AGENT_LABELS[agent],
                  })),
                  selected: codingAgent,
                }
              : undefined
          }
          discardPrompt={
            confirmingDiscard
              ? {
                  onDiscard: () => onOpenChange(false),
                  onKeep: () => setConfirmingDiscard(false),
                }
              : null
          }
          form={form}
          onCancel={requestClose}
          showHeading={false}
          submitLabel="Add provider"
        />
      </DialogContent>
    </Dialog>
  );
}
