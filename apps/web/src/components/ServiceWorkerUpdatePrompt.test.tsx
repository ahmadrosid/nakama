import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { client } from "@/lib/client";
import { ServiceWorkerUpdatePrompt } from "./ServiceWorkerUpdatePrompt";

class FakeWorker extends EventTarget {
  postMessage = mock((_message: { type: string }) => undefined);
  state: ServiceWorkerState = "installed";

  become(state: ServiceWorkerState) {
    this.state = state;
    this.dispatchEvent(new Event("statechange"));
  }
}

class FakeContainer extends EventTarget {
  controller = {};
  registration = Object.assign(new EventTarget(), {
    installing: null,
    update: () => Promise.resolve(),
    waiting: new FakeWorker(),
  });

  register = () => Promise.resolve(this.registration);
}

const previousSessionStorage = Object.getOwnPropertyDescriptor(
  globalThis,
  "sessionStorage"
);

const previousProd = process.env.PROD;

let root: Root | null = null;

let container = new FakeContainer();

let reload = spyOn(window.location, "reload");

/** Runs the reload fallback instead of waiting for it. */
let fallbacks: (() => void)[] = [];

let setTimeoutSpy = spyOn(window, "setTimeout");

beforeEach(() => {
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: window.sessionStorage,
    writable: true,
  });
  sessionStorage.clear();

  // The hook only registers the worker in a production build.
  process.env.PROD = "1";
  container = new FakeContainer();
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: container,
  });

  // SAFETY: the prompt reads only `version` from the health response.
  spyOn(client, "health").mockResolvedValue({ version: "0.4.68" } as never);
  reload = spyOn(window.location, "reload").mockImplementation(() => undefined);
  fallbacks = [];
  // SAFETY: the hook passes only a callback and a delay, and clears by the id.
  setTimeoutSpy = spyOn(window, "setTimeout").mockImplementation(((
    callback: () => void
  ) => {
    fallbacks.push(callback);

    return 0;
  }) as never);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  mock.restore();
  setTimeoutSpy.mockRestore();
  Reflect.deleteProperty(navigator, "serviceWorker");

  if (previousProd === undefined) {
    Reflect.deleteProperty(process.env, "PROD");
  } else {
    process.env.PROD = previousProd;
  }

  if (previousSessionStorage) {
    Object.defineProperty(globalThis, "sessionStorage", previousSessionStorage);
  } else {
    Reflect.deleteProperty(globalThis, "sessionStorage");
  }
});

async function render() {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  // Registration and the health call both settle on later microtasks.
  await act(async () => {
    root?.render(<ServiceWorkerUpdatePrompt />);
    await Promise.resolve();
  });

  return host;
}

function button(host: HTMLElement, name: string) {
  const match = [...host.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === name
  );

  if (!match) {
    throw new Error(`No ${name} button`);
  }

  return match;
}

test("Later hides the prompt for the rest of the session", async () => {
  const host = await render();

  act(() => button(host, "Later").click());

  expect(host.querySelector('[role="status"]')).toBeNull();
  expect(container.registration.waiting.postMessage).not.toHaveBeenCalled();

  act(() => root?.unmount());
  root = null;

  expect((await render()).querySelector('[role="status"]')).toBeNull();
});

test("Reload activates the waiting worker and reloads when it takes over", async () => {
  const host = await render();

  act(() => button(host, "Reload").click());

  expect(container.registration.waiting.postMessage).toHaveBeenCalledWith({
    type: "SKIP_WAITING",
  });
  expect(reload).not.toHaveBeenCalled();

  container.dispatchEvent(new Event("controllerchange"));

  expect(reload).toHaveBeenCalledTimes(1);
});

test("Reload still reloads when the worker never takes over", async () => {
  const host = await render();

  act(() => button(host, "Reload").click());

  expect(reload).not.toHaveBeenCalled();

  for (const fallback of fallbacks) {
    fallback();
  }

  expect(reload).toHaveBeenCalledTimes(1);
});

test("Reload reloads at once when the worker is already active", async () => {
  const host = await render();

  act(() => container.registration.waiting.become("activated"));
  act(() => button(host, "Reload").click());

  expect(container.registration.waiting.postMessage).not.toHaveBeenCalled();
  expect(reload).toHaveBeenCalledTimes(1);
});

test("the prompt goes away when the waiting worker is discarded", async () => {
  const host = await render();

  expect(host.querySelector('[role="status"]')).not.toBeNull();

  act(() => container.registration.waiting.become("redundant"));

  expect(host.querySelector('[role="status"]')).toBeNull();
});
