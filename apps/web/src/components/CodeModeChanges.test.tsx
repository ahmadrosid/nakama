import { afterEach, expect, spyOn, test } from "bun:test";
import { NakamaApiError } from "@nakama/core/api-error";
import type { CodeSessionChangesResponse } from "@nakama/core/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { VirtuosoMockContext } from "react-virtuoso";
import {
  CodeChangesCard,
  CodeChangesControl,
  CodeChangesTab,
} from "@/components/CodeModeChanges";
import {
  CodeTerminalButton,
  CodeTerminalTab,
} from "@/components/CodeModeTerminal";
import { ChatMessageList } from "@/components/chat/chat-message-list";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { ChatAttachmentPanelProvider } from "@/context/chat-attachment-panel-context";
import { ThemeProvider } from "@/context/theme-context";
import type { ChatListItem } from "@/lib/chat-history";
import { client } from "@/lib/client";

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

function codeMode() {
  const savedAgent = Object.getOwnPropertyDescriptor(globalThis, "navigator");

  process.env.VITE_CODE_MODE = "1";
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { ...navigator, userAgent: "Mozilla/5.0 Electron/45.0.0" },
  });

  cleanups.push(() => {
    delete process.env.VITE_CODE_MODE;

    if (savedAgent) {
      Object.defineProperty(globalThis, "navigator", savedAgent);
    }
  });
}

const changes: CodeSessionChangesResponse = {
  added: 18,
  branch: "fix/login",
  files: [
    { added: null, path: "new-folder/", removed: null, untracked: true },
    { added: 18, path: "src/login.ts", removed: 4, untracked: false },
    { added: null, path: "logo.png", removed: null, untracked: false },
  ],
  removed: 4,
  turn: { added: 7, files: 2, removed: 1 },
};

const DIFFS = new Map([
  [
    "logo.png",
    "diff --git a/logo.png b/logo.png\nBinary files a/logo.png and b/logo.png differ\n",
  ],
  [
    "src/login.ts",
    "diff --git a/src/login.ts b/src/login.ts\n@@ -1 +1 @@\n-const before = 1;\n+const after = 2;\n",
  ],
]);

function mockClient() {
  const getChanges = spyOn(client, "getCodeSessionChanges").mockResolvedValue(
    changes
  );

  const getDiff = spyOn(client, "getCodeSessionDiff").mockImplementation(
    async (_sessionId, path) => ({ diff: DIFFS.get(path) ?? "" })
  );

  const getTurnFiles = spyOn(
    client,
    "getCodeSessionTurnFiles"
  ).mockResolvedValue({
    files: [
      {
        added: 1,
        diff: "diff --git a/turn.ts b/turn.ts\n@@ -0,0 +1 @@\n+const turn = 1;\n",
        path: "turn.ts",
        removed: 0,
      },
      { added: 6, diff: null, path: "big.ts", removed: 1 },
    ],
  });

  cleanups.push(() => {
    getChanges.mockRestore();
    getDiff.mockRestore();
    getTurnFiles.mockRestore();
  });

  return { getChanges, getDiff, getTurnFiles };
}

async function mount() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  cleanups.push(async () => {
    await act(async () => root.unmount());
    queryClient.clear();
    container.remove();
  });

  const render = (children: ReactNode, codePanelTabs?: ReactNode) =>
    act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <ChatAttachmentPanelProvider codePanelTabs={codePanelTabs}>
            {children}
          </ChatAttachmentPanelProvider>
        </QueryClientProvider>
      );
    });

  return { container, queryClient, render };
}

function chat(busy: boolean, channel: "code" | "web" = "code") {
  const props = { busy, channel };

  return (
    <>
      <CodeChangesControl {...props} sessionId="session-1" />
      <CodeChangesCard {...props} session={{ id: "session-1" }} />
    </>
  );
}

function button(container: HTMLElement, text: string) {
  return [...container.querySelectorAll("button")].find(
    (item) =>
      item.getAttribute("aria-label") === text ||
      item.textContent?.includes(text)
  );
}

