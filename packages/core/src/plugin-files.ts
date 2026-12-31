/** Largest icon file a plugin package can carry. */
export const PLUGIN_ICON_MAX_BYTES = 1024 * 1024;

const PLUGIN_ICON_MEDIA_TYPES = new Map([
  ["jpeg", "image/jpeg"],
  ["jpg", "image/jpeg"],
  ["png", "image/png"],
  ["svg", "image/svg+xml"],
  ["webp", "image/webp"],
]);

export function isPluginIconMediaType(mediaType: string): boolean {
  return [...PLUGIN_ICON_MEDIA_TYPES.values()].includes(mediaType);
}

/** The media type of an icon file, or null when the format is not accepted. */
export function pluginIconMediaType(path: string): string | null {
  const extension = path.split(".").pop()?.toLowerCase() ?? "";

  return PLUGIN_ICON_MEDIA_TYPES.get(extension) ?? null;
}

/** True for an icon that is an image file in the package, not a URL. */
export function isPluginIconFile(icon: string): boolean {
  return isRelativePluginPath(icon) && pluginIconMediaType(icon) !== null;
}

/** True for a path that stays inside the plugin package. */
export function isRelativePluginPath(value: string): boolean {
  if (value.startsWith("/") || value.includes("\\") || value.includes(":")) {
    return false;
  }

  const parts = value.split("/");

  return (
    parts.length > 0 &&
    parts.every((part) => part !== "" && part !== "." && part !== "..")
  );
}
