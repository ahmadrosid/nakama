import { afterEach, expect, mock, test } from "bun:test";
import { TooltipProvider } from "@nakama/ui/tooltip";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { ServiceWorkerUpdateRailButton } from "@/components/ServiceWorkerUpdatePrompt";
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

async function renderRailButton(update: ServiceWorkerUpdate) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  await act(async () => {
    root.render(
      <TooltipProvider>
        <ServiceWorkerUpdateContext.Provider value={update}>
          <ServiceWorkerUpdateRailButton />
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

  const container = await renderRailButton({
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
  const container = await renderRailButton({
    applyUpdate: () => undefined,
    updateReady: false,
    version: null,
  });

  expect(container.querySelector("button")).toBeNull();
});
