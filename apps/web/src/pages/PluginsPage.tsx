import { Input } from "@nakama/ui/input";
import { Search01Icon } from "hugeicons-react";
import { useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import {
  IntegrationsTabs,
  PLUGIN_ADD_PARAM,
} from "@/components/IntegrationsTabs";
import { pluginLogoSource } from "@/components/PluginLogo";
import { useAuth, useHasOrgPermission } from "@/context/use-auth";
import {
  isNewerPluginVersion,
  isPluginLifecycleBusy,
  nextPluginVersions,
  usePluginAgentAccess,
} from "@/hooks/use-plugins";
import { formatError } from "@/lib/client";
import { canManagePluginReleases } from "@/lib/navigation";
import { LocalPluginInstaller } from "@/pages/plugins/local-plugin-installer";
import { PluginAgentAccessDialog } from "@/pages/plugins/plugin-agent-access-dialog";
import { PluginConfirmDialog } from "@/pages/plugins/plugin-confirm-dialog";
import { PluginRow } from "@/pages/plugins/plugin-row";
import {
  groupPluginIds,
  pluginMatchesQuery,
  usePluginCatalog,
  usePluginManagement,
} from "@/pages/plugins/use-plugin-management";

type CatalogData = ReturnType<typeof usePluginCatalog>;

export function PluginsPage() {
  const { pluginId: selectedPluginId } = useParams<{ pluginId: string }>();
  const { user, activeOrg } = useAuth();
  const isPlatformAdmin = user?.isPlatformAdmin === true;

  const canManage = useHasOrgPermission("integrations.manage");
  const canInstallPackages = canManagePluginReleases(isPlatformAdmin);
  const orgId = activeOrg?.id ?? "";

  const {
    plugins,
    official,
    releases,
    pluginIds,
    updates,
    isLoading,
    catalogLoading,
    error: queryError,
  } = usePluginCatalog(canInstallPackages);

  const {
    accessDialog,
    actionError,
    busy,
    closeDialog,
    confirmDialog,
    dialog,
    handleExport,
    handleUpdate,
    previewNpmPackage,
    reinstallOfficial,
    rememberFocus,
    setAccessDialog,
    setActionError,
    setDialog,
  } = usePluginManagement(canInstallPackages, orgId);

  const agentAccess = usePluginAgentAccess();
  const accessData = isPlatformAdmin ? agentAccess.data : undefined;
  const [query, setQuery] = useState("");
  const [folderOpen, setFolderOpen] = useState(false);
  const canInstallHere = canInstallPackages && Boolean(orgId);

  const [searchParams, setSearchParams] = useSearchParams();
  const addSource = searchParams.get(PLUGIN_ADD_PARAM);

  // The Add menu lives in the shared tabs, so it reaches this page by URL.
  useEffect(() => {
    if (!addSource) {
      return;
    }

    if (canInstallHere && addSource === "folder") {
      setFolderOpen(true);
    }

    if (canInstallHere && addSource === "npm") {
      setActionError(null);
      setDialog({ type: "package-entry" });
    }

    setSearchParams(
      (current) => {
        current.delete(PLUGIN_ADD_PARAM);

        return current;
      },
      { replace: true }
    );
  }, [addSource, canInstallHere, setActionError, setDialog, setSearchParams]);

  if (isLoading && plugins.length === 0) {
    return <PluginEmptyState detail={Boolean(selectedPluginId)} loading />;
  }

  const errorMessage =
    actionError ?? (queryError ? formatError(queryError) : null);

  const needle = query.trim().toLowerCase();

  const visiblePluginIds = selectedPluginId
    ? pluginIds.filter((id) => id === selectedPluginId)
    : pluginIds.filter((id) =>
        pluginMatchesQuery(id, needle, { official, plugins, releases })
      );

  const renderRow = (pluginId: string) => {
    const plugin = plugins.find((item) => item.pluginId === pluginId);
    const catalog = official.find((item) => item.id === pluginId);

    const pluginReleases = releases.filter(
      (item) => item.pluginId === pluginId
    );

    const updatable =
      plugin?.installed &&
      ["enabled", "disabled"].includes(plugin.lifecycleState);

    const registryUpdate = updatable
      ? updates.find(
          (item) =>
            item.pluginId === pluginId &&
            isNewerPluginVersion(item.version, plugin)
        )
      : undefined;

    const updateVersion = updatable
      ? (nextPluginVersions(plugin)[0] ?? registryUpdate?.version)
      : undefined;

    return (
      <PluginRow
        accessCount={accessData?.counts[pluginId]}
        busy={busy || Boolean(plugin && isPluginLifecycleBusy(plugin))}
        canManage={canManage}
        canManageAgentAccess={isPlatformAdmin}
        catalogDescription={catalog?.description}
        detail={Boolean(selectedPluginId)}
        key={pluginId}
        logo={rowLogo(pluginId, plugin, catalog, pluginReleases[0])}
        name={
          plugin?.name ??
          catalog?.name ??
          pluginReleases[0]?.manifest.name ??
          pluginId
        }
        official={Boolean(catalog)}
        onAction={(type, target) => {
          rememberFocus(target);
          setActionError(null);

          if (type === "install" && catalog) {
            setDialog({
              description: catalog.description,
              memory: catalog.memory,
              name: catalog.name,
              pluginId,
              type: "official-install",
            });

            return;
          }

          if (type === "remove-plugin" || type === "force-delete") {
            setDialog({
              pluginId,
              type,
              versions: pluginReleases.map((item) => item.version),
            });

            return;
          }

          if (type === "export") {
            // The version this organization runs, or else the newest one.
            const release =
              pluginReleases.find(
                (item) => item.version === plugin?.selectedVersion
              ) ?? pluginReleases.at(-1);

            if (release) {
              void handleExport(pluginId, release.version);
            }

            return;
          }

          if (!plugin) {
            return;
          }

          if (type === "access") {
            setAccessDialog({ orgId, plugin });

            return;
          }

          if (type === "reinstall") {
            void reinstallOfficial
              .mutateAsync({
                expectedRevision: plugin.revision,
                pluginId,
              })
              .catch((err) => setActionError(formatError(err)));

            return;
          }

          if (type === "update") {
            const version = nextPluginVersions(plugin)[0];

            if (version) {
              void handleUpdate(plugin, version);
            } else if (registryUpdate) {
              // Nobody approved this version yet: review it, then update.
              void previewNpmPackage(
                {
                  packageName: registryUpdate.packageName,
                  version: registryUpdate.version,
                },
                plugin
              );
            }

            return;
          }

          setDialog({ plugin, type });
        }}
        onRemove={(release, event) => {
          rememberFocus(event.currentTarget);
          setDialog({
            pluginId,
            type: "remove-release",
            version: release.version,
          });
        }}
        plugin={plugin}
        pluginId={pluginId}
        releases={pluginReleases}
        updateVersion={canManage ? updateVersion : undefined}
      />
    );
  };

  const groups = selectedPluginId
    ? [{ ids: visiblePluginIds, title: null }]
    : groupPluginIds(visiblePluginIds, official, releases);

  return (
    <div
      className="mx-auto min-w-0 max-w-4xl space-y-10 data-[detail=true]:max-w-3xl data-[detail=true]:space-y-6"
      data-detail={Boolean(selectedPluginId)}
    >
      <PluginPageHeader
        detail={Boolean(selectedPluginId)}
        error={dialog ? null : errorMessage}
        onQueryChange={setQuery}
        query={query}
      />
      {canInstallHere ? (
        <LocalPluginInstaller
          key={orgId}
          onOpenChange={setFolderOpen}
          open={folderOpen}
          orgId={orgId}
        />
      ) : null}

      {visiblePluginIds.length === 0 ? (
        <PluginEmptyState
          detail={Boolean(selectedPluginId)}
          filtered={pluginIds.length > 0}
          loading={catalogLoading}
        />
      ) : (
        groups.map((group) => (
          <section className="space-y-3" key={group.title ?? "all"}>
            {group.title ? (
              <h2 className="font-medium text-base">{group.title}</h2>
            ) : null}
            <ul
              className="grid min-w-0 gap-x-10 data-[detail=true]:block sm:grid-cols-2"
              data-detail={Boolean(selectedPluginId)}
            >
              {group.ids.map(renderRow)}
            </ul>
          </section>
        ))
      )}

      {isPlatformAdmin && accessDialog?.orgId === orgId ? (
        <PluginAgentAccessDialog
          key={`${orgId}:${accessDialog.plugin.pluginId}`}
          onClose={closeDialog}
          plugin={accessDialog.plugin}
        />
      ) : null}
      <PluginConfirmDialog
        busy={busy}
        dialog={dialog}
        error={actionError}
        onClose={closeDialog}
        onConfirm={() => void confirmDialog()}
        onPreview={(source) => void previewNpmPackage(source)}
      />
    </div>
  );
}

/** An installed plugin's logo, or the one its catalog entry or release has. */
function rowLogo(
  pluginId: string,
  plugin: CatalogData["plugins"][number] | undefined,
  catalog: CatalogData["official"][number] | undefined,
  release: CatalogData["releases"][number] | undefined
) {
  if (plugin) {
    return { ...pluginLogoSource(plugin), icon: plugin.icon ?? catalog?.icon };
  }

  return {
    icon: catalog?.icon ?? release?.manifest.icon,
    pluginId,
    version: release?.version ?? null,
  };
}

function PluginEmptyState({
  detail,
  filtered = false,
  loading,
}: {
  detail: boolean;
  filtered?: boolean;
  loading: boolean;
}) {
  let message = detail ? "Plugin not found." : "No plugins available.";

  if (filtered && !detail) {
    message = "No plugins match.";
  }

  if (loading) {
    message = "Loading plugins…";
  }

  return (
    <p className="py-10 text-center text-muted-foreground text-sm">{message}</p>
  );
}

function PluginPageHeader({
  detail,
  error,
  onQueryChange,
  query,
}: {
  detail: boolean;
  error: string | null;
  onQueryChange(query: string): void;
  query: string;
}) {
  return (
    <div className="space-y-3">
      {detail ? (
        <Link
          className="block w-fit text-muted-foreground text-sm hover:text-foreground"
          to="/settings/plugins"
        >
          ← Back to plugins
        </Link>
      ) : (
        <IntegrationsTabs>
          <div className="relative w-full">
            <Search01Icon
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              aria-label="Search plugins"
              className="pl-9"
              onChange={(event) => onQueryChange(event.target.value)}
              placeholder="Search plugins"
              type="search"
              value={query}
            />
          </div>
        </IntegrationsTabs>
      )}
      {error ? (
        <p
          className="w-full rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive text-sm"
          role="alert"
        >
          {error}
        </p>
      ) : null}
    </div>
  );
}
