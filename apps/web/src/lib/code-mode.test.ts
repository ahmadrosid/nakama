import { afterEach, beforeEach, expect, test } from "bun:test";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router-dom";
import {
  isCycleShortcut,
  markProviderSetupSeen,
  needsProviderSetup,
  useAppMode,
  useModeShortcut,
  useSettingsShortcut,
} from "./code-mode";

const store = new Map<string, string>();

const savedStorage = Object.getOwnPropertyDescriptor(
  globalThis,
  "localStorage"
);

const savedAgent = Object.getOwnPropertyDescriptor(globalThis, "navigator");

beforeEach(() => {
  store.clear();
  process.env.VITE_CODE_MODE = "1";
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
    },
  });
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { userAgent: "Mozilla/5.0 Electron/45.0.0" },
  });
});

afterEach(() => {
  delete process.env.VITE_CODE_MODE;

  for (const [name, saved] of [
    ["localStorage", savedStorage],
    ["navigator", savedAgent],
  ] as const) {
    if (saved) {
      Object.defineProperty(globalThis, name, saved);
    } else {
      Reflect.deleteProperty(globalThis, name);
    }
  }
});

test("agent mode asks for the provider once, until the person finishes", () => {
  expect(needsProviderSetup("agent", false)).toBe(true);
  expect(needsProviderSetup("code", false)).toBe(false);
  expect(needsProviderSetup("agent", true)).toBe(false);

  markProviderSetupSeen();

  expect(needsProviderSetup("agent", false)).toBe(false);
});

test("builds without Code mode never ask", () => {
  delete process.env.VITE_CODE_MODE;

  expect(needsProviderSetup("agent", false)).toBe(false);
});

test("Option+Cmd (Ctrl+Alt here) with an arrow picks the mode; Cmd+J does not", async () => {
  const seen: string[] = [];

  function Probe() {
    useModeShortcut();
    seen.push(useAppMode().mode);

    return null;
  }

  const root = createRoot(document.createElement("div"));

  await act(() => root.render(createElement(Probe)));

  // The test user agent has no "Mac", so the primary key is Ctrl.
  const press = (init: KeyboardEventInit) =>
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", init));
    });

  await press({ altKey: true, ctrlKey: true, key: "ArrowRight" });
  expect(seen.at(-1)).toBe("code");

  await press({ altKey: true, ctrlKey: true, key: "ArrowLeft" });
  expect(seen.at(-1)).toBe("agent");

  await press({ ctrlKey: true, key: "j" });
  expect(seen.at(-1)).toBe("agent");

  // The mode is module state: go back to the desktop default, code mode, so
  // later test files do not start in agent mode.
  await press({ altKey: true, ctrlKey: true, key: "ArrowRight" });
  expect(seen.at(-1)).toBe("code");

  await act(() => root.unmount());
});

test("the cycle shortcut does not reach the page while a dialog is open", () => {
  const press = () =>
    new KeyboardEvent("keydown", {
      cancelable: true,
      code: "KeyM",
      ctrlKey: true,
      shiftKey: true,
    });

  expect(isCycleShortcut(press(), "KeyM")).toBe(true);

  const taken = press();
  taken.preventDefault();
  expect(isCycleShortcut(taken, "KeyM")).toBe(false);

  const dialog = document.createElement("div");
  dialog.setAttribute("role", "dialog");
  document.body.append(dialog);

  try {
    expect(isCycleShortcut(press(), "KeyM")).toBe(false);
  } finally {
    dialog.remove();
  }
});

test("Cmd+, (Ctrl+, here) opens Settings, and again goes back to the page before it", async () => {
  const seen: string[] = [];

  function Probe() {
    useSettingsShortcut();
    const location = useLocation();
    seen.push(`${location.pathname}${location.search}`);

    return null;
  }

  const root = createRoot(document.createElement("div"));

  await act(() =>
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: ["/pull-requests?state=open"] },
        createElement(Probe)
      )
    )
  );

  const press = () =>
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { ctrlKey: true, key: "," })
      );
    });

  await press();
  expect(seen.at(-1)).toBe("/settings");

  await press();
  expect(seen.at(-1)).toBe("/pull-requests?state=open");

  await act(() => root.unmount());
});

test("Cmd+, from a Settings page with nothing before it goes to chat", async () => {
  const seen: string[] = [];

  function Probe() {
    useSettingsShortcut();
    seen.push(useLocation().pathname);

    return null;
  }

  const root = createRoot(document.createElement("div"));

  await act(() =>
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: ["/settings/usage"] },
        createElement(Probe)
      )
    )
  );

  await act(() => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", { ctrlKey: true, key: "," })
    );
  });

  expect(seen.at(-1)).toBe("/chat");

  await act(() => root.unmount());
});