test("the panel lists uncommitted files, and a click shows another file", async () => {
  codeMode();
  const { getDiff } = mockClient();
  const { container, render } = await mount();

  await render(chat(false));

  const view = await waitFor(() => button(container, "View changes"));
  // The session bar shows no branch.
  expect(container.textContent).not.toContain("fix/login");

  await act(async () => view.click());
  const all = await waitFor(() => button(container, "Uncommitted"));
  await act(async () => all.click());
  await waitFor(() => container.textContent?.includes("const after = 2;"));

  // The hunk header shows, and only the changed words are marked.
  expect(container.textContent).toContain("@@ -1 +1 @@");
  expect(
    [...container.querySelectorAll("mark")].map((mark) => mark.textContent)
  ).toEqual(["before = 1", "after = 2"]);

  // The diff route refuses a folder, so the panel never asks for one.
  expect(button(container, "new-folder/")?.disabled).toBe(true);
  expect(getDiff.mock.calls).toEqual([["session-1", "src/login.ts"]]);

  await act(async () => button(container, "logo.png")?.click());
  await waitFor(() => !container.textContent?.includes("const after = 2;"));
  expect(getDiff).toHaveBeenLastCalledWith("session-1", "logo.png");

  // The header button closes the panel again.
  await act(async () => button(container, "Changes")?.click());
  expect(button(container, "logo.png")).toBeUndefined();
});

test("a Code chat panel shows tabs in its header, and its tab closes it", async () => {
  codeMode();
  mockClient();
  const { container, render } = await mount();

  await render(chat(false), <CodeChangesTab sessionId="session-1" />);

  const open = await waitFor(() =>
    container.querySelector<HTMLButtonElement>('button[aria-label="Changes"]')
  );

  await act(async () => open.click());
  await waitFor(() => container.textContent?.includes("3 files changed"));

  // The tab takes the place of the title and the close button.
  expect(
    container.querySelector('button[aria-label="Close attachment panel"]')
  ).toBeNull();

  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('button[aria-label="Close Changes"]')
      ?.click()
  );

  expect(container.textContent).not.toContain("3 files changed");
});

test("a panel gets a tab when it opens, and closing it shows the one before", async () => {
  codeMode();
  mockClient();

  const getTerminals = spyOn(client, "listCodeTerminals").mockImplementation(
    () => new Promise(() => undefined)
  );

  cleanups.push(() => getTerminals.mockRestore());
  const { container, render } = await mount();

  const click = (label: string) =>
    act(async () =>
      container
        .querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
        ?.click()
    );

  const tabs = () =>
    [...container.querySelectorAll("aside button[aria-pressed]")].map(
      (tab) => tab.textContent
    );

  await render(
    <>
      <CodeChangesControl busy={false} channel="code" sessionId="session-1" />
      <CodeTerminalButton channel="code" sessionId="session-1" />
    </>,
    <>
      <CodeChangesTab sessionId="session-1" />
      <CodeTerminalTab sessionId="session-1" />
    </>
  );

  await click("Terminal");
  // The terminal list still loads, so it has no tab of its own yet.
  expect(tabs()).toEqual([]);

  await click("Changes");
  await waitFor(() => container.textContent?.includes("3 files changed"));
  expect(tabs().slice(0, 2)).toEqual(["Changes", "Terminal"]);

  // Hiding the panel keeps the tabs.
  await click("Changes");
  expect(container.querySelector("aside")).toBeNull();
  await click("Changes");
  expect(tabs().slice(0, 2)).toEqual(["Changes", "Terminal"]);

  await click("Close Changes");
  expect(container.querySelector("aside")).not.toBeNull();
  expect(container.textContent).not.toContain("3 files changed");
  expect(tabs()).toEqual([]);
});

