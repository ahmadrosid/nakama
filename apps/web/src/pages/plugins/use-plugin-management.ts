import type {
  OrgPluginDetail,
  PluginContributionChangePreview,
  PluginPackagePreviewResponse,
  PluginPackageRequest,
  PluginReleaseSummary,
} from "@nakama/core/contract";
import { useRef, useState } from "react";
import {
  useDeleteRetainedPluginData,
  useDisableOrgPlugin,
  useEnableOrgPlugin,
  useExportPluginRelease,
  useInstallOfficialPlugin,
  useInstallOrgPlugin,
  useInstallPluginPackage,
  useOfficialPlugins,
  useOrgPlugins,
  usePluginReleases,
  usePluginUpdates,
  usePluginUsage,
  usePreviewOrgPluginUpdate,
  usePreviewPluginPackage,
  useReinstallOfficialPlugin,
  useRemovePluginRelease,
  useUninstallOrgPlugin,
  useUnplugPlugin,
  useUpdateOrgPlugin,
} from "@/hooks/use-plugins";
import { client, formatError } from "@/lib/client";
import { downloadBlob } from "@/lib/download-blob";

export const PLUGIN_DESCRIPTIONS = new Map([
  ["supermemory", "Save and search agent memories."],
  ["workflows", "Automate tasks with your agents."],
]);

export type PluginDialog =
  | { type: "package-entry" }
  | {
      type: "official-install";
      pluginId: string;
      name: string;
      description: string;
      memory?: { availableMib?: number; enough: boolean; requiredMib: number };
    }
  | {
      /** Set when approving a newer version of a plugin this org already runs. */
      plugin?: OrgPluginDetail;
      source: PluginPackageRequest;
      preview: PluginPackagePreviewResponse;
      type: "package";
    }
  | { plugin: OrgPluginDetail; type: "install" }
  | { plugin: OrgPluginDetail; type: "enable" }
  | { plugin: OrgPluginDetail; type: "disable" }
  | {
      plugin: OrgPluginDetail;
      preview: PluginContributionChangePreview;
      targetVersion: string;
      type: "update";
    }
  | { plugin: OrgPluginDetail; type: "uninstall" }
  | { plugin: OrgPluginDetail; type: "purge" }
  | { pluginId: string; type: "remove-release"; version: string }
  | { pluginId: string; type: "remove-plugin"; versions: string[] }
  | { pluginId: string; type: "force-delete"; versions: string[] };

export function usePluginCatalog(canInstallPackages: boolean) {
  const { data: plugins = [], isLoading, error } = useOrgPlugins();
  const releasesQuery = usePluginReleases(canInstallPackages);
  const officialQuery = useOfficialPlugins();
  const official = officialQuery.data?.plugins ?? [];
  const updates = usePluginUpdates(canInstallPackages).data?.updates ?? [];

  const releases = canInstallPackages
    ? (releasesQuery.data?.releases ?? [])
    : [];

  const pluginIds = [
    ...new Set([
      ...plugins.map((plugin) => plugin.pluginId),
      ...official.map((plugin) => plugin.id),
      ...releases.map((release) => release.pluginId),
    ]),
  ];

  return {
    catalogLoading: officialQuery.isLoading || releasesQuery.isLoading,
    error:
      error ??
      officialQuery.error ??
      (canInstallPackages ? releasesQuery.error : null),
    isLoading,
    official,
    pluginIds,
    plugins,
    releases,
    updates,
  };
}

const atRevision = ({ pluginId, revision }: OrgPluginDetail) => ({
  expectedRevision: revision,
  pluginId,
});

