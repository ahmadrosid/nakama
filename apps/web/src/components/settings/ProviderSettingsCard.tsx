import {
  CODING_AGENT_LABELS,
  type CodingAgentId,
  type CodingAgentProviderSummary,
  type ListCodingAgentProvidersResponse,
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
  TableHead,
  TableHeader,
  TableRow,
} from "@nakama/ui/table";
import { toast } from "@nakama/ui/toast";
import { Add01Icon, Alert02Icon } from "hugeicons-react";
import { useState } from "react";
import {
  ProviderSetupForm,
  ProviderSetupFormBody,
} from "@/components/ProviderSetupForm";
import { useAuth } from "@/context/use-auth";
import {
  useAddingCodingAgents,
  useCodingAgentModels,
  useCodingAgentProvidersQuery,
  useCreateCodingAgentProviderMutation,
  useDeleteCodingAgentProviderMutation,
  useDeleteProviderMutation,
  useFailedCodingAgentAdds,
  useModelsQuery,
  useProvidersQuery,
  useUpdateProviderMutation,
  useWarmCodingAgents,
} from "@/hooks/use-app-queries";
import { useProviderSetupForm } from "@/hooks/use-provider-setup-form";
import { client, formatError } from "@/lib/client";
import type { SelectedProvider } from "@/lib/models";
import {
  type CodingAgentModelChoice,
  CodingAgentModelsField,
} from "./coding-agent-models";
import {
  AddingCodingAgentRows,
  CodingAgentProviderRow,
} from "./coding-agent-provider-row";
import { ProviderInstanceCard } from "./provider-instance-card";

