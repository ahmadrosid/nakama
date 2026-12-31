import { afterAll, expect, test } from "bun:test";
import { createRequire } from "node:module";
import { act } from "react";
import { createRoot } from "react-dom/client";

const restores: (() => void)[] = [];

function replace(
  owner: Navigator | Window | typeof globalThis,
  name: string,
  { value }: PropertyDescriptor
) {
  const original = Object.getOwnPropertyDescriptor(owner, name);
  Object.defineProperty(owner, name, { configurable: true, value });
  restores.push(() => {
    if (original) {
      Object.defineProperty(owner, name, original);
    } else {
      Reflect.deleteProperty(owner, name);
    }
  });
}

const notification = { permission: "default" };

replace(window, "PushManager", { value: {} });

replace(window, "Notification", { value: notification });

replace(globalThis, "Notification", { value: notification });

replace(navigator, "serviceWorker", {
  value: {
    ready: Promise.resolve({
      pushManager: { getSubscription: async () => null },
    }),
  },
});

// Push support is read when the hook loads. Another test file can load it
// first, so drop that copy and load it again after the setup above.
const modules = createRequire(import.meta.url);

for (const path of ["@/hooks/use-web-push", "./web-push-prompt"]) {
  delete modules.cache[modules.resolve(path)];
}

const { REPLY_READY_AWAY } = await import("@/hooks/use-web-push");

const { WebPushPrompt } = await import("./web-push-prompt");

afterAll(() => {
  for (const restore of restores.reverse()) {
    restore();
  }
});

test.each([
  { offered: true, userAgent: "Mozilla/5.0 Chrome/140.0" },
  { offered: false, userAgent: "Mozilla/5.0 Chrome/140.0 Electron/38.0" },
])(
  "a missed reply offers notifications: $offered in $userAgent",
  async ({ offered, userAgent }) => {
    replace(navigator, "userAgent", { value: userAgent });
    const element = document.createElement("div");
    const root = createRoot(element);

    try {
      await act(async () => root.render(<WebPushPrompt />));
      await act(async () => {
        window.dispatchEvent(new window.Event(REPLY_READY_AWAY));
      });

      expect(element.querySelector("#web-push-prompt") !== null).toBe(offered);
    } finally {
      await act(async () => root.unmount());
    }
  }
);
