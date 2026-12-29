import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { TooltipProvider } from "@nakama/ui/tooltip";
import { act } from "react";
import { createRoot } from "react-dom/client";
import {
  ServiceWorkerUpdatePrompt,
  ServiceWorkerUpdateProvider,
  ServiceWorkerUpdateRailButton,
} from "@/components/ServiceWorkerUpdatePrompt";
import {
  type ServiceWorkerUpdate,
  ServiceWorkerUpdateContext,
} from "@/hooks/use-service-worker-update";
import { client } from "@/lib/client";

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

const DESKTOP = "Mozilla/5.0 Electron/45.0.0";

const BROWSER = "Mozilla/5.0 Chrome/140.0.0";

/** Opens a page of build `a` while a newer service worker waits. */
async function openWithWaitingWorker(
  userAgent: string,
  serverPage: () => Promise<Response>
) {
  const postMessage = mock(() => undefined);

  const waiting = Object.assign(new EventTarget(), {
    postMessage,
    state: "installed",
  });

  const registration = Object.assign(new EventTarget(), {
    installing: null,
    waiting,
  });

  const serviceWorker = Object.assign(new EventTarget(), {
    controller: {},
    register: () => Promise.resolve(registration),
  });

  for (const [key, value] of Object.entries({ serviceWorker, userAgent })) {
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

  const prod = process.env.PROD;
  process.env.PROD = "1";
  cleanups.push(() => {
    if (prod === undefined) {
      delete process.env.PROD;
    } else {
      process.env.PROD = prod;
    }
  });

  const fetchPage = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(serverPage, { preconnect: fetch.preconnect })
  );

  const health = spyOn(client, "health").mockRejectedValue(new Error("off"));
  const entry = document.createElement("link");
  entry.setAttribute("href", "/assets/index-a.js");
  document.head.append(entry);

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  cleanups.push(() => {
    act(() => root.unmount());
    container.remove();
    entry.remove();
    fetchPage.mockRestore();
    health.mockRestore();
  });

  await act(async () => {
    root.render(
      <ServiceWorkerUpdateProvider>
        <ServiceWorkerUpdatePrompt />
      </ServiceWorkerUpdateProvider>
    );
  });

  const read = () => ({
    activated: postMessage.mock.calls.length > 0,
    prompt: container.querySelector("#app-update-prompt") !== null,
  });

  const deadline = Date.now() + 2000;

  while (!(read().activated || read().prompt) && Date.now() < deadline) {
    await act(() => Bun.sleep(0));
  }

  return read();
}

const page =
  (build: string, status = 200) =>
  () =>
    Promise.resolve(
      new Response(`<script src="/assets/index-${build}.js"></script>`, {
        status,
      })
    );

test.each([
  ["desktop on the server's build", DESKTOP, page("a"), true],
  ["desktop on an older build", DESKTOP, page("b"), false],
  ["desktop with a server error", DESKTOP, page("a", 500), false],
  [
    "desktop behind a login gate",
    DESKTOP,
    () => Promise.resolve(new Response("<h1>Sign in</h1>")),
    false,
  ],
  [
    "desktop with no connection",
    DESKTOP,
    () => Promise.reject(new Error("offline")),
    false,
  ],
  ["browser on the server's build", BROWSER, page("a"), false],
])(
  "%s: a waiting worker takes over or is offered",
  async (_name, userAgent, serverPage, silent) => {
    const { activated, prompt } = await openWithWaitingWorker(
      userAgent,
      serverPage
    );

    expect(activated).toBe(silent);
    expect(prompt).toBe(!silent);
  }
);
