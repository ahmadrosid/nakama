import { afterEach, expect, mock, test } from "bun:test";
import { TooltipProvider } from "@nakama/ui/tooltip";
import { act } from "react";
import { createRoot } from "react-dom/client";
import {
  ServiceWorkerUpdatePrompt,
  ServiceWorkerUpdateRailButton,
} from "@/components/ServiceWorkerUpdatePrompt";
import {
  type ServiceWorkerUpdate,
  ServiceWorkerUpdateContext,
} from "@/hooks/use-service-worker-update";

const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup();
  }
});

async function renderWithUpdate(
  update: ServiceWorkerUpdate,
  children = <ServiceWorkerUpdateRailButton />
) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  await act(async () => {
    root.render(
      <TooltipProvider>
        <ServiceWorkerUpdateContext.Provider value={update}>
          {children}
        </ServiceWorkerUpdateContext.Provider>
      </TooltipProvider>
    );
  });

  cleanups.push(() => {
    act(() => root.unmount());
    container.remove();
  });

  return container;
}

test("rail button reloads into the waiting build", async () => {
  const applyUpdate = mock(() => undefined);

  const container = await renderWithUpdate({
    applyUpdate,
    updateReady: true,
    version: "0.4.84",
  });

  const button = container.querySelector("button");
  expect(button).not.toBeNull();

  await act(async () => {
    button?.click();
  });

  expect(applyUpdate).toHaveBeenCalledTimes(1);
});

test("rail button stays hidden with no waiting build", async () => {
  const container = await renderWithUpdate({
    applyUpdate: () => undefined,
    updateReady: false,
    version: null,
  });

  expect(container.querySelector("button")).toBeNull();
});

function setNavigator(userAgent: string, hasBeenActive: boolean) {
  const values = { userActivation: { hasBeenActive }, userAgent };

  for (const [key, value] of Object.entries(values)) {
    const previous = Object.getOwnPropertyDescriptor(navigator, key);
    Object.defineProperty(navigator, key, { configurable: true, value });
    cleanups.push(() => {
      if (previous) {
        Object.defineProperty(navigator, key, previous);
      } else {
        Reflect.deleteProperty(navigator, key);
      }
    });
  }

  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: window.sessionStorage,
  });
  sessionStorage.clear();
  cleanups.push(() => Reflect.deleteProperty(globalThis, "sessionStorage"));
}

const DESKTOP = "Mozilla/5.0 Electron/45.0.0";

test.each([
  ["reloads once when the user did nothing yet", false, 1],
  ["does not reload under a user who already works", true, 0],
])("desktop app %s and shows no prompt", async (_name, active, reloads) => {
  setNavigator(DESKTOP, active);

  const applyUpdate = mock(() => undefined);
  const update = { applyUpdate, updateReady: true, version: "0.4.88" };

  const first = await renderWithUpdate(update, <ServiceWorkerUpdatePrompt />);
  // The page after the reload, if the new build still waits.
  await renderWithUpdate(update, <ServiceWorkerUpdatePrompt />);

  expect(applyUpdate).toHaveBeenCalledTimes(reloads);
  expect(first.querySelector("button")).toBeNull();
});

test("a browser shows the prompt and does not reload by itself", async () => {
  setNavigator("Mozilla/5.0 Chrome/140.0.0", false);

  const applyUpdate = mock(() => undefined);

  const container = await renderWithUpdate(
    { applyUpdate, updateReady: true, version: "0.4.88" },
    <ServiceWorkerUpdatePrompt />
  );

  expect(container.querySelectorAll("button")).toHaveLength(2);
  expect(applyUpdate).not.toHaveBeenCalled();
});
