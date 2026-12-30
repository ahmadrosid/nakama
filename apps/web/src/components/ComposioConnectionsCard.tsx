import type {
  ProfileSummary,
  UpdateProfileComposioToolkitsRequest,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import {
  ConfirmDialog,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@nakama/ui/dialog";
import { Input } from "@nakama/ui/input";
import { useQueries } from "@tanstack/react-query";
import { ArrowRight01Icon, Search01Icon } from "hugeicons-react";
import { type ReactNode, useDeferredValue, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ComposioCustomAuthSteps } from "@/components/ComposioToolkitLogo";
import {
  type ComposioToolkitListProps,
  ComposioToolkitRowList,
  ComposioToolkitTile,
} from "@/components/ComposioToolkitRows";
import { IntegrationsTabs } from "@/components/IntegrationsTabs";
import { IntegrationCardShell } from "@/components/integration-settings.shared";
import { useAuth } from "@/context/use-auth";
import { useProfilesQuery } from "@/hooks/use-app-queries";
import {
  needsComposioCustomAuth,
  profileComposioToolkitsQueryOptions,
  useComposioSettings,
  useComposioToolkits,
  useConnectComposioToolkit,
  useDisableComposioToolkit,
  useDisconnectComposioToolkit,
  useEnableComposioToolkit,
  useSyncComposioToolkit,
  useUpdateProfileComposioToolkitsMutation,
} from "@/hooks/use-composio";
import { formatError } from "@/lib/client";
import {
  addableToolkitRows,
  buildToolkitRows,
  inUseToolkitRows,
  searchToolkitRows,
  type ToolkitRowModel,
} from "@/lib/composio-toolkit-rows";
import { canAdministerAgent, hasOrgPermission } from "@/lib/org-roles";

const EMPTY_PROFILES: ProfileSummary[] = [];

/** Keeps the Plugins tab reachable while Composio is loading, failing, or unset. */
function WithIntegrationsTabs({ children }: { children: ReactNode }) {
  return (
    <div className="space-y-10">
      <IntegrationsTabs>{null}</IntegrationsTabs>
      {children}
    </div>
  );
}

function ComposioToolkitList({
  assignedProfileIdsByToolkit,
  data,
  ...handlers
}: ComposioToolkitListProps) {
  const { busy, isOrgAdmin, onEnable } = handlers;
  const [search, setSearch] = useState("");
  const [showAllApps, setShowAllApps] = useState(false);
  const deferredSearch = useDeferredValue(search);

  const query = deferredSearch.trim().toLowerCase();
  const isSearching = query.length > 0;

  const rows = useMemo(() => buildToolkitRows(data), [data]);

  const enabledCount = rows.filter(
    (row) => row.orgToolkit?.status === "enabled"
  ).length;

  const connectedCount = rows.filter(
    (row) => row.userConnection?.status === "connected"
  ).length;

  const searchRows = useMemo(
    () => (isSearching ? searchToolkitRows({ isOrgAdmin, query, rows }) : []),
    [isOrgAdmin, isSearching, query, rows]
  );

  const inUseRows = useMemo(() => inUseToolkitRows(rows), [rows]);

  const addRows = useMemo(
    () => (isOrgAdmin ? addableToolkitRows(rows, showAllApps) : []),
    [rows, isOrgAdmin, showAllApps]
  );

  return (
    <div className="space-y-10">
      <IntegrationsTabs>
        <div className="relative w-full">
          <Search01Icon
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            aria-label="Search apps"
            className="pl-9"
            onChange={(event) => setSearch(event.target.value)}
            placeholder={
              isOrgAdmin
                ? `Search ${data.catalog.length} apps`
                : "Search enabled apps"
            }
            type="search"
            value={search}
          />
        </div>
      </IntegrationsTabs>

      {isSearching ? (
        <section className="space-y-3">
          <h2 className="font-medium text-sm tabular-nums">
            {searchRows.length} match{searchRows.length === 1 ? "" : "es"}
          </h2>
          {searchRows.length > 0 ? (
            <ComposioToolkitRowList
              assignedProfileIdsByToolkit={assignedProfileIdsByToolkit}
              handlers={handlers}
              rows={searchRows}
            />
          ) : (
            <p className="text-muted-foreground text-sm">
              No apps match &ldquo;{search.trim()}&rdquo;.
            </p>
          )}
        </section>
      ) : (
        <>
          <section className="space-y-3">
            <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
              <h2 className="font-medium text-base">In use</h2>
              <p className="text-muted-foreground text-sm tabular-nums">
                {enabledCount} enabled · {connectedCount} connected by you
              </p>
            </div>
            {inUseRows.length > 0 ? (
              <ComposioToolkitRowList
                assignedProfileIdsByToolkit={assignedProfileIdsByToolkit}
                handlers={handlers}
                rows={inUseRows}
              />
            ) : (
              <p className="rounded-xl border border-border border-dashed px-4 py-8 text-center text-muted-foreground text-sm">
                {isOrgAdmin
                  ? "No apps enabled yet."
                  : "No apps are enabled for your org yet. Ask an org admin to enable one."}
              </p>
            )}
          </section>

          {isOrgAdmin ? (
            <ComposioAddSection
              addRows={addRows}
              busy={busy}
              catalogSize={data.catalog.length}
              onEnable={onEnable}
              onToggleShowAll={() => setShowAllApps((current) => !current)}
              showAllApps={showAllApps}
            />
          ) : null}
        </>
      )}
    </div>
  );
}

function ComposioAddSection({
  addRows,
  busy,
  catalogSize,
  onEnable,
  onToggleShowAll,
  showAllApps,
}: {
  addRows: ToolkitRowModel[];
  busy: ComposioToolkitListProps["busy"];
  catalogSize: number;
  onEnable: ComposioToolkitListProps["onEnable"];
  onToggleShowAll: () => void;
  showAllApps: boolean;
}) {
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-medium text-base">Add an app</h2>
        <Button
          className="h-auto p-0"
          onClick={() => onToggleShowAll()}
          type="button"
          variant="link"
        >
          {showAllApps ? "Show popular apps" : `Show all ${catalogSize} apps`}
          <ArrowRight01Icon aria-hidden className="size-4" />
        </Button>
      </div>
      {catalogSize === 0 ? (
        <p className="text-muted-foreground text-sm">
          No toolkits available yet.
        </p>
      ) : (
        <div className="grid gap-x-10 sm:grid-cols-2">
          {addRows.map((row) => (
            <ComposioToolkitTile
              busy={busy}
              catalog={row.catalog}
              key={row.catalog.slug}
              onEnable={onEnable}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function ComposioConnectionsSkeleton({
  bordered = false,
}: {
  bordered?: boolean;
}) {
  return (
    <IntegrationCardShell
      bordered={bordered}
      busyLabel="Loading Composio toolkits"
    >
      <div className="space-y-3 border-border border-b px-4 py-3">
        <div className="space-y-2">
          <div className="skeleton-shimmer h-4 w-28 rounded" />
          <div className="skeleton-shimmer h-3 w-full max-w-sm rounded" />
        </div>
        <div className="skeleton-shimmer h-9 w-full rounded-md" />
        <div className="skeleton-shimmer h-3 w-48 rounded" />
      </div>

      <div className="divide-y divide-border">
        {Array.from({ length: 4 }).map((_, index) => (
          <div className="flex items-center gap-3 px-4 py-2.5" key={index}>
            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex items-center gap-2">
                <div className="skeleton-shimmer h-4 w-24 rounded" />
                <div className="skeleton-shimmer h-3 w-16 rounded" />
              </div>
              <div className="flex gap-1.5">
                <div className="skeleton-shimmer h-5 w-24 rounded-full" />
                <div className="skeleton-shimmer h-5 w-20 rounded-full" />
              </div>
            </div>
            <div className="skeleton-shimmer h-8 w-20 shrink-0 rounded-md" />
          </div>
        ))}
      </div>
    </IntegrationCardShell>
  );
}

function nextProfileToolkitAssignments(
  current: NonNullable<UpdateProfileComposioToolkitsRequest["assignments"]>,
  toolkitId: string,
  assigned: boolean
): UpdateProfileComposioToolkitsRequest["assignments"] {
  const next: UpdateProfileComposioToolkitsRequest["assignments"] = [];

  for (const entry of current) {
    if (!assigned && entry.toolkitId === toolkitId) {
      continue;
    }

    next.push({
      allowedActions: entry.allowedActions,
      toolkitId: entry.toolkitId,
    });
  }

  if (assigned) {
    next.push({ allowedActions: null, toolkitId });
  }

  return next;
}

function useComposioConnectionsState() {
  const { activeOrg } = useAuth();
  const isOrgAdmin = hasOrgPermission(activeOrg, "integrations.manage");
  const canConnect = hasOrgPermission(activeOrg, "connections.manage");
  const { data: settings } = useComposioSettings();
  const toolkitsQuery = useComposioToolkits();
  const connectMutation = useConnectComposioToolkit();
  const enableMutation = useEnableComposioToolkit();
  const assignMutation = useUpdateProfileComposioToolkitsMutation();
  const profilesQuery = useProfilesQuery();

  const profiles = useMemo(
    () =>
      isOrgAdmin
        ? (profilesQuery.data?.filter((profile) =>
            canAdministerAgent(profile, activeOrg)
          ) ?? EMPTY_PROFILES)
        : EMPTY_PROFILES,
    [activeOrg, isOrgAdmin, profilesQuery.data]
  );

  const assignmentQueries = useQueries({
    queries: profiles.map((profile) =>
      profileComposioToolkitsQueryOptions(profile.id)
    ),
  });

  const assignedProfileIdsByToolkit = useMemo(() => {
    const map = new Map<string, string[]>();

    profiles.forEach((profile, index) => {
      for (const assignment of assignmentQueries[index]?.data?.assignments ??
        []) {
        map.set(assignment.toolkitId, [
          ...(map.get(assignment.toolkitId) ?? []),
          profile.id,
        ]);
      }
    });

    return map;
  }, [profiles, assignmentQueries]);

  const toggleProfileAssignment = (
    profileId: string,
    toolkitId: string,
    assigned: boolean
  ) => {
    const index = profiles.findIndex((profile) => profile.id === profileId);
    const current = assignmentQueries[index]?.data?.assignments ?? [];
    assignMutation.mutate({
      assignments: nextProfileToolkitAssignments(current, toolkitId, assigned),
      profileId,
    });
  };

  const disableMutation = useDisableComposioToolkit();
  const disconnectMutation = useDisconnectComposioToolkit();
  const syncMutation = useSyncComposioToolkit();

  const busy =
    assignMutation.isPending ||
    connectMutation.isPending ||
    enableMutation.isPending ||
    disableMutation.isPending ||
    disconnectMutation.isPending ||
    syncMutation.isPending;

  return {
    assignedProfileIdsByToolkit,
    busy,
    canConnect,
    connectMutation,
    disableMutation,
    disconnectMutation,
    enableMutation,
    // Only a full admin reaches the Composio key.
    isFullAdmin: activeOrg?.role === "admin",
    isOrgAdmin,
    profiles,
    settings,
    syncMutation,
    toggleProfileAssignment,
    toolkitsQuery,
  };
}

function ComposioNotConfiguredState({
  bordered,
  embedded,
  isOrgAdmin,
}: {
  bordered: boolean;
  embedded: boolean;
  isOrgAdmin: boolean;
}) {
  return (
    <IntegrationCardShell bordered={bordered} embedded={embedded}>
      <div className="space-y-2 p-4 text-muted-foreground text-sm">
        <p className="font-medium text-foreground">
          {isOrgAdmin
            ? "Save your Composio API key first"
            : "Composio is not configured on this server"}
        </p>
        {isOrgAdmin ? (
          <p>
            Save it in{" "}
            <Link
              className="text-foreground underline underline-offset-3"
              to="/settings/preferences#composio"
            >
              Settings
            </Link>
            , then enable toolkits here.
          </p>
        ) : (
          <p>Ask a platform admin to save the Composio API key.</p>
        )}
      </div>
    </IntegrationCardShell>
  );
}

function ComposioCatalogErrorState({
  bordered,
  catalogError,
  embedded,
  isOrgAdmin,
}: {
  bordered: boolean;
  catalogError: string;
  embedded: boolean;
  isOrgAdmin: boolean;
}) {
  return (
    <IntegrationCardShell bordered={bordered} embedded={embedded}>
      <div className="space-y-2 p-4 text-sm">
        <p className="font-medium text-foreground">
          Could not load Composio toolkits
        </p>
        <p className="text-destructive">{catalogError}</p>
        {isOrgAdmin ? null : (
          <p className="text-muted-foreground">
            Ask a platform admin to check the project API key.
          </p>
        )}
      </div>
    </IntegrationCardShell>
  );
}

function ComposioConnectionsReady({
  bordered,
  embedded,
  state,
}: {
  bordered: boolean;
  embedded: boolean;
  state: ReturnType<typeof useComposioConnectionsState>;
}) {
  const [disconnectTarget, setDisconnectTarget] = useState<string | null>(null);

  const [connectError, setConnectError] = useState<{
    customAuth: boolean;
    slug: string;
    message: string;
  } | null>(null);

  const needsCustomAuthConfig = connectError?.customAuth === true;

  const data = state.toolkitsQuery.data;

  const toolkitName =
    data?.catalog.find((item) => item.slug === connectError?.slug)?.name ??
    connectError?.slug;

  const configured =
    state.settings?.configured === true || data?.configured === true;

  if (!configured) {
    return (
      <WithIntegrationsTabs>
        <ComposioNotConfiguredState
          bordered={bordered}
          embedded={embedded}
          isOrgAdmin={state.isFullAdmin}
        />
      </WithIntegrationsTabs>
    );
  }

  if (!data) {
    return <WithIntegrationsTabs>{null}</WithIntegrationsTabs>;
  }

  if (data.catalogError) {
    return (
      <WithIntegrationsTabs>
        <ComposioCatalogErrorState
          bordered={bordered}
          catalogError={data.catalogError}
          embedded={embedded}
          isOrgAdmin={state.isFullAdmin}
        />
      </WithIntegrationsTabs>
    );
  }

  return (
    <>
      <ComposioToolkitList
        assignedProfileIdsByToolkit={state.assignedProfileIdsByToolkit}
        busy={state.busy}
        canConnect={state.canConnect}
        data={data}
        isOrgAdmin={state.isOrgAdmin}
        onConnect={(slug) =>
          state.connectMutation.mutate(slug, {
            onError: (error) =>
              setConnectError({
                customAuth: needsComposioCustomAuth(error),
                message: formatError(error),
                slug,
              }),
          })
        }
        onDisable={(slug) => state.disableMutation.mutate(slug)}
        onDisconnect={setDisconnectTarget}
        onEnable={(slug) => state.enableMutation.mutate(slug)}
        onSync={(slug) => state.syncMutation.mutate(slug)}
        onToggleProfile={state.toggleProfileAssignment}
        profiles={state.profiles}
      />
      {disconnectTarget ? (
        <ConfirmDialog
          confirmLabel="Disconnect"
          description={`Disconnect ${disconnectTarget}? You will need to reconnect to use this account again.`}
          onClose={() => setDisconnectTarget(null)}
          onConfirm={() =>
            state.disconnectMutation.mutateAsync(disconnectTarget)
          }
          title="Disconnect toolkit?"
        />
      ) : null}
      <Dialog
        onOpenChange={(open) => {
          if (!open) {
            setConnectError(null);
          }
        }}
        open={connectError !== null}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {needsCustomAuthConfig
                ? `${toolkitName} needs a custom auth config`
                : "Could not connect toolkit"}
            </DialogTitle>
          </DialogHeader>
          {needsCustomAuthConfig ? (
            <>
              <DialogDescription>
                Composio has no managed credentials for {toolkitName}.
              </DialogDescription>
              {state.isOrgAdmin ? (
                <ComposioCustomAuthSteps name={toolkitName ?? ""} />
              ) : (
                <p className="text-sm">
                  Ask an org admin to add a custom auth config for {toolkitName}{" "}
                  in Composio.
                </p>
              )}
            </>
          ) : (
            <DialogDescription>{connectError?.message}</DialogDescription>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

export function ComposioConnectionsCard({
  embedded = false,
  bordered = false,
}: {
  embedded?: boolean;
  bordered?: boolean;
}) {
  const state = useComposioConnectionsState();

  if (state.toolkitsQuery.isLoading) {
    return (
      <WithIntegrationsTabs>
        <ComposioConnectionsSkeleton bordered={bordered} />
      </WithIntegrationsTabs>
    );
  }

  if (state.toolkitsQuery.error) {
    return (
      <WithIntegrationsTabs>
        <IntegrationCardShell bordered={bordered} embedded={embedded}>
          <div className="p-4 text-destructive text-sm">
            {formatError(state.toolkitsQuery.error)}
          </div>
        </IntegrationCardShell>
      </WithIntegrationsTabs>
    );
  }

  return (
    <ComposioConnectionsReady
      bordered={bordered}
      embedded={embedded}
      state={state}
    />
  );
}
