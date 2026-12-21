import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useAuth } from "@/context/use-auth";
import {
  getInitialSidebarCollapsed,
  pinnedPluginsStorageKey,
  readPinnedPluginIds,
  SIDEBAR_COLLAPSED_KEY,
  subscribePinnedPlugins,
  togglePinnedPlugin,
} from "@/lib/sidebar";

export function useLocalStorageFlag(key: string, getInitial: () => boolean) {
  const [collapsed, setCollapsed] = useState(getInitial);

  useEffect(() => {
    try {
      localStorage.setItem(key, String(collapsed));
    } catch {
      // Ignore storage failures (private browsing, etc.)
    }
  }, [collapsed, key]);

  const toggle = useCallback(() => setCollapsed((current) => !current), []);

  return { collapsed, toggle };
}

const sidebarListeners = new Set<() => void>();

// Holds the state only while storage refuses writes (private browsing).
let unsavedSidebarCollapsed: boolean | null = null;

function readSidebarCollapsed() {
  return unsavedSidebarCollapsed ?? getInitialSidebarCollapsed();
}

function subscribeSidebarCollapsed(listener: () => void) {
  sidebarListeners.add(listener);

  return () => {
    sidebarListeners.delete(listener);
  };
}

function toggleSidebarCollapsed() {
  const next = !readSidebarCollapsed();

  try {
    localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(next));
    unsavedSidebarCollapsed = null;
  } catch {
    unsavedSidebarCollapsed = next;
  }

  for (const listener of sidebarListeners) {
    listener();
  }
}

/**
 * One state for every caller, so the sidebar and the title bar's expand
 * button agree. With `shortcut`, Ctrl+B / Cmd+B toggles the sidebar.
 */
export function useSidebarCollapsed({ shortcut = false } = {}) {
  const collapsed = useSyncExternalStore(
    subscribeSidebarCollapsed,
    readSidebarCollapsed
  );

  const toggle = toggleSidebarCollapsed;

  useEffect(() => {
    if (!shortcut) {
      return;
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key.toLowerCase() !== "b" ||
        !(event.metaKey || event.ctrlKey) ||
        event.altKey ||
        event.shiftKey
      ) {
        return;
      }

      event.preventDefault();
      toggle();
    };

    window.addEventListener("keydown", onKeyDown);

    return () => window.removeEventListener("keydown", onKeyDown);
  }, [shortcut, toggle]);

  return { collapsed, toggle };
}

export function usePinnedPlugins() {
  const { user, activeOrg } = useAuth();

  const key =
    user && activeOrg ? pinnedPluginsStorageKey(user.id, activeOrg.id) : null;

  // The snapshot is a string so it stays equal between renders.
  const pinned = useSyncExternalStore(subscribePinnedPlugins, () =>
    readPinnedPluginIds(key).join("\n")
  );

  return {
    pinned: pinned ? pinned.split("\n") : [],
    toggle: (pluginId: string) => {
      if (key) {
        togglePinnedPlugin(key, pluginId);
      }
    },
  };
}