export function usePluginManagement(
  canInstallPackages: boolean,
  orgId: string
) {
  const installOfficial = useInstallOfficialPlugin();
  const previewPackage = usePreviewPluginPackage();
  const installPackage = useInstallPluginPackage();
  const removeRelease = useRemovePluginRelease();
  const exportRelease = useExportPluginRelease();
  const installOrg = useInstallOrgPlugin();
  const enableOrg = useEnableOrgPlugin();
  const disableOrg = useDisableOrgPlugin();
  const previewUpdate = usePreviewOrgPluginUpdate();
  const updateOrg = useUpdateOrgPlugin();
  const uninstallOrg = useUninstallOrgPlugin();
  const purgeData = useDeleteRetainedPluginData();
  const unplug = useUnplugPlugin();
  const reinstallOfficial = useReinstallOfficialPlugin();
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const [dialog, setDialog] = useState<PluginDialog | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [accessDialog, setAccessDialog] = useState<{
    orgId: string;
    plugin: OrgPluginDetail;
  } | null>(null);

  const busy = [
    previewPackage,
    installPackage,
    removeRelease,
    exportRelease,
    installOrg,
    enableOrg,
    disableOrg,
    previewUpdate,
    updateOrg,
    uninstallOrg,
    purgeData,
    unplug,
    reinstallOfficial,
    installOfficial,
  ].some((mutation) => mutation.isPending);

  function rememberFocus(target: EventTarget | null) {
    if (target instanceof HTMLElement) {
      restoreFocusRef.current = target;
    }
  }

  function closeDialog() {
    setDialog(null);
    setAccessDialog(null);
    setActionError(null);
    queueMicrotask(() => restoreFocusRef.current?.focus());
  }

  async function previewNpmPackage(
    source: PluginPackageRequest,
    plugin?: OrgPluginDetail
  ) {
    if (!canInstallPackages) {
      return;
    }

    setActionError(null);

    try {
      const preview = await previewPackage.mutateAsync(source);
      setDialog({ plugin, preview, source, type: "package" });
    } catch (err) {
      setActionError(formatError(err));
    }
  }

  async function handleUpdate(plugin: OrgPluginDetail, targetVersion: string) {
    setActionError(null);

    try {
      const preview = await previewUpdate.mutateAsync({
        pluginId: plugin.pluginId,
        targetVersion,
      });

      setDialog({ plugin, preview, targetVersion, type: "update" });
    } catch (err) {
      setActionError(formatError(err));
    }
  }

  async function handleExport(pluginId: string, version: string) {
    setActionError(null);

    try {
      const { data, filename } = await exportRelease.mutateAsync({
        pluginId,
        version,
      });

      downloadBlob(filename, data);
    } catch (err) {
      setActionError(formatError(err));
    }
  }

  async function confirmDialog() {
    if (!dialog || dialog.type === "package-entry") {
      return;
    }

    setActionError(null);

    try {
      if (dialog.type === "official-install") {
        await installOfficial.mutateAsync(dialog.pluginId);
      } else if (dialog.type === "package") {
        await installPackage.mutateAsync({
          expectedDigest: dialog.preview.digest,
          expectedIntegrity: dialog.preview.integrity,
          ...dialog.source,
        });

        if (dialog.plugin) {
          await handleUpdate(dialog.plugin, dialog.source.version);

          return;
        }
      } else if (dialog.type === "install") {
        await installOrg.mutateAsync({ pluginId: dialog.plugin.pluginId });
      } else if (dialog.type === "enable") {
        await enableOrg.mutateAsync(atRevision(dialog.plugin));
      } else if (dialog.type === "disable") {
        await disableOrg.mutateAsync(atRevision(dialog.plugin));
      } else if (dialog.type === "update") {
        let plugin = dialog.plugin;
        const wasEnabled = plugin.lifecycleState === "enabled";

        if (wasEnabled) {
          // The server only swaps releases on a disabled plugin.
          plugin = await disableOrg.mutateAsync(atRevision(plugin));
          setDialog({ ...dialog, plugin });
        }

        plugin = await updateOrg.mutateAsync({
          pluginId: plugin.pluginId,
          request: {
            expectedRevision: plugin.revision,
            targetVersion: dialog.targetVersion,
          },
        });

        if (wasEnabled) {
          await enableOrg.mutateAsync(atRevision(plugin));
        }
      } else if (dialog.type === "uninstall") {
        let plugin = dialog.plugin;

        if (plugin.lifecycleState === "enabled") {
          plugin = await disableOrg.mutateAsync(atRevision(plugin));
          setDialog({ plugin, type: "uninstall" });
        }

        await uninstallOrg.mutateAsync(atRevision(plugin));
      } else if (dialog.type === "purge") {
        await purgeData.mutateAsync({
          confirm: true,
          expectedRevision: dialog.plugin.revision,
          orgId,
          pluginId: dialog.plugin.pluginId,
        });
      } else if (
        dialog.type === "force-delete" ||
        dialog.type === "remove-plugin"
      ) {
        if (dialog.type === "force-delete") {
          const usage = await client.getPluginUsage(dialog.pluginId);

          await Promise.all(
            usage.orgs.map((org) =>
              unplug.mutateAsync({ org, pluginId: dialog.pluginId })
            )
          );
        }

        await Promise.all(
          dialog.versions.map((version) =>
            removeRelease.mutateAsync({ pluginId: dialog.pluginId, version })
          )
        );
      } else {
        await removeRelease.mutateAsync({
          pluginId: dialog.pluginId,
          version: dialog.version,
        });
      }

      closeDialog();
    } catch (err) {
      setActionError(formatError(err));
    }
  }

  return {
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
  };
}

