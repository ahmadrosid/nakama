import { afterEach, expect, spyOn, test } from "bun:test";
import { TooltipProvider } from "@nakama/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { Link, MemoryRouter, useLocation } from "react-router-dom";
import {
  CodeModeSidebar,
  ModeSwitch,
  useLeaveChatOnModeChange,
} from "@/components/CodeModeSidebar";
import { AppContext } from "@/context/app-context-shared";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { ThemeProvider } from "@/context/theme-context";
import { client } from "@/lib/client";
import { selectCodeProject } from "@/lib/code-mode";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

async function waitFor<T>(find: () => T | null | undefined | false) {
  for (let tries = 0; tries < 50; tries++) {
    const found = find();

    if (found) {
      return found;
    }

    await act(() => Bun.sleep(10));
  }

  throw new Error("Element not found");
}

function project(name: string) {
  return {
    absolutePath: `/repo/${name}`,
    branch: "main",
    name,
    path: `~/repo/${name}`,
  };
}

// SAFETY: the sidebar reads only activeOrg and user from the auth context.
const auth = {
  activeOrg: { role: "member" },
  user: { email: "a@example.test", isPlatformAdmin: false, name: "Ada" },
} as AuthContextValue;

function CurrentPath() {
  return <output>{useLocation().pathname}</output>;
}

async function renderAt(path: string) {
  selectCodeProject("~/repo/one");

  const spies = [
    spyOn(client, "listCodeProjects").mockResolvedValue({
      projects: [project("one"), project("two")],
    }),
    spyOn(client, "listCodeSessions").mockResolvedValue({
      nextCursor: null,
      // SAFETY: the sidebar reads only these fields of a session.
      sessions: ["s1", "s2", "s3"].map(
        (id) => ({ id, profileId: "p1", title: id }) as never
      ),
    }),
  ];

  const queryClient = new QueryClient();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  cleanups.push(async () => {
    for (const spy of spies) {
      spy.mockRestore();
    }

    await act(async () => root.unmount());
    container.remove();
  });

  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <AppContext.Provider
            value={
              /* SAFETY: the sidebar reads only health from the app context. */
              { health: null } as never
            }
          >
            <AuthContext.Provider value={auth}>
              <TooltipProvider>
                <MemoryRouter initialEntries={[path]}>
                  <CodeModeSidebar />
                  <CurrentPath />
                </MemoryRouter>
              </TooltipProvider>
            </AuthContext.Provider>
          </AppContext.Provider>
        </ThemeProvider>
      </QueryClientProvider>
    );
  });

  const menu = await waitFor(() =>
    container.querySelector<HTMLButtonElement>('button[title="~/repo/one"]')
  );

  const pick = async (name: string) => {
    await act(async () => menu.click());

    const item = await waitFor(() =>
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (element) => element.textContent === name
      )
    );

    await act(async () => item.click());
  };

  return {
    container,
    path: () => container.querySelector("output")?.textContent,
    pick,
    queryClient,
  };
}

test("picking another project leaves the open chat, which is in the old project", async () => {
  const { path, pick } = await renderAt("/chat/p1/s1");

  // The project already shown keeps its chat open.
  await pick("one");
  expect(path()).toBe("/chat/p1/s1");

  await pick("two");
  await waitFor(() => path() === "/chat");
});

test("picking another project stays on a page that follows the project", async () => {
  const { container, path, pick } = await renderAt("/pull-requests");

  await pick("two");
  await waitFor(() => container.querySelector('button[title="~/repo/two"]'));
  expect(path()).toBe("/pull-requests");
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
