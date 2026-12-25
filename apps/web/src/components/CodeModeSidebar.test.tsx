import { afterEach, expect, spyOn, test } from "bun:test";
import type { SessionSummary } from "@nakama/core/contract";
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
import {
  isMacPlatform,
  selectCodeProject,
  useSelectedCodeProject,
} from "@/lib/code-mode";
import { queryKeys } from "@/lib/query-keys";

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

function session(id: string, profileId = "p1", active = false) {
  // SAFETY: the sidebar reads only these fields of a session.
  return {
    active,
    id,
    profileId,
    title: id,
    updatedAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
  } as SessionSummary;
}

async function renderAt(
  path: string,
  sessionsByProject: Record<string, string[]> = {
    "/repo/one": ["s1", "s2", "s3"],
    "/repo/two": ["t1"],
  },
  fields: Record<string, Partial<SessionSummary>> = {}
) {
  selectCodeProject("~/repo/one");

  const spies = [
    spyOn(client, "listCodeProjects").mockResolvedValue({
      projects: [project("one"), project("two")],
    }),
    spyOn(client, "listCodeSessions").mockImplementation((projectPath) =>
      Promise.resolve({
        nextCursor: null,
        sessions: (sessionsByProject[projectPath] ?? []).map((id) => ({
          ...session(id, id.startsWith("t") ? "p2" : "p1", id === "s1"),
          ...fields[id],
        })),
      })
    ),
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
                  <SelectedProject />
                </MemoryRouter>
              </TooltipProvider>
            </AuthContext.Provider>
          </AppContext.Provider>
        </ThemeProvider>
      </QueryClientProvider>
    );
  });

  // Each project's chats load apart: wait for all of them.
  await waitFor(() =>
    Object.entries(sessionsByProject).every(
      ([projectPath, ids]) =>
        ids.length === 0 ||
        container.querySelector(
          `section[aria-label="${projectPath.split("/").pop()}"] li a`
        )
    )
  );

  const sectionLinks = (name: string) =>
    [
      ...container.querySelectorAll<HTMLAnchorElement>(
        `section[aria-label="${name}"] li a`
      ),
    ].map((link) => link.getAttribute("href"));

  return {
    container,
    path: () => container.querySelector("output")?.textContent,
    queryClient,
    sectionLinks,
  };
}

/** The project in use, as the new session page reads it. */
function SelectedProject() {
  return <data>{useSelectedCodeProject()}</data>;
}

const readSelectedProject = () => document.querySelector("data")?.textContent;

const click = (element: HTMLElement | null | undefined) =>
  act(async () => element?.click());

test("each chat's icon names its coding agent, else its AI provider", async () => {
  const { container } = await renderAt("/chat/p1/s1", undefined, {
    s1: { provider: { label: "My ChatGPT", type: "chatgpt" } },
    s2: { codingAgent: "claude", provider: null },
    s3: { provider: { label: "Cloud", type: "nakama_cloud" } },
  });

  const icon = (id: string) =>
    container.querySelector<HTMLElement>(
      `a[href$="/${id}"] [role="img"]:first-child`
    );

  expect(
    ["s1", "s2", "s3", "t1"].map((id) => icon(id)?.getAttribute("aria-label"))
  ).toEqual(["My ChatGPT", "Claude Code", "Nakama", "Nakama"]);
  expect(
    ["s1", "s2", "s3", "t1"].map((id) =>
      Boolean(icon(id)?.querySelector('img[src*="nakama-mark"]'))
    )
  ).toEqual([false, false, true, true]);

  await act(async () => {
    for (const type of ["mouseenter", "mousemove"]) {
      icon("s1")?.dispatchEvent(new MouseEvent(type, { bubbles: true }));
    }

    await Bun.sleep(50);
  });

  expect(
    document.querySelector('[data-slot="tooltip-content"]')?.textContent
  ).toBe("My ChatGPT");
});

test("a provider with no logo of its own still gets an icon", async () => {
  const { container } = await renderAt("/chat", undefined, {
    s1: { provider: { label: "My Groq", type: "groq" } },
  });

  expect(
    container.querySelector('a[href$="/s1"] [aria-label="My Groq"] svg')
  ).not.toBeNull();
});

test("a chat with a pull request shows its state, and the others show no icon", async () => {
  const url = (number: number) => `https://github.com/acme/app/pull/${number}`;

  const read = spyOn(client, "getCodeSessionPullRequests").mockResolvedValue({
    states: {
      [url(1)]: "open",
      [url(2)]: "merged",
      [url(3)]: "failing",
      [url(4)]: "closed",
    },
  });

  cleanups.push(async () => read.mockRestore());

  const ids = ["open", "merged", "failing", "closed", "unknown"];

  const { container } = await renderAt(
    "/chat",
    { "/repo/one": [...ids, "none"], "/repo/two": ["t1"] },
    Object.fromEntries(
      ids.map((id, index) => [id, { pullRequestUrl: url(index + 1) }])
    )
  );

  const icon = (id: string) =>
    container.querySelector(`a[href$="/${id}"] [aria-label*="ull request"]`);

  await waitFor(() => icon("open")?.classList.contains("text-emerald-600"));

  expect(icon("merged")?.classList.contains("text-violet-600")).toBe(true);
  expect(icon("failing")?.classList.contains("text-destructive")).toBe(true);
  expect(icon("closed")?.classList.contains("text-destructive")).toBe(true);
  expect(icon("unknown")?.getAttribute("class")).not.toContain("text-");
  expect(icon("none")).toBeNull();
  // The project with no pull request does not ask GitHub.
  expect(read.mock.calls).toEqual([["/repo/one"]]);
});

