import type { OrgPluginDetail } from "@nakama/core/contract";
import { cn } from "@nakama/ui/utils";
import { useState } from "react";
import { pluginIcon } from "@/lib/navigation";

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

function logoUrl({ icon, pluginId, version }: PluginLogoSource) {
  if (!icon || icon.startsWith("https://")) {
    return icon;
  }

  return `/v1/plugins/${encodeURIComponent(pluginId)}/icon?version=${encodeURIComponent(version ?? "")}`;
}

/** The plugin's own logo, or its standard icon when it has none that loads. */
export function PluginLogo({
  className,
  iconClassName,
  plugin,
}: {
  className?: string;
  /** Extra classes for the standard icon only. */
  iconClassName?: string;
  plugin: PluginLogoSource;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const url = logoUrl(plugin);
  const Icon = pluginIcon(plugin.pluginId);

  if (!url || url === failedUrl) {
    return (
      <Icon
        aria-hidden="true"
        className={cn(className, iconClassName)}
        strokeWidth={1.75}
      />
    );
  }

  return (
    <img
      alt=""
      className={cn("rounded-[20%] object-contain", className)}
      onError={() => setFailedUrl(url)}
      referrerPolicy="no-referrer"
      src={url}
    />
  );
}

/** The logo as a list row shows it: a custom one fills the tile. */
export function PluginLogoTile({ plugin }: { plugin: PluginLogoSource }) {
  return (
    <div className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-muted text-foreground">
      <PluginLogo
        className="size-full rounded-none"
        iconClassName="size-5"
        plugin={plugin}
      />
    </div>
  );
}
