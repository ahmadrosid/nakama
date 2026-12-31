import { afterEach, expect, spyOn, test } from "bun:test";
import { TooltipProvider } from "@nakama/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { AppSidebar } from "@/components/AppSidebar";
import { CodeModeSidebar } from "@/components/CodeModeSidebar";
import { DesktopTitleBar, SidebarColumn } from "@/components/Layout";
import { MobileNavDrawer } from "@/components/MobileNavDrawer";
import { AppContext } from "@/context/app-context-shared";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { ThemeProvider } from "@/context/theme-context";
import { client } from "@/lib/client";
import { useAppMode } from "@/lib/code-mode";
import { SIDEBAR_COLLAPSED_KEY } from "@/lib/sidebar";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

async function waitFor<T>(find: () => T | null | undefined | false) {
  for (let tries = 0; tries < 400; tries++) {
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

const DESKTOP_USER_AGENT = "Mozilla/5.0 Electron/45.0.0";

const MAC_DESKTOP_USER_AGENT = "Mozilla/5.0 (Macintosh) Electron/45.0.0";

/** The desktop app, which starts in code mode, with its sidebar collapsed. */
async function renderApp(
  path: string,
  ui: ReactElement,
  userAgent = DESKTOP_USER_AGENT
) {
  process.env.VITE_CODE_MODE = "1";
  const stored = new Map([[SIDEBAR_COLLAPSED_KEY, "true"]]);

  const restores = [
    replaceGlobal("navigator", { ...navigator, userAgent }),
    replaceGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      removeItem: () => {},
      // Only the sidebar toggle is kept, so each test starts in code mode.
      setItem: (key: string, value: string) => {
        if (key === SIDEBAR_COLLAPSED_KEY) {
          stored.set(key, value);
        }
      },
    }),
  ];

  const spies = [
    // The agent sidebar's own lists stay loading.
    spyOn(globalThis, "fetch").mockReturnValue(new Promise(() => {})),
    spyOn(client, "listCodeProjects").mockResolvedValue({
      projects: [
        {
          absolutePath: "/repo/one",
          branch: "main",
          isGit: true,
          name: "one",
          path: "~/repo/one",
        },
      ],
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
  await click(await waitFor(() => button("New session in one")));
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

test("a collapsed desktop sidebar hides in full in both modes", async () => {
  await renderApp(
    "/chat",
    <>
      <DesktopTitleBar placement="window" />
      <DesktopSidebar />
    </>
  );

  await waitFor(() => button("Agent mode"));
  expect(codeSidebar()).toBeNull();

  await click(await waitFor(() => button("Agent mode")));
  expect(agentSidebar()).toBeNull();
  // The desktop title bar holds the toggle, so the sidebar has none.
  expect(
    document.querySelectorAll('[aria-label="Expand sidebar"]')
  ).toHaveLength(1);

  await click(await waitFor(() => button("Code mode")));
  expect(codeSidebar()).toBeNull();
});

test("on the web the collapsed sidebar leaves only the rail, which expands it", async () => {
  await renderApp("/chat", <SidebarColumn />, "Mozilla/5.0");

  expect(button("Profiles")).not.toBeNull();
  expect(agentSidebar()).toBeNull();

  await click(await waitFor(() => button("Expand sidebar")));
  expect(agentSidebar()).not.toBeNull();
  expect(button("Expand sidebar")).toBeNull();

  await click(await waitFor(() => button("Collapse sidebar")));
  expect(agentSidebar()).toBeNull();
  expect(button("Profiles")).not.toBeNull();
});

const modeSwitches = () =>
  document.querySelectorAll('[aria-label="Agent mode"]');

const titleBarSearch = () =>
  document.querySelector(".desktop-title-bar-search");

test("on macOS the title bar sits on the open sidebar and takes its header's place", async () => {
  await renderApp(
    "/chat",
    <>
      <DesktopTitleBar placement="window" />
      <DesktopTitleBar placement="header" />
      <aside aria-label="Sidebar column">
        <DesktopTitleBar placement="sidebar" />
        <DesktopSidebar />
      </aside>
    </>,
    MAC_DESKTOP_USER_AGENT
  );

  // Collapsed, the bar floats over the page header, which shows the title.
  expect(codeSidebar()).toBeNull();
  expect(
    document.querySelectorAll(".desktop-title-bar[data-floating]")
  ).toHaveLength(1);
  expect(titleBarSearch()).toBeNull();
  expect(button("Sidebar column")?.querySelector("button")).toBeNull();

  await click(await waitFor(() => button("Expand sidebar")));
  await waitFor(() => codeSidebar());

  // Open, the one bar is in the sidebar column, with the one mode switch.
  expect(
    button("Sidebar column")?.querySelector('[aria-label="Collapse sidebar"]')
  ).not.toBeNull();
  expect(document.querySelectorAll(".desktop-title-bar")).toHaveLength(1);
  expect(document.querySelector("[data-floating]")).toBeNull();
  expect(titleBarSearch()).toBeNull();
  expect(modeSwitches()).toHaveLength(1);
  expect(codeSidebar()?.querySelector('[aria-label="Agent mode"]')).toBeNull();

  await click(await waitFor(() => button("Agent mode")));
  await waitFor(() => agentSidebar());
  expect(modeSwitches()).toHaveLength(1);
  expect(agentSidebar()?.querySelector('[aria-label="Agent mode"]')).toBeNull();

  // The mode outlives the test, so leave it as it started.
  await click(await waitFor(() => button("Code mode")));
});

test("off macOS the open desktop sidebar keeps its header and the bar spans the window", async () => {
  await renderApp(
    "/chat",
    <>
      <DesktopTitleBar placement="window" />
      <DesktopTitleBar placement="header" />
      <DesktopTitleBar placement="sidebar" />
      <DesktopSidebar />
    </>
  );

  await click(await waitFor(() => button("Expand sidebar")));
  await waitFor(() => codeSidebar());

  expect(document.querySelectorAll(".desktop-title-bar")).toHaveLength(1);
  expect(titleBarSearch()).not.toBeNull();
  expect(modeSwitches()).toHaveLength(1);
  expect(
    codeSidebar()?.querySelector('[aria-label="Agent mode"]')
  ).not.toBeNull();
});

test("the sidebar links straight to Automations and Settings", async () => {
  await renderApp("/automations", <SidebarColumn />, "Mozilla/5.0");
  await click(await waitFor(() => button("Expand sidebar")));

  const automations = await waitFor(() =>
    document.querySelector<HTMLElement>('a[href="/automations"]')
  );

  expect(automations.getAttribute("aria-current")).toBe("page");
  expect(document.querySelector('a[aria-label="Settings"]')).not.toBeNull();

  await click(await waitFor(() => button("Collapse sidebar")));
});

const agent = (id: string, name: string) =>
  /* SAFETY: the drawer reads only these fields of an agent. */
  ({ id, isSuper: false, name }) as never;

const agentRow = (name: string) =>
  agentSidebar()?.querySelector<HTMLElement>(`button[aria-label="${name}"]`);

/** The phone drawer in agent mode, on Mira's open chat. */
async function openAgentDrawer() {
  const spies = [
    spyOn(client, "listProfiles").mockResolvedValue({
      profiles: [agent("mira", "Mira"), agent("bagas", "Bagas")],
    }),
    spyOn(client, "listSessions").mockImplementation(
      async (_profileId, _channel, { query = "" } = {}) => ({
        nextCursor: null,
        sessions: ["Stock count", "Promo caption"].flatMap((title, index) =>
          title.toLowerCase().includes(query.toLowerCase())
            ? [
                /* SAFETY: the list reads only these fields of a session. */
                {
                  id: `c${index}`,
                  pinned: false,
                  profileId: "mira",
                  title,
                  updatedAt: "2026-01-01T00:00:00.000Z",
                } as never,
              ]
            : []
        ),
      })
    ),
  ];

  cleanups.push(() => {
    for (const spy of spies) {
      spy.mockRestore();
    }
  });

  await renderApp("/chat/mira/c0", <MobileNavDrawer />, "Mozilla/5.0");
  await click(await waitFor(() => button("Open navigation")));
  await waitFor(() => agentSidebar());
}

const chatLink = (id: string) =>
  agentSidebar()?.querySelector<HTMLElement>(`a[href="/chat/mira/${id}"]`);

test("the agent drawer lists the agents, with the chats of the open one", async () => {
  await openAgentDrawer();

  await waitFor(() => chatLink("c1"));
  expect(agentRow("Mira")?.getAttribute("aria-current")).toBe("true");

  // A tap on the open agent folds its chats and stays here.
  await click(await waitFor(() => agentRow("Mira")));
  expect(!chatLink("c1")).toBe(true);
  expect(agentRow("Mira")?.getAttribute("aria-expanded")).toBe("false");

  // A tap on another agent goes there.
  await click(await waitFor(() => agentRow("Bagas")));
  await waitFor(() => !agentSidebar());
});

test("search in the agent drawer finds agents and chats by name", async () => {
  await openAgentDrawer();
  await waitFor(() => chatLink("c1"));
  await click(await waitFor(() => button("Search agents and chats")));

  const input = await waitFor(() =>
    agentSidebar()?.querySelector<HTMLInputElement>("input")
  );

  const type = (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        "value"
      )?.set?.call(input, value);
      input.dispatchEvent(new window.Event("input", { bubbles: true }));
    });

  await type("promo");
  await waitFor(() => !agentRow("Mira") && chatLink("c1"));
  expect(!chatLink("c0")).toBe(true);

  await type("bag");
  await waitFor(() => agentRow("Bagas") && !chatLink("c1"));
  expect(!agentRow("Mira")).toBe(true);
});