test("each project has a section of its chats", async () => {
  const { sectionLinks } = await renderAt("/chat");

  expect(sectionLinks("one")).toEqual([
    "/chat/p1/s1",
    "/chat/p1/s2",
    "/chat/p1/s3",
  ]);
  expect(sectionLinks("two")).toEqual(["/chat/p2/t1"]);
});

test("Delete in a chat's menu removes the chat and leaves it when it is open", async () => {
  const remove = spyOn(client, "deleteSession").mockResolvedValue();
  cleanups.push(async () => remove.mockRestore());

  const { container, path } = await renderAt("/chat/p1/s2");

  await click(
    container.querySelector<HTMLElement>(
      'button[aria-label="More actions for s2"]'
    )
  );
  await click(
    await waitFor(() =>
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (item) => item.textContent === "Delete"
      )
    )
  );
  await click(
    await waitFor(() =>
      [...document.querySelectorAll<HTMLElement>("button")].find(
        (button) =>
          button.textContent === "Delete" &&
          button.closest('[role="alertdialog"], [role="dialog"]')
      )
    )
  );

  await waitFor(() => path() === "/chat");
  expect(remove).toHaveBeenCalled();
  expect(remove.mock.calls[0]).toContain("s2");
});

test("the footer marks Pull requests on the issues pages and has no Issues link", async () => {
  const { container } = await renderAt("/issues/12");

  expect(
    container.querySelector('a[aria-current="page"]')?.getAttribute("href")
  ).toBe("/pull-requests");
  expect(container.querySelector('a[href="/issues"]')).toBeNull();
});

test("clicking a project's name hides and shows its chats", async () => {
  const { container, sectionLinks } = await renderAt("/chat");

  const name = () =>
    container.querySelector<HTMLElement>('button[title="~/repo/two"]');

  await click(name());
  expect(sectionLinks("two")).toEqual([]);
  // Other projects keep their chats.
  expect(sectionLinks("one")).toHaveLength(3);

  await click(name());
  expect(sectionLinks("two")).toEqual(["/chat/p2/t1"]);
});

test("the open chat shows no branch, even when the chat header loaded one", async () => {
  const { container, queryClient } = await renderAt("/chat/p1/s2");

  const open = () => container.querySelector('a[aria-current="page"]');

  await waitFor(() => open());
  expect(open()?.textContent).toBe("s2");

  await act(async () => {
    queryClient.setQueryData(queryKeys.codeSessionChanges("s2"), {
      added: 0,
      branch: "feat/sections",
      files: [],
      removed: 0,
    });
  });
  await act(() => Bun.sleep(20));
  expect(open()?.textContent).toBe("s2");
});

test("opening a chat in another project makes that project the one in use", async () => {
  const { container, path } = await renderAt("/chat/p1/s1");

  await click(container.querySelector<HTMLElement>('a[href="/chat/p2/t1"]'));
  expect(path()).toBe("/chat/p2/t1");
  await waitFor(() => readSelectedProject() === "~/repo/two");
  // The chat stays open.
  expect(path()).toBe("/chat/p2/t1");
});

test("New session in a section starts a chat in that project", async () => {
  const { container, path } = await renderAt("/chat/p1/s1");

  await click(
    container.querySelector<HTMLElement>('a[aria-label="New session in two"]')
  );
  expect(path()).toBe("/chat");
  expect(readSelectedProject()).toBe("~/repo/two");
});

test("removing the open chat's project leaves the chat", async () => {
  const remove = spyOn(client, "removeCodeProject").mockResolvedValue();
  cleanups.push(async () => remove.mockRestore());

  const { container, path } = await renderAt("/chat/p1/s1");

  const removeProject = async (name: string) => {
    await act(async () => {
      container
        .querySelector<HTMLElement>(`button[title="~/repo/${name}"]`)
        ?.dispatchEvent(
          new window.MouseEvent("contextmenu", {
            bubbles: true,
            button: 2,
            cancelable: true,
          })
        );
    });
    await click(
      await waitFor(() =>
        [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
          (item) => item.textContent === "Remove project"
        )
      )
    );
  };

  // Another project's chat stays open.
  await removeProject("two");
  expect(remove).toHaveBeenCalledWith("/repo/two");
  expect(path()).toBe("/chat/p1/s1");

  await removeProject("one");
  await waitFor(() => path() === "/chat");
});

