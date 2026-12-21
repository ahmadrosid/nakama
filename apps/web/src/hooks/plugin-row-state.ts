import type { OrgPluginDetail } from "@nakama/core/contract";

// A failed disable stays `disabling` with its error, and can be retried.
const failedDisable = (plugin: OrgPluginDetail) =>
  plugin.lifecycleState === "disabling" && Boolean(plugin.lastLifecycleError);

export function isPluginLifecycleBusy(plugin: OrgPluginDetail): boolean {
  return (
    !failedDisable(plugin) &&
    (plugin.pendingOperation !== null ||
      plugin.lifecycleState === "enabling" ||
      plugin.lifecycleState === "disabling" ||
      plugin.lifecycleState === "updating")
  );
}

// SemVer order: numeric core first, and a prerelease sorts below its release.
function compareVersions(a: string, b: string): number {
  const [coreA, ...preA] = a.split("-");
  const [coreB, ...preB] = b.split("-");
  const core = coreA.localeCompare(coreB, undefined, { numeric: true });

  if (core !== 0) {
    return core;
  }

  if (preA.length === 0 || preB.length === 0) {
    return preB.length - preA.length;
  }

  return preA.join("-").localeCompare(preB.join("-"), undefined, {
    numeric: true,
  });
}

/** True when a registry version is newer than the one this org runs. */
export function isNewerPluginVersion(
  version: string,
  plugin: OrgPluginDetail
): boolean {
  return (
    plugin.selectedVersion !== null &&
    compareVersions(version, plugin.selectedVersion) > 0
  );
}

/** Approved releases newer than the selected one, newest first. */
export function nextPluginVersions(plugin: OrgPluginDetail): string[] {
  const selected = plugin.selectedVersion;

  if (!selected) {
    return [];
  }

  return plugin.availableVersions
    .filter((version) => compareVersions(version, selected) > 0)
    .sort((a, b) => compareVersions(b, a));
}

export function pluginRowActions(plugin: OrgPluginDetail): {
  disable: boolean;
  enable: boolean;
  purge: boolean;
  uninstall: boolean;
  update: boolean;
} {
  // oxlint-disable-next-line anti-slop/no-known-value-widening -- This public result intentionally keeps its documented broad return contract.
  return {
    disable: plugin.lifecycleState === "enabled" || failedDisable(plugin),
    enable: plugin.installed && plugin.lifecycleState === "disabled",
    purge: plugin.lifecycleState === "retained",
    uninstall:
      plugin.installed &&
      ["enabled", "disabled"].includes(plugin.lifecycleState),
    update:
      plugin.installed &&
      ["enabled", "disabled"].includes(plugin.lifecycleState) &&
      nextPluginVersions(plugin).length > 0,
  };
}
