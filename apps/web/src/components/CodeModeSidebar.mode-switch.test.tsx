import { afterEach, expect, test } from "bun:test";
import { TooltipProvider } from "@nakama/ui/tooltip";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { Link, MemoryRouter, useLocation } from "react-router-dom";
import {
  ModeSwitch,
  useLeaveChatOnModeChange,
} from "@/components/CodeModeSidebar";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

function ModeShell() {
  const { pathname, search } = useLocation();

  useLeaveChatOnModeChange();

  return (
    <>
      <ModeSwitch />
      <Link to="/chat/p1/s1">Chat</Link>
      <Link to="/groups/g1">Group</Link>
      <output>{pathname + search}</output>
    </>
  );
}

/** Starts in code mode, the default. */
async function renderModes(path: string) {
  const savedAgent = Object.getOwnPropertyDescriptor(globalThis, "navigator");

  process.env.VITE_CODE_MODE = "1";
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { ...navigator, userAgent: "Mozilla/5.0 Electron/45.0.0" },
  });

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  const pick = (label: string) =>
    act(async () =>
      container
        .querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
        ?.click()
    );

  cleanups.push(async () => {
    await pick("Code mode");
    await act(async () => root.unmount());
    container.remove();
    delete process.env.VITE_CODE_MODE;

    if (savedAgent) {
      Object.defineProperty(globalThis, "navigator", savedAgent);
    }
  });

  await act(async () => {
    root.render(
      <TooltipProvider>
        <MemoryRouter initialEntries={[path]}>
          <ModeShell />
        </MemoryRouter>
      </TooltipProvider>
    );
  });

  return {
    follow: (href: string) =>
      act(async () =>
        container.querySelector<HTMLElement>(`a[href="${href}"]`)?.click()
      ),
    path: () => container.querySelector("output")?.textContent,
    pick,
  };
}

test("switching the mode leaves the open chat for a new one in that mode", async () => {
  const { path, pick } = await renderModes("/chat/p1/s1");

  // The mode already shown keeps its chat open.
  await pick("Code mode");
  expect(path()).toBe("/chat/p1/s1");

  await pick("Agent mode");
  expect(path()).toBe("/chat?new=1");
});

test("switching to code mode leaves an agent chat and a group chat", async () => {
  const { follow, path, pick } = await renderModes("/automations");

  for (const page of ["/chat/p1/s1", "/groups/g1"]) {
    await pick("Agent mode");
    await follow(page);
    expect(path()).toBe(page);

    await pick("Code mode");
    expect(path()).toBe("/chat");
  }
});

test("switching the mode stays on a page both modes have", async () => {
  const { path, pick } = await renderModes("/automations");

  await pick("Agent mode");
  expect(path()).toBe("/automations");
});
