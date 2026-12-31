import type { OrgPluginDetail } from "@nakama/core/contract";

/** What a logo needs from a plugin, an official one, or a stored release. */
export interface PluginLogoSource {
  icon?: string;
  pluginId: string;
  version: string | null;
}

export function pluginLogoSource(plugin: OrgPluginDetail): PluginLogoSource {
  return {
    icon: plugin.icon,
    pluginId: plugin.pluginId,
    version: plugin.selectedVersion,
  };
}

export function pluginLogoUrl({ icon, pluginId, version }: PluginLogoSource) {
  if (!icon || icon.startsWith("https://")) {
    return icon;
  }

  return `/v1/plugins/${encodeURIComponent(pluginId)}/icon?version=${encodeURIComponent(version ?? "")}`;
}
