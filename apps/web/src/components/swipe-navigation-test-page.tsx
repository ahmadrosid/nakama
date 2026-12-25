import { afterEach, beforeEach } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router-dom";
import { Layout } from "@/components/Layout";
import { SwipeNavigation } from "@/components/SwipeNavigation";
import { AppProvider } from "@/context/app-context";
import { AuthProvider } from "@/context/auth-context";
import { ThemeProvider } from "@/context/theme-context";

const PAGES = ["/one", "/two", "/three"];

export const cleanups: Array<() => Promise<void> | void> = [];

let frames: FrameRequestCallback[] = [];

let clock = 0;

export function replaceProperty<Value>(
  target: typeof globalThis | NodeJS.ProcessEnv | Window,
  name: string,
  value: Value
) {
  const saved = Object.getOwnPropertyDescriptor(target, name);

  Object.defineProperty(target, name, {
    configurable: true,
    enumerable: true,
    value,
    writable: true,
  });

  cleanups.push(() => {
    if (saved) {
      Object.defineProperty(target, name, saved);
    } else {
      Reflect.deleteProperty(target, name);
    }
  });
}

export function setUpSwipeTests() {
  beforeEach(() => {
    frames = [];
    clock = 1000;
    replaceProperty(globalThis, "HTMLInputElement", window.HTMLInputElement);
    replaceProperty(globalThis, "requestAnimationFrame", (run: () => void) =>
      frames.push(run)
    );
  });

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) {
      await cleanup();
    }
  });
}

interface Options {
  canGoBack?: boolean;
  canGoForward?: boolean;
  children?: ReactNode;
  layout?: boolean;
  page?: string;
  strict?: boolean;
  swipeEnabled?: () => Promise<boolean>;
  without?: "nakamaDesktop" | "onScrollEnd";
}

function CurrentPage() {
  return <output>{useLocation().pathname}</output>;
}

export async function renderPage({
  canGoBack,
  canGoForward,
  children,
  layout = false,
  page = "/two",
  strict = false,
  swipeEnabled = () => Promise.resolve(true),
  without,
}: Options = {}) {
  const listeners = new Set<() => void>();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  const route = () => container.querySelector("output")?.textContent ?? "";

  replaceProperty(window, "navigation", {
    get canGoBack() {
      return canGoBack ?? PAGES.indexOf(route()) > 0;
    },
    get canGoForward() {
      return canGoForward ?? PAGES.indexOf(route()) < PAGES.length - 1;
    },
  });

  const desktop = {
    codeBrowser: () => Promise.resolve(null),
    codeSimulator: () => Promise.resolve(null),
    onScrollEnd: (listener: () => void) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    pickFolder: () => Promise.resolve(null),
    showInFolder: () => Promise.resolve(),
    swipeEnabled,
  };

  replaceProperty(
    window,
    "nakamaDesktop",
    without === "nakamaDesktop"
      ? undefined
      : { ...desktop, ...(without && { [without]: undefined }) }
  );

  const render = (swipe: ReactNode) =>
    act(async () => {
      const app = (
        <MemoryRouter initialEntries={PAGES} initialIndex={PAGES.indexOf(page)}>
          <CurrentPage />
          {layout ? (
            <QueryClientProvider client={new QueryClient()}>
              <ThemeProvider>
                <AuthProvider>
                  <AppProvider>
                    <Layout />
                  </AppProvider>
                </AuthProvider>
              </ThemeProvider>
            </QueryClientProvider>
          ) : (
            <div data-app-shell-content="">
              <main>{children}</main>
              {swipe}
            </div>
          )}
        </MemoryRouter>
      );

      root.render(strict ? <StrictMode>{app}</StrictMode> : app);
    });

  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  await render(<SwipeNavigation />);

  const main = container.querySelector("main")!;

  const overlay = container.querySelector(
    "[data-app-shell-content] > [aria-hidden=true]"
  );

  const arrow = (index: number) => {
    const element = overlay?.children[index];

    if (!(element instanceof HTMLElement)) {
      throw new Error("Arrow not found");
    }

    return {
      filled: element.classList.contains("bg-primary"),
      offset: Number(
        /translate\((-?[\d.]+)px/.exec(element.style.transform)?.[1]
      ),
      opacity: Number(element.style.opacity),
      side: element.classList.contains("left-3") ? "left" : "right",
    };
  };

  let shown = 0;

  const wheel = async (
    deltaX: number,
    {
      after = 16,
      deltaY = 0,
      target = main,
      ...held
    }: {
      after?: number;
      buttons?: number;
      ctrlKey?: boolean;
      deltaY?: number;
      momentum?: boolean;
      shiftKey?: boolean;
      target?: Element;
      wheelDeltaX?: number;
    } = {}
  ) => {
    clock += after;

    const event = new window.WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      deltaX,
      deltaY,
    });

    for (const [name, value] of Object.entries({
      buttons: 0,
      ctrlKey: false,
      momentum: false,
      shiftKey: false,
      timeStamp: clock,
      wheelDeltaX: Math.round(deltaX * -3),
      ...held,
    })) {
      Object.defineProperty(event, name, { value });
    }

    await act(async () => {
      target.dispatchEvent(event);
    });

    if (overlay?.isConnected) {
      shown = Math.max(shown, arrow(0).opacity, arrow(1).opacity);
    }
  };

  const drag = async (
    distance: number,
    options: Parameters<typeof wheel>[1] = {}
  ) => {
    const direction = Math.sign(distance);
    const rest = Math.abs(distance) % 20;

    if (rest > 0) {
      await wheel(direction * rest, options);
    }

    for (let moved = rest; moved < Math.abs(distance); moved += 20) {
      await wheel(direction * 20, options);
    }
  };

  const inertia = async (direction: number, count = 40) => {
    for (let index = 0; index < count; index += 1) {
      await wheel(direction * 20 * 0.95 ** index, { momentum: true });
    }
  };

  const scrollEnd = () =>
    act(async () => {
      for (const listener of listeners) {
        listener();
      }
    });

  const frame = () =>
    act(async () => {
      for (const run of frames.splice(0)) {
        run(clock);
      }
    });

  const lift = async () => {
    await scrollEnd();
    await frame();
  };

  return {
    back: () => arrow(0),
    container,
    drag,
    forward: () => arrow(1),
    frame,
    inertia,
    lift,
    listeners,
    main,
    overlay,
    removeSwipe: () => render(null),
    route,
    scrollEnd,
    shown: () => shown,
    wheel,
  };
}