test("files with the same name show their folder, and line numbers fit", async () => {
  codeMode();
  const { getChanges, getDiff } = mockClient();
  const file = { added: 1, removed: 0, untracked: false };

  getChanges.mockResolvedValue({
    ...changes,
    files: [
      { ...file, path: "apps/web/index.ts" },
      { ...file, path: "packages/db/index.ts" },
      { ...file, path: "src/login.ts" },
    ],
  });
  getDiff.mockResolvedValue({ diff: "@@ -12345 +12345 @@\n-one\n+two\n" });

  const { container, render } = await mount();
  await render(chat(false));
  await act(async () => button(container, "Changes")?.click());
  await waitFor(() => container.textContent?.includes("12345"));

  const rows = [...container.querySelectorAll("li button")].map(
    (row) => row.textContent
  );

  expect(rows[0]).toContain("apps/web/");
  expect(rows[1]).toContain("packages/db/");
  expect(rows[2]).not.toContain("src/");

  const diff = [...container.querySelectorAll<HTMLElement>("aside div")].find(
    (item) => item.style.getPropertyValue("--diff-ln")
  );

  expect(diff?.style.getPropertyValue("--diff-ln")).toContain("5ch");
});

test("the shortcut opens and closes the panel", async () => {
  codeMode();
  mockClient();
  const { container, render } = await mount();

  await render(chat(false));

  // The fake user agent is not a Mac, so Ctrl is the primary key.
  const press = () =>
    act(async () => {
      window.dispatchEvent(
        new window.KeyboardEvent("keydown", {
          ctrlKey: true,
          key: "D",
          shiftKey: true,
        })
      );
    });

  await press();
  await waitFor(() => button(container, "login.ts"));

  await press();
  expect(button(container, "login.ts")).toBeUndefined();
});

test("the changes are read again when a turn ends", async () => {
  codeMode();
  const { getChanges } = mockClient();
  const { container, render } = await mount();

  // The card alone, so no other read hides a missing one.
  const card = (busy: boolean) => (
    <CodeChangesCard busy={busy} channel="code" session={{ id: "session-1" }} />
  );

  await render(card(false));
  await waitFor(() => container.textContent?.includes("2 files changed"));

  getChanges.mockResolvedValue({
    ...changes,
    turn: { added: 3, files: 3, removed: 0 },
  });
  await render(card(true));
  expect(getChanges).toHaveBeenCalledTimes(1);

  await render(card(false));
  await waitFor(() => container.textContent?.includes("3 files changed"));
  expect(getChanges).toHaveBeenCalledTimes(2);
});

test("the card is hidden while the agent works", async () => {
  codeMode();
  mockClient();
  const { container, render } = await mount();

  await render(chat(false));
  await waitFor(() => button(container, "View changes"));

  await render(chat(true));
  expect(button(container, "View changes")).toBeUndefined();
});

test("the card counts the last turn, not every uncommitted change", async () => {
  codeMode();
  const { getChanges } = mockClient();
  const { container, queryClient, render } = await mount();

  await render(chat(false));
  await waitFor(() => button(container, "View changes"));
  expect(container.textContent).toContain("+7 −1");
  expect(container.textContent).not.toContain("+18");

  for (const turn of [null, { added: 0, files: 0, removed: 0 }]) {
    getChanges.mockResolvedValue({ ...changes, turn });
    await act(() =>
      queryClient.refetchQueries({ queryKey: ["codeSessionChanges"] })
    );
    await waitFor(() => !button(container, "View changes"));
  }
});

test("a failed read does not leave the turn before on the card", async () => {
  codeMode();
  const { getChanges } = mockClient();
  const { container, render } = await mount();

  await render(chat(false));
  await waitFor(() => button(container, "View changes"));

  await render(chat(true));
  getChanges.mockRejectedValue(new NakamaApiError("Timed out", 504));
  const reads = getChanges.mock.calls.length;
  await render(chat(false));
  await waitFor(() => getChanges.mock.calls.length > reads);
  await act(() => Bun.sleep(10));

  expect(container.textContent).not.toContain("+7");
});

