import { afterEach, expect, spyOn, test } from "bun:test";
import { TooltipProvider } from "@nakama/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { AppSidebar } from "@/components/AppSidebar";
import { CodeModeSidebar } from "@/components/CodeModeSidebar";
import { MobileNavDrawer } from "@/components/MobileNavDrawer";
import { AppContext } from "@/context/app-context-shared";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { ThemeProvider } from "@/context/theme-context";
import { client } from "@/lib/client";
import { selectCodeProject, useAppMode } from "@/lib/code-mode";
import { SIDEBAR_COLLAPSED_KEY } from "@/lib/sidebar";

const cleanups: Array<() => Promise<void> | void> = [];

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

const button = (label: string) =>
  document.querySelector<HTMLElement>(`[aria-label="${label}"]`);

const codeSidebar = () => button("Code navigation");

const agentSidebar = () => button("Main navigation");

const account: Partial<AuthContextValue> = { activeOrg: null, orgs: [] };

// SAFETY: the sidebars read only activeOrg, orgs and user, and user may be missing.
const auth = account as AuthContextValue;

function replaceGlobal(
  name: "localStorage" | "navigator",
  value: Partial<Navigator> | Partial<Storage>
) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, name);

  Object.defineProperty(globalThis, name, { configurable: true, value });

  return () => {
    if (saved) {
      Object.defineProperty(globalThis, name, saved);
    } else {
      Reflect.deleteProperty(globalThis, name);
    }
  };
}

/** The desktop app, which starts in code mode, with its sidebar collapsed. */
async function renderApp(path: string, ui: ReactElement) {
  process.env.VITE_CODE_MODE = "1";

  const restores = [
    replaceGlobal("navigator", {
      ...navigator,
      userAgent: "Mozilla/5.0 Electron/45.0.0",
    }),
    replaceGlobal("localStorage", {
      getItem: (key: string) => (key === SIDEBAR_COLLAPSED_KEY ? "true" : null),
      removeItem: () => {},
      setItem: () => {},
    }),
  ];

  const spies = [
    // The agent sidebar's own lists stay loading.
    spyOn(globalThis, "fetch").mockReturnValue(new Promise(() => {})),
    spyOn(client, "listCodeProjects").mockResolvedValue({
      projects: ["one", "two"].map((name) => ({
        absolutePath: `/repo/${name}`,
        branch: "main",
        name,
        path: `~/repo/${name}`,
      })),
    }),
    spyOn(client, "listCodeSessions").mockResolvedValue({
      nextCursor: null,
      // SAFETY: the sidebar reads only these fields of a session.
      sessions: [{ id: "s1", profileId: "p1", title: "s1" } as never],
    }),
  ];

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();

    for (const spy of spies) {
      spy.mockRestore();
    }

    delete process.env.VITE_CODE_MODE;

    for (const restore of restores) {
      restore();
    }
  });

  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <ThemeProvider>
          <AppContext.Provider
            value={
              /* SAFETY: the sidebars read only health from the app context. */
              { health: null } as never
            }
          >
            <AuthContext.Provider value={auth}>
              <TooltipProvider>
                <MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>
              </TooltipProvider>
            </AuthContext.Provider>
          </AppContext.Provider>
        </ThemeProvider>
      </QueryClientProvider>
    );
  });
}

async function openDrawer(path: string) {
  await renderApp(path, <MobileNavDrawer />);
  await act(async () => button("Open navigation")?.click());
  await waitFor(() => codeSidebar() ?? agentSidebar());
}

const click = (element: HTMLElement) => act(async () => element.click());

test("the drawer shows the sidebar of the current mode", async () => {
  await openDrawer("/chat");
  expect(codeSidebar()).not.toBeNull();
  expect(agentSidebar()).toBeNull();

  await click(await waitFor(() => button("Agent mode")));
  expect(codeSidebar()).toBeNull();
  expect(agentSidebar()).not.toBeNull();

  await click(await waitFor(() => button("Code mode")));
  expect(codeSidebar()).not.toBeNull();
  expect(agentSidebar()).toBeNull();
});

test("opening a chat closes the drawer", async () => {
  await openDrawer("/chat");
  await click(
    await waitFor(() =>
      document.querySelector<HTMLElement>('a[href="/chat/p1/s1"]')
    )
  );
  await waitFor(() => !codeSidebar());
});

test("a new session closes the drawer when that page is already open", async () => {
  await openDrawer("/chat");
  await click(await waitFor(() => button("New session")));
  await waitFor(() => !codeSidebar());
});

test("the drawer shows the full sidebar when the desktop one is collapsed", async () => {
  await openDrawer("/chat");

  await waitFor(() => document.querySelector('a[href="/chat/p1/s1"]'));
  expect(button("Expand sidebar")).toBeNull();
  expect(button("Collapse sidebar")).toBeNull();
});

function DesktopSidebar() {
  return useAppMode().mode === "code" ? <CodeModeSidebar /> : <AppSidebar />;
}

test("the collapsed desktop sidebar can still switch the mode", async () => {
  await renderApp("/chat", <DesktopSidebar />);
  expect(button("Expand sidebar")).not.toBeNull();

  await click(await waitFor(() => button("Agent mode")));
  expect(agentSidebar()).not.toBeNull();
  expect(button("Expand sidebar")).not.toBeNull();

  await click(await waitFor(() => button("Code mode")));
  expect(codeSidebar()).not.toBeNull();
});

function BackButton() {
  const navigate = useNavigate();

  return (
    <button aria-label="Back" onClick={() => navigate(-1)} type="button">
      {useLocation().pathname}
    </button>
  );
}

test("one Back returns to the chat after a project switch in the drawer", async () => {
  selectCodeProject("~/repo/one");

  // Below 640px the desktop sidebar is hidden but still mounted.
  await renderApp(
    "/chat/p1/s1",
    <>
      <CodeModeSidebar />
      <MobileNavDrawer />
      <BackButton />
    </>
  );
  await act(async () => button("Open navigation")?.click());
  await waitFor(
    () => document.querySelectorAll('[aria-label="Code navigation"]').length > 1
  );

  await act(async () => selectCodeProject("~/repo/two"));
  await waitFor(() => button("Back")?.textContent === "/chat");

  await click(await waitFor(() => button("Back")));
  expect(button("Back")?.textContent).toBe("/chat/p1/s1");
});