/** Built-in (official catalog), agent drafts (local releases), then the rest. */
export function groupPluginIds(
  pluginIds: string[],
  official: Array<{ id: string }>,
  releases: PluginReleaseSummary[]
) {
  const builtIn = new Set(official.map((item) => item.id));

  const createdBySuperNakama = new Set(
    releases.flatMap((item) =>
      item.source === "local" || item.source === "agent" ? [item.pluginId] : []
    )
  );

  const groups = [
    {
      ids: pluginIds.filter((id) => builtIn.has(id)),
      title: "Built-in",
    },
    {
      ids: pluginIds.filter(
        (id) => !builtIn.has(id) && createdBySuperNakama.has(id)
      ),
      title: "Created by you",
    },
    {
      ids: pluginIds.filter(
        (id) => !(builtIn.has(id) || createdBySuperNakama.has(id))
      ),
      title: "From other sources",
    },
  ];

  return groups.filter((group) => group.ids.length > 0);
}

export function pluginMatchesQuery(
  pluginId: string,
  needle: string,
  catalog: {
    official: Array<{ description: string; id: string; name: string }>;
    plugins: OrgPluginDetail[];
    releases: PluginReleaseSummary[];
  }
) {
  if (!needle) {
    return true;
  }

  const plugin = catalog.plugins.find((item) => item.pluginId === pluginId);
  const official = catalog.official.find((item) => item.id === pluginId);
  const release = catalog.releases.find((item) => item.pluginId === pluginId);

  return [
    pluginId,
    plugin?.name,
    plugin?.description,
    official?.name,
    official?.description,
    release?.manifest.name,
    release?.manifest.description,
    PLUGIN_DESCRIPTIONS.get(pluginId),
  ].some((text) => text?.toLowerCase().includes(needle));
}

/** Organizations that still hold the plugin a delete dialog would remove. */
export function useRemovalBlockers(dialog: PluginDialog | null) {
  const pluginId = dialog?.type === "remove-plugin" ? dialog.pluginId : null;
  const usage = usePluginUsage(pluginId);
  const orgs = usage.data?.orgs ?? [];

  return {
    blocked: Boolean(pluginId) && (usage.isPending || orgs.length > 0),
    inUse: pluginId && orgs.length > 0 ? { orgs, pluginId } : null,
  };
}

/** Each dialog's title and confirm button. */
const DIALOG_LABELS = {
  disable: ["Turn off this plugin?", "Turn off"],
  enable: ["Turn on this plugin?", "Turn on"],
  "force-delete": ["Force delete this plugin?", "Force delete"],
  install: ["Add to your organization?", "Add"],
  "official-install": ["Add this plugin?", "Add"],
  package: ["Install this plugin?", "Install"],
  "package-entry": ["Install from npm package", "Remove"],
  purge: ["Delete saved data?", "Delete saved data"],
  "remove-plugin": ["Delete this plugin?", "Delete"],
  "remove-release": ["Remove this version?", "Remove"],
  uninstall: ["Remove this plugin?", "Remove"],
  update: ["Update this plugin?", "Update"],
} satisfies Record<PluginDialog["type"], [title: string, confirm: string]>;

export function dialogTitle(dialog: PluginDialog | null): string {
  if (dialog?.type === "official-install") {
    return `Add ${dialog.name}?`;
  }

  return dialog ? DIALOG_LABELS[dialog.type][0] : "Plugin";
}

export function confirmLabel(dialog: PluginDialog | null): string {
  return dialog ? DIALOG_LABELS[dialog.type][1] : "Confirm";
}