const NO_CODING_AGENTS: ListCodingAgentProvidersResponse = {
  installedAgents: [],
  providers: [],
};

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
  const { user } = useAuth();
  const isPlatformAdmin = user?.isPlatformAdmin === true;

  // A new key after each close gives the next Add a fresh form.
  const [addFormKey, setAddFormKey] = useState(0);
  const [addedProviderId, setAddedProviderId] = useState<string | null>(null);

  const {
    data: providersResponse,
    isLoading: providersLoading,
    refetch: refetchProviders,
  } = useProvidersQuery();

  const providers = providersResponse?.providers ?? [];

  const {
    data: catalogResponse,
    isLoading: catalogLoading,
    error: catalogQueryError,
    refetch: refetchModels,
  } = useModelsQuery({
    enabled: providers.length > 0,
  });

  const { data: agentCatalog, isLoading: codingAgentsLoading } =
    useCodingAgentProvidersQuery({ enabled: isPlatformAdmin });

  const { installedAgents, providers: codingAgents } =
    (isPlatformAdmin && agentCatalog) || NO_CODING_AGENTS;

  const updateProviderMutation = useUpdateProviderMutation();
  const deleteProviderMutation = useDeleteProviderMutation();
  const deleteCodingAgentMutation = useDeleteCodingAgentProviderMutation();

  const catalog = catalogResponse?.models ?? [];
  const addedAgents = new Set(codingAgents.map((provider) => provider.agent));

  const addingAgents = useAddingCodingAgents().filter(
    (agent) => !addedAgents.has(agent)
  );

  const takenAgents = new Set([...addedAgents, ...addingAgents]);
  const isConfigured = providers.length + takenAgents.size > 0;

  const catalogError = catalogQueryError
    ? formatError(catalogQueryError)
    : null;

  const failedAdds = [...useFailedCodingAgentAdds()].filter(
    ([agent]) => !addedAgents.has(agent)
  );

  const displayErrors = new Set(
    [
      formError ?? catalogError,
      ...failedAdds.map(([, error]) => formatError(error)),
    ].filter((error) => error !== null)
  );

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

  const savedAgentRows = codingAgents.map((provider) => (
    <CodingAgentProviderRow
      busy={deleteCodingAgentMutation.isPending}
      compact={compact}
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

  // A server without the agent's CLI (a cloud install) does not offer it.
  const availableAgents = installedAgents.filter(
    (agent) => !takenAgents.has(agent)
  );

  const addButton = (
    <AddProviderButton
      compact={compact}
      onClick={() => setAddOpen(true)}
      warmAgents={availableAgents.length > 0}
    />
  );

  const codingAgentRows = (
    <>
      {savedAgentRows}
      <AddingCodingAgentRows agents={addingAgents} compact={compact} />
    </>
  );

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
            {addButton}
          </div>
          <div className="divide-y divide-border rounded-lg border border-border dark:divide-border/40 dark:border-border/40 dark:bg-sidebar">
            {isConfigured ? (
              <>
                {rows}
                {codingAgentRows}
              </>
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
            {addButton}
          </div>
          <Table
            aria-labelledby="providers-heading"
            className="min-w-xl dark:bg-sidebar"
          >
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

      {[...displayErrors].map((error) => (
        <p className="text-destructive text-sm" key={error} role="alert">
          {error}
        </p>
      ))}

      <AddProviderDialog
        codingAgents={
          isPlatformAdmin
            ? {
                available: availableAgents,
                // The toast shows on any page; this one lists the reason.
                onAddFailed: (agent) =>
                  toast(`${CODING_AGENT_LABELS[agent]} was not added.`),
                onAdded: (provider) => {
                  toast(`${provider.label} added.`);
                  onFormError(null);
                },
              }
            : undefined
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

/** The pointer comes a moment before the click: a head start for the agents. */
function AddProviderButton({
  compact,
  onClick,
  warmAgents,
}: {
  compact: boolean;
  onClick: () => void;
  warmAgents: boolean;
}) {
  const [hovered, setHovered] = useState(false);
  useWarmCodingAgents(hovered && warmAgents);

  return (
    <Button
      aria-label="Add provider"
      onClick={onClick}
      onPointerEnter={() => setHovered(true)}
      size="sm"
      type="button"
      variant={compact ? "ghost" : "outline"}
    >
      <Add01Icon
        aria-hidden
        className={compact ? "size-3.5" : "mr-1.5 size-4"}
      />
      {compact ? "Add" : "Add provider"}
    </Button>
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
    /** The dialog is closed by then. */
    onAddFailed: (agent: CodingAgentId) => void;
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
  const codingAgentModels = useCodingAgentModels(codingAgent);
  useWarmCodingAgents(open && Boolean(codingAgents?.available.length));

  // Null until the admin changes a tick: the agent's newest models until then.
  const [pickedModels, setPickedModels] =
    useState<CodingAgentModelChoice | null>(null);

  const listedModels = codingAgentModels.data?.models ?? [];

  // The full list can come after a tick. It has the efforts, and it lacks the
  // models that the agent refuses.
  const modelChoice: CodingAgentModelChoice = {
    enabledModelIds: (
      pickedModels?.enabledModelIds ??
      codingAgentModels.data?.enabledModelIds ??
      []
    ).filter((id) => listedModels.some((model) => model.id === id)),
    modelEfforts: {
      ...codingAgentModels.data?.modelEfforts,
      ...pickedModels?.modelEfforts,
    },
  };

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
                  error: codingAgentError,
                  fields: codingAgent ? (
                    <CodingAgentModelsField
                      agentLabel={CODING_AGENT_LABELS[codingAgent]}
                      error={
                        codingAgentModels.error
                          ? formatError(codingAgentModels.error)
                          : null
                      }
                      loading={!codingAgentModels.data}
                      loadingEfforts={codingAgentModels.loadingEfforts}
                      models={listedModels}
                      onChange={setPickedModels}
                      value={modelChoice}
                    />
                  ) : null,
                  summary: codingAgentModels.data
                    ? `${modelChoice.enabledModelIds.length} of ${listedModels.length} models on`
                    : null,
                  onSelect: (agent) => {
                    setCodingAgent(agent);
                    setPickedModels(null);
                    setCodingAgentError(null);
                  },
                  onSubmit: async () => {
                    // An agent that did not start shows its error in the form.
                    if (
                      !codingAgent ||
                      (codingAgentModels.error && !codingAgentModels.data)
                    ) {
                      return;
                    }

                    if (
                      pickedModels &&
                      modelChoice.enabledModelIds.length === 0
                    ) {
                      setCodingAgentError("Turn on at least one model.");

                      return;
                    }

                    // The agent can take seconds to start, so the providers
                    // list shows the wait. With no tick changed, the server
                    // turns on the defaults, from the full list.
                    onOpenChange(false);

                    try {
                      codingAgents.onAdded(
                        await createCodingAgentMutation.mutateAsync(
                          pickedModels
                            ? { agent: codingAgent, ...modelChoice }
                            : { agent: codingAgent }
                        )
                      );
                    } catch {
                      // useFailedCodingAgentAdds has the reason.
                      codingAgents.onAddFailed(codingAgent);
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
