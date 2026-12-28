import { afterEach, expect, spyOn, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { Link, MemoryRouter } from "react-router-dom";
import { GroupRecents } from "@/components/agent-groups/group-recents";
import { RecentChats } from "@/components/SidebarRecentChats";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { client } from "@/lib/client";
import { queryKeys } from "@/lib/query-keys";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

const chat = (id: string, title: string, pinned: boolean) => ({
  id,
  pinned,
  profileId: "p1",
  sortPosition: null,
  title,
  updatedAt: "2026-01-01T00:00:00.000Z",
});

const CHATS = [
  chat("s1", "Weekly meeting", true),
  chat("s2", "Meeting notes", false),
  chat("s3", "Fix login", false),
];

async function render(ui: ReactElement, queryClient: QueryClient) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider
          value={
            /* SAFETY: the lists read only activeOrg. */
            { activeOrg: null } as AuthContextValue
          }
        >
          <MemoryRouter>{ui}</MemoryRouter>
        </AuthContext.Provider>
      </QueryClientProvider>
    )
  );

  return container;
}

async function search(container: HTMLElement, text: string) {
  const input = container.querySelector<HTMLInputElement>(
    'input[aria-label="Search chats"]'
  );

  if (!input) {
    throw new Error("Expected the search field.");
  }

  await act(async () => {
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(input),
      "value"
    )?.set?.call(input, text);
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
}

const titles = (container: HTMLElement) =>
  [...container.querySelectorAll(".sidebar-chat-title")].map(
    (node) => node.textContent
  );

async function waitForTitles(container: HTMLElement, expected: string[]) {
  const deadline = Date.now() + 3000;

  while (Date.now() < deadline) {
    if (Bun.deepEquals(titles(container), expected)) {
      return;
    }

    await act(() => Bun.sleep(0));
  }

  expect(titles(container)).toEqual(expected);
}

const headings = (container: HTMLElement) =>
  [...container.querySelectorAll(".sidebar-nav-group-label")].map(
    (node) => node.textContent
  );

test("an agent's chat search finds pinned chats and shows one list", async () => {
  const listSessions = spyOn(client, "listSessions").mockImplementation(
    async (_profileId, _channel, options) => ({
      nextCursor: null,
      // SAFETY: the list reads only these fields of a session.
      sessions: CHATS.filter(({ title }) =>
        title.toLowerCase().includes(options?.query ?? "")
      ) as never,
    })
  );

  cleanups.push(() => listSessions.mockRestore());

  const queryClient = new QueryClient();
  queryClient.setQueryData(queryKeys.profiles.all, [{ id: "p1" }]);

  const container = await render(<RecentChats />, queryClient);
  await waitForTitles(container, [
    "Weekly meeting",
    "Meeting notes",
    "Fix login",
  ]);
  expect(headings(container)).toEqual(["Pinned", "Recents"]);

  await search(container, "meeting");
  await waitForTitles(container, ["Weekly meeting", "Meeting notes"]);
  expect(headings(container)).toEqual([]);
});

test("a group's search finds pinned sessions and shows one list", async () => {
  const listGroupSessions = spyOn(
    client,
    "listAgentGroupSessions"
  ).mockResolvedValue(
    // SAFETY: the list reads only these fields of a session.
    { sessions: CHATS } as never
  );

  cleanups.push(() => listGroupSessions.mockRestore());

  const container = await render(
    <GroupRecents groupId="g1" />,
    new QueryClient()
  );

  await waitForTitles(container, [
    "Weekly meeting",
    "Meeting notes",
    "Fix login",
  ]);

  await search(container, "meeting");
  await waitForTitles(container, ["Weekly meeting", "Meeting notes"]);
  expect(headings(container)).toEqual([]);
});

test("an agent's pinned chats all have the same indent", async () => {
  const listSessions = spyOn(client, "listSessions").mockResolvedValue({
    nextCursor: null,
    // SAFETY: the list reads only these fields of a session.
    sessions: [
      chat("s1", "Weekly meeting", true),
      chat("s2", "Meeting notes", true),
      chat("s3", "Fix login", true),
    ] as never,
  });

  cleanups.push(() => listSessions.mockRestore());

  const queryClient = new QueryClient();
  queryClient.setQueryData(queryKeys.profiles.all, [{ id: "p1" }]);

  const container = await render(<RecentChats />, queryClient);
  await waitForTitles(container, [
    "Weekly meeting",
    "Meeting notes",
    "Fix login",
  ]);

  expect(container.querySelectorAll(".pl-3")).toHaveLength(0);
});

test("a search can be cleared after a switch to an agent with no chats", async () => {
  const listSessions = spyOn(client, "listSessions").mockImplementation(
    async (profileId, _channel, options) => ({
      nextCursor: null,
      // SAFETY: the list reads only these fields of a session.
      sessions: CHATS.filter(
        ({ title }) =>
          profileId === "p1" &&
          title.toLowerCase().includes(options?.query ?? "")
      ) as never,
    })
  );

  cleanups.push(() => listSessions.mockRestore());

  const queryClient = new QueryClient();
  queryClient.setQueryData(queryKeys.profiles.all, [
    { id: "p1" },
    { id: "p2" },
  ]);

  const container = await render(
    <>
      <Link to="/chat?profile=p2">Other agent</Link>
      <RecentChats />
    </>,
    queryClient
  );

  await waitForTitles(container, [
    "Weekly meeting",
    "Meeting notes",
    "Fix login",
  ]);
  await search(container, "meeting");
  await waitForTitles(container, ["Weekly meeting", "Meeting notes"]);

  await act(async () => container.querySelector("a")?.click());
  await waitForTitles(container, []);
  await search(container, "");

  expect(headings(container)).toEqual(["Recents"]);
});

test("a group's search can be cleared after its last session is deleted", async () => {
  const listGroupSessions = spyOn(
    client,
    "listAgentGroupSessions"
  ).mockResolvedValue(
    // SAFETY: the list reads only these fields of a session.
    { sessions: CHATS } as never
  );

  cleanups.push(() => listGroupSessions.mockRestore());

  const queryClient = new QueryClient();
  const container = await render(<GroupRecents groupId="g1" />, queryClient);

  await waitForTitles(container, [
    "Weekly meeting",
    "Meeting notes",
    "Fix login",
  ]);
  await search(container, "meeting");
  await waitForTitles(container, ["Weekly meeting", "Meeting notes"]);

  listGroupSessions.mockResolvedValue({ sessions: [] });
  await act(() =>
    queryClient.invalidateQueries({
      queryKey: queryKeys.agentGroups.sessions("g1"),
    })
  );
  await waitForTitles(container, []);
  await search(container, "");

  expect(headings(container)).toEqual(["Recents"]);
});
