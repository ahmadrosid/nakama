import { Button } from "@nakama/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@nakama/ui/tooltip";
import { Download04Icon } from "hugeicons-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import {
  ServiceWorkerUpdateContext,
  useServiceWorkerUpdate,
  useServiceWorkerUpdateState,
} from "@/hooks/use-service-worker-update";
import { isDesktopApp } from "@/lib/code-mode";

/** Set for the rest of the browser session after the user picks Later. */
const UPDATE_LATER_KEY = "nakama-update-later";

function readLater(): boolean {
  try {
    return sessionStorage.getItem(UPDATE_LATER_KEY) === "1";
  } catch {
    return false;
  }
}

/** Set once the desktop app has reloaded by itself, so it cannot loop. */
const DESKTOP_RELOAD_KEY = "nakama-desktop-reload";

/**
 * The desktop app opens the old page from the cache after it installs an
 * update. It can reload by itself while the user has not clicked or typed.
 */
function takeDesktopReload(): boolean {
  if (navigator.userActivation.hasBeenActive) {
    return false;
  }

  try {
    if (sessionStorage.getItem(DESKTOP_RELOAD_KEY) === "1") {
      return false;
    }

    sessionStorage.setItem(DESKTOP_RELOAD_KEY, "1");

    return true;
  } catch {
    // Without storage a loop cannot be stopped. The next start has the new page.
    return false;
  }
}

export function ServiceWorkerUpdateProvider({
  children,
}: {
  children: ReactNode;
}) {
  const { applyUpdate, updateReady, version } = useServiceWorkerUpdate();

  const value = useMemo(
    () => ({ applyUpdate, updateReady, version }),
    [applyUpdate, updateReady, version]
  );

  return (
    <ServiceWorkerUpdateContext.Provider value={value}>
      {children}
    </ServiceWorkerUpdateContext.Provider>
  );
}

function updateLabel(version: string | null): string {
  return version ? `Nakama ${version} is ready.` : "A new version is ready.";
}

/** Sits above the account menu in the profile rail. */
export function ServiceWorkerUpdateRailButton() {
  const { applyUpdate, updateReady, version } = useServiceWorkerUpdateState();

  if (!updateReady) {
    return null;
  }

  const label = `${updateLabel(version)} Reload`;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            aria-label={label}
            // The floating prompt hides on wider screens while this class is on the page.
            className="app-update-rail-button relative flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-foreground transition-colors hover:bg-sidebar-accent"
            onClick={applyUpdate}
            type="button"
          >
            <Download04Icon aria-hidden className="size-3.5" />
            <span
              aria-hidden="true"
              className="absolute -top-px -right-px size-2.5 rounded-full border-2 border-background bg-primary"
            />
          </button>
        }
      />
      <TooltipContent side="right" sideOffset={8}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

export function ServiceWorkerUpdatePrompt() {
  const { applyUpdate, updateReady, version } = useServiceWorkerUpdateState();
  const [later, setLater] = useState(readLater);
  const isDesktop = isDesktopApp();

  useEffect(() => {
    if (updateReady && isDesktop && takeDesktopReload()) {
      applyUpdate();
    }
  }, [applyUpdate, isDesktop, updateReady]);

  if (!updateReady || later || isDesktop) {
    return null;
  }

  const postpone = () => {
    try {
      sessionStorage.setItem(UPDATE_LATER_KEY, "1");
    } catch {
      // Storage can be blocked; Later still hides the prompt for this page.
    }

    setLater(true);
  };

  return (
    <div
      aria-label="App update"
      className="pointer-events-auto fixed inset-x-4 bottom-[calc(env(safe-area-inset-bottom)+1rem)] z-50 flex items-center gap-2 rounded-xl border border-border bg-card py-1.5 pr-1.5 pl-4 shadow-lg sm:inset-x-auto sm:right-4 sm:[body:has(.app-update-rail-button)_&]:hidden"
      id="app-update-prompt"
      role="status"
    >
      <p className="min-w-0 flex-1 truncate text-foreground text-sm">
        {updateLabel(version)}
      </p>
      <div className="flex shrink-0 gap-1">
        <Button onClick={postpone} size="sm" type="button" variant="ghost">
          Later
        </Button>
        <Button
          className="gap-1.5"
          onClick={applyUpdate}
          size="sm"
          type="button"
        >
          {/* RefreshCwIcon from @hugeicons/core-free-icons 4.3 (MIT); the locked 3.x lacks it. */}
          <svg
            aria-hidden="true"
            data-icon="inline-start"
            fill="none"
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={1.75}
            viewBox="0 0 24 24"
          >
            <path d="M3.04712 13C3.01082 12.6717 2.99219 12.338 2.99219 12C2.99219 7.02944 7.02162 3 11.9922 3C14.8195 3 17.3422 4.30367 18.9922 6.34267M20.9373 11C20.9736 11.3283 20.9922 11.662 20.9922 12C20.9922 16.9706 16.9628 21 11.9922 21C9.16492 21 6.64214 19.6963 4.99219 17.6573" />
            <path d="M15.9922 7H16.9922C18.4064 7 19.1135 7 19.5528 6.56066C19.9922 6.12132 19.9922 5.41421 19.9922 4V3" />
            <path d="M7.99219 17H6.99219C5.57797 17 4.87087 17 4.43153 17.4393C3.99219 17.8787 3.99219 18.5858 3.99219 20V21" />
          </svg>
          Reload
        </Button>
      </div>
    </div>
  );
}
