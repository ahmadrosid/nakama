import { useSyncExternalStore } from "react";

type AppMode = "agent" | "code";

const APP_MODE_KEY = "nakama-app-mode";

const listeners = new Set<() => void>();

// Keeps the choice for this visit when storage is unavailable.
let chosenMode: AppMode | null = null;

/**
 * Code mode is desktop only and off unless the web build sets
 * `VITE_CODE_MODE=1`. The Electron preload sets `data-desktop` after the first
 * render, so the user agent is the check that holds from the start.
 */
export function isCodeModeAvailable(): boolean {
  return (
    import.meta.env.VITE_CODE_MODE === "1" &&
    navigator.userAgent.includes("Electron/")
  );
}

const PROVIDER_SETUP_KEY = "nakama-provider-setup-seen";

/**
 * Code mode starts with no setup. The model provider step runs once, when the
 * person first opens agent mode, and again only until they finish or skip it.
 */
export function needsProviderSetup(mode: AppMode, providerConfigured: boolean) {
  if (!isCodeModeAvailable() || mode !== "agent" || providerConfigured) {
    return false;
  }

  try {
    return localStorage.getItem(PROVIDER_SETUP_KEY) !== "1";
  } catch {
    return false;
  }
}

export function markProviderSetupSeen() {
  try {
    localStorage.setItem(PROVIDER_SETUP_KEY, "1");
  } catch {
    // Without storage the wizard is not forced again, so nobody is trapped.
  }
}

function readAppMode(): AppMode {
  if (!isCodeModeAvailable()) {
    return "agent";
  }

  if (chosenMode) {
    return chosenMode;
  }

  // Code mode leads until the person picks agent mode.
  try {
    return localStorage.getItem(APP_MODE_KEY) === "agent" ? "agent" : "code";
  } catch {
    return "code";
  }
}

function setAppMode(mode: AppMode) {
  chosenMode = mode;

  try {
    localStorage.setItem(APP_MODE_KEY, mode);
  } catch {
    // Private mode or a full quota: `chosenMode` keeps it for this visit.
  }

  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

export function useAppMode() {
  const mode = useSyncExternalStore(subscribe, readAppMode);

  return { mode, setMode: setAppMode };
}