test("the card opens the last turn's files, also when they are committed", async () => {
  codeMode();
  const { getChanges, getDiff } = mockClient();
  getChanges.mockResolvedValue({ ...changes, added: 0, files: [], removed: 0 });
  const { container, render } = await mount();

  await render(chat(false));

  const view = await waitFor(() => button(container, "View changes"));
  await act(async () => view.click());
  await waitFor(() => container.textContent?.includes("const turn = 1;"));
  expect(getDiff).not.toHaveBeenCalled();

  await act(async () => button(container, "big.ts")?.click());
  expect(container.textContent).not.toContain("const turn = 1;");

  await act(async () => button(container, "Uncommitted")?.click());
  expect(button(container, "turn.ts")).toBeUndefined();

  // The card asks for the last turn again.
  await act(async () => button(container, "View changes")?.click());
  await waitFor(() => button(container, "turn.ts"));

  // The next turn has other files.
  await render(chat(true));
  await waitFor(() => !button(container, "turn.ts"));
});

test("the open panel keeps its files after a timeout, but not after a refusal", async () => {
  codeMode();
  const { getChanges } = mockClient();
  const { container, queryClient, render } = await mount();

  await render(chat(false));
  await act(async () => button(container, "Changes")?.click());
  await waitFor(() => button(container, "login.ts"));

  const refresh = () =>
    act(() => queryClient.refetchQueries({ queryKey: ["codeSessionChanges"] }));

  getChanges.mockRejectedValue(new NakamaApiError("Timed out", 504));
  await refresh();
  await act(() => Bun.sleep(10));
  expect(button(container, "login.ts")).toBeDefined();

  getChanges.mockRejectedValue(new NakamaApiError("Project is gone", 409));
  await refresh();
  await waitFor(() => !button(container, "login.ts"));
});

test("a failed read shows its error in the panel and can be tried again", async () => {
  codeMode();
  const { getChanges } = mockClient();
  getChanges.mockRejectedValue(
    new NakamaApiError("This project is not a Git repository.", 409)
  );
  const { container, render } = await mount();

  await render(chat(false));
  await act(async () => button(container, "Changes")?.click());

  const retry = await waitFor(() => button(container, "Try again"));
  expect(button(container, "login.ts")).toBeUndefined();
  expect(button(container, "View changes")).toBeUndefined();

  getChanges.mockResolvedValue(changes);
  await act(async () => retry.click());
  await waitFor(() => button(container, "login.ts"));
});

test("an agent chat asks for no changes", async () => {
  codeMode();
  const { getChanges } = mockClient();
  const { container, render } = await mount();

  await render(chat(false, "web"));
  await act(() => Bun.sleep(20));

  expect(getChanges).not.toHaveBeenCalled();
  expect(button(container, "Changes")).toBeUndefined();
});

test("only a last reply that used a tool gets the footer", async () => {
  const { container, render } = await mount();

  const list = (messages: ChatListItem[]) => (
    <MemoryRouter>
      <ThemeProvider>
        <AuthContext.Provider
          value={
            /* SAFETY: the list reads only the active org and user. */
            {
              activeOrg: { role: "member" },
              user: { id: "u", isPlatformAdmin: false },
            } as AuthContextValue
          }
        >
          <VirtuosoMockContext.Provider
            value={{ itemHeight: 100, viewportHeight: 2000 }}
          >
            <ChatMessageList lastWorkFooter="FOOTER" messages={messages} />
          </VirtuosoMockContext.Provider>
        </AuthContext.Provider>
      </ThemeProvider>
    </MemoryRouter>
  );

  const work: ChatListItem[] = [
    { content: "Fix it", id: "u1", role: "user" },
    { content: "", id: "t1", role: "tool", tool: "edit_file" },
    { content: "Fixed.", id: "a1", role: "assistant" },
  ];

  await render(list(work));
  await waitFor(() => container.textContent?.includes("FOOTER"));

  await render(
    list([
      ...work,
      { content: "Thanks", id: "u2", role: "user" },
      { content: "Any time.", id: "a2", role: "assistant" },
    ])
  );
  await waitFor(() => container.textContent?.includes("Any time."));
  expect(container.textContent).not.toContain("FOOTER");
});
