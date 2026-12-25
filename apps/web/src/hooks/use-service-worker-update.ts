import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { client } from "@/lib/client";

const SERVICE_WORKER_URL = "/sw.js";

/** A standalone install can stay open for days, so re-check on each return. */
const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;

/** How long Reload waits for the new worker to take over before it reloads anyway. */
const RELOAD_FALLBACK_MS = 3000;

export interface ServiceWorkerUpdate {
  applyUpdate: () => void;
  updateReady: boolean;
  /** Version the server now runs, read once a newer build is waiting. */
  version: string | null;
}

/**
 * Registers the service worker and reports when a newer build is waiting.
 * The reload is deliberate rather than automatic: swapping the worker under a
 * live page would leave it asking for chunks the new build no longer ships.
 */
export function useServiceWorkerUpdate(): ServiceWorkerUpdate {
  const [waiting, setWaiting] = useState<ServiceWorker | null>(null);
  const reloadingRef = useRef(false);

  const [registration, setRegistration] =
    useState<ServiceWorkerRegistration | null>(null);

  const [installing, setInstalling] = useState<ServiceWorker | null>(null);

  const [version, setVersion] = useState<string | null>(null);

  const [applying, setApplying] = useState(false);

  useEffect(() => {
    if (!(import.meta.env.PROD && "serviceWorker" in navigator)) {
      return;
    }

    const container = navigator.serviceWorker;
    let disposed = false;

    const handleControllerChange = () => {
      if (reloadingRef.current) {
        window.location.reload();
      }
    };

    container.addEventListener("controllerchange", handleControllerChange);
    container
      .register(SERVICE_WORKER_URL, { scope: "/" })
      .then((current) => {
        if (!disposed) {
          setRegistration(current);
        }
      })
      // oxlint-disable-next-line anti-slop/no-unknown-parameters -- Error causes may come from browser or network code and are narrowed by this handler.
      .catch((error: unknown) => {
        console.warn("Service worker registration failed:", error);
      });

    return () => {
      disposed = true;
      container.removeEventListener("controllerchange", handleControllerChange);
    };
  }, []);

  useEffect(() => {
    if (!registration) {
      return;
    }

    let lastCheck = Date.now();
    const handleUpdateFound = () => setInstalling(registration.installing);

    const handleVisibilityChange = () => {
      if (
        document.visibilityState !== "visible" ||
        Date.now() - lastCheck < UPDATE_CHECK_INTERVAL_MS
      ) {
        return;
      }

      lastCheck = Date.now();
      void registration.update().catch(() => undefined);
    };

    registration.addEventListener("updatefound", handleUpdateFound);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    if (registration.waiting && navigator.serviceWorker.controller) {
      setWaiting(registration.waiting);
    }

    handleUpdateFound();

    return () => {
      registration.removeEventListener("updatefound", handleUpdateFound);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [registration]);

  useEffect(() => {
    if (!installing) {
      return;
    }

    const handleStateChange = () => {
      // First installation has no existing controller and needs no reload prompt.
      if (
        installing.state === "installed" &&
        navigator.serviceWorker.controller
      ) {
        setWaiting(installing);
      }
    };

    installing.addEventListener("statechange", handleStateChange);
    handleStateChange();

    return () =>
      installing.removeEventListener("statechange", handleStateChange);
  }, [installing]);

  useEffect(() => {
    if (!waiting) {
      return;
    }

    let disposed = false;

    // The server already runs the new build, so its health reports the version.
    client
      .health()
      .then((health) => {
        if (!disposed) {
          setVersion(health.version.trim() || null);
        }
      })
      .catch(() => undefined);

    return () => {
      disposed = true;
    };
  }, [waiting]);

  useEffect(() => {
    if (!waiting) {
      return;
    }

    // A worker that was thrown away can never take over: drop the prompt.
    const handleStateChange = () => {
      if (waiting.state === "redundant") {
        setWaiting(null);
      }
    };

    waiting.addEventListener("statechange", handleStateChange);
    handleStateChange();

    return () => waiting.removeEventListener("statechange", handleStateChange);
  }, [waiting]);

  useEffect(() => {
    if (!applying) {
      return;
    }

    // `controllerchange` can be missed (another tab took over first, or the
    // worker stalls), and Reload must not leave the user waiting forever.
    const timer = window.setTimeout(
      () => window.location.reload(),
      RELOAD_FALLBACK_MS
    );

    return () => window.clearTimeout(timer);
  }, [applying]);

  const applyUpdate = useCallback(() => {
    if (!waiting) {
      return;
    }

    // Another tab (or DevTools) already activated it, so no
    // `controllerchange` is coming: the page only needs the reload.
    if (waiting.state !== "installed") {
      window.location.reload();

      return;
    }

    reloadingRef.current = true;
    setApplying(true);
    waiting.postMessage({ type: "SKIP_WAITING" });
  }, [waiting]);

  return { applyUpdate, updateReady: waiting !== null, version };
}

const NO_UPDATE: ServiceWorkerUpdate = {
  applyUpdate: () => undefined,
  updateReady: false,
  version: null,
};

/** One registration for the app: the root provides it, the rail and the prompt read it. */
export const ServiceWorkerUpdateContext =
  createContext<ServiceWorkerUpdate>(NO_UPDATE);

export function useServiceWorkerUpdateState(): ServiceWorkerUpdate {
  return useContext(ServiceWorkerUpdateContext);
}