test("a collapsed sidebar hides in full", async () => {
  // With storage the toggle saves there, so no in-memory state leaks into
  // later test files.
  const saved = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: window.localStorage,
    writable: true,
  });
  localStorage.clear();

  cleanups.push(async () => {
    localStorage.clear();

    if (saved) {
      Object.defineProperty(globalThis, "localStorage", saved);
    } else {
      Reflect.deleteProperty(globalThis, "localStorage");
    }
  });

  await renderAt("/chat");

  const sidebar = () =>
    document.querySelector('aside[aria-label="Code navigation"]');

  const toggle = () =>
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          cancelable: true,
          key: "b",
          metaKey: true,
        })
      );
    });

  await waitFor(sidebar);
  toggle();
  expect(sidebar()).toBeNull();
  expect(document.body.textContent).not.toContain("nakama");

  toggle();
  expect(sidebar()).not.toBeNull();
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

async function press(
  key: string,
  modifiers: KeyboardEventInit = {},
  type: "keydown" | "keyup" = "keydown"
) {
  await act(async () => {
    window.dispatchEvent(
      new window.KeyboardEvent(type, {
        bubbles: true,
        cancelable: true,
        key,
        ...modifiers,
      })
    );
  });
}

const releaseCtrl = () => press("Control", {}, "keyup");

/** The chat the open switcher points at. */
const picked = () =>
  document.querySelector('[aria-label="Switch session"] [aria-current]')
    ?.textContent;

async function renderChat() {
  const page = await renderAt("/chat/p1/s2");

  await waitFor(() => page.container.querySelector('a[href="/chat/p1/s3"]'));

  return page;
}

test("Ctrl+Tab moves through the chats, and letting go of Ctrl opens the picked one", async () => {
  const { path } = await renderChat();

  await press("Tab", { ctrlKey: true });
  expect(picked()).toBe("s3");

  await press("Tab", { ctrlKey: true });
  expect(picked()).toBe("s1");

  await press("Tab", { ctrlKey: true, shiftKey: true });
  expect(picked()).toBe("s3");
  // No chat loads on the way.
  expect(path()).toBe("/chat/p1/s2");

  await releaseCtrl();
  expect(path()).toBe("/chat/p1/s3");
  expect(picked()).toBeUndefined();
});

test("with both Ctrl keys down, the first one up keeps the switcher open", async () => {
  const { path } = await renderChat();

  await press("Tab", { ctrlKey: true });
  await press("Control", { ctrlKey: true }, "keyup");
  expect(picked()).toBe("s3");
  expect(path()).toBe("/chat/p1/s2");
});

test("a picked chat that left the list does not open", async () => {
  const { path, queryClient } = await renderChat();

  await press("Tab", { ctrlKey: true });
  expect(picked()).toBe("s3");

  await act(async () => {
    queryClient.setQueriesData(
      { queryKey: ["codeSessions"] },
      { nextCursor: null, sessions: [{ id: "s2", profileId: "p1" }] }
    );
    await Bun.sleep(5);
  });
  expect(picked()).toBeUndefined();

  await releaseCtrl();
  expect(path()).toBe("/chat/p1/s2");
});

test("Enter opens the picked chat before Ctrl is released", async () => {
  const { path } = await renderChat();

  await press("Tab", { ctrlKey: true });
  await press("Enter", { ctrlKey: true });
  expect(path()).toBe("/chat/p1/s3");
  expect(picked()).toBeUndefined();
});

test("a key without Ctrl closes the switcher when the window missed Ctrl going up", async () => {
  const { path } = await renderChat();

  await press("Tab", { ctrlKey: true });
  expect(picked()).toBe("s3");

  const enter = new window.KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    key: "Enter",
  });

  await act(async () => {
    window.dispatchEvent(enter);
  });
  expect(enter.defaultPrevented).toBe(false);
  expect(picked()).toBeUndefined();
  expect(path()).toBe("/chat/p1/s2");
});

test("Esc and leaving the window close the switcher and keep the chat", async () => {
  const { path } = await renderChat();

  await press("Tab", { ctrlKey: true });
  await press("Escape", { ctrlKey: true });
  expect(picked()).toBeUndefined();

  await press("Tab", { ctrlKey: true });
  await act(async () => {
    window.dispatchEvent(new window.Event("blur"));
  });
  expect(picked()).toBeUndefined();

  await releaseCtrl();
  expect(path()).toBe("/chat/p1/s2");
});

test("the new session shortcut leaves the chat, and Ctrl+Tab starts at the first one", async () => {
  const { path } = await renderChat();

  await press("n", isMacPlatform() ? { metaKey: true } : { ctrlKey: true });
  expect(path()).toBe("/chat");

  await press("Tab", { ctrlKey: true });
  await releaseCtrl();
  expect(path()).toBe("/chat/p1/s1");
});
