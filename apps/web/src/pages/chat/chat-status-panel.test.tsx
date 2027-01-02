import { afterEach, expect, spyOn, test } from "bun:test";
import type {
  CodePullRequestDetail,
  ProfileSummary,
} from "@nakama/core/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { ChatAttachmentPanelProvider } from "@/context/chat-attachment-panel-context";
import { CodeArtifactSessionContext } from "@/context/chat-attachment-panel-context-shared";
import { client } from "@/lib/client";
import {
  ChatStatusButton,
  ChatStatusProvider,
  ChatStatusShortcut,
} from "@/pages/chat/chat-status-panel";
import { PULL_REQUEST, waitFor } from "@/pages/code-pull-request-test-helpers";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

async function renderStatus(codeSessionId?: string, profile?: ProfileSummary) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  await act(async () => {
    root.render(
      <MemoryRouter>
        <CodeArtifactSessionContext.Provider value={codeSessionId}>
          <QueryClientProvider
            client={
              new QueryClient({ defaultOptions: { queries: { retry: false } } })
            }
          >
            <AuthContext.Provider
              value={
                /* SAFETY: the status panel reads only the active org and user. */
                {
                  activeOrg: { role: "member" },
                  user: { id: "u", isPlatformAdmin: false },
                } as AuthContextValue
              }
            >
              <ChatStatusProvider
                data={{
                  busy: false,
                  channel: "web",
                  contextUsage: null,
                  messages: [],
                  modelLabel: "Model",
                  profile,
                  profileId: "profile-1",
                }}
              >
                <ChatAttachmentPanelProvider>
                  <ChatStatusShortcut />
                  <ChatStatusButton />
                  <div role="dialog">
                    <input aria-label="Dialog field" />
                  </div>
                </ChatAttachmentPanelProvider>
              </ChatStatusProvider>
            </AuthContext.Provider>
          </QueryClientProvider>
        </CodeArtifactSessionContext.Provider>
      </MemoryRouter>
    );
  });

  const button = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Chat status"]'
  );

  if (!button) {
    throw new Error("Chat status button not found");
  }

  return { button, container };
}

async function press(
  target: EventTarget,
  init: KeyboardEventInit
): Promise<KeyboardEvent> {
  const isMac = navigator.userAgent.includes("Mac");

  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    ctrlKey: !isMac,
    metaKey: isMac,
    shiftKey: true,
    ...init,
  });

  await act(async () => {
    target.dispatchEvent(event);
  });

  return event;
}

test("the shortcut matches the physical S key on any layout", async () => {
  const { button } = await renderStatus();

  // A Russian layout reports "ы" for the S key.
  const event = await press(document.body, { code: "KeyS", key: "ы" });

  expect(event.defaultPrevented).toBe(true);
  expect(button.getAttribute("aria-pressed")).toBe("true");

  await press(document.body, { code: "KeyS", key: "ы" });

  expect(button.getAttribute("aria-pressed")).toBe("false");
});

test("a held key toggles the panel once", async () => {
  const { button } = await renderStatus();

  await press(document.body, { code: "KeyS", key: "S" });

  const repeat = await press(document.body, {
    code: "KeyS",
    key: "S",
    repeat: true,
  });

  expect(repeat.defaultPrevented).toBe(true);
  expect(button.getAttribute("aria-pressed")).toBe("true");
});

test("the shortcut leaves keys in a dialog alone", async () => {
  const { button, container } = await renderStatus();
  const field = container.querySelector("input");

  if (!field) {
    throw new Error("Dialog field not found");
  }

  const event = await press(field, { code: "KeyS", key: "S" });

  expect(event.defaultPrevented).toBe(false);
  expect(button.getAttribute("aria-pressed")).toBe("false");
});

/** Opens the panel of code chat "s1", which has `url` as its pull request. */
async function openCodeStatus(
  url: string | null,
  pullRequest: CodePullRequestDetail = PULL_REQUEST
) {
  const read = spyOn(client, "getCodePullRequest").mockResolvedValue({
    pullRequest,
    status: "ready",
  });

  const spies = [
    read,
    spyOn(client, "listCodeProjects").mockResolvedValue({
      projects: [
        {
          absolutePath: "/repo",
          branch: "main",
          isGit: true,
          name: "app",
          path: "/repo",
        },
      ],
    }),
    spyOn(client, "listCodeSessions").mockResolvedValue({
      sessions: [
        {
          active: false,
          branchMessageIndex: null,
          channel: "code",
          createdAt: "2026-01-01T00:00:00Z",
          id: "s1",
          messageCount: 1,
          parentSessionId: null,
          pinned: false,
          preview: null,
          profileId: "profile-1",
          pullRequestUrl: url,
          sortPosition: null,
          title: null,
          updatedAt: "2026-01-01T00:00:00Z",
        },
      ],
    }),
  ];

  cleanups.push(() => {
    for (const spy of spies) {
      spy.mockRestore();
    }
  });

  const { button, container } = await renderStatus("s1");

  await act(async () => button.click());

  return { container, read };
}

test("a code chat shows its pull request with the state of its checks", async () => {
  const { container, read } = await openCodeStatus(PULL_REQUEST.url);

  const link = await waitFor(() =>
    container.querySelector('a[href="/pull-requests/1"]')
  );

  expect(read.mock.calls[0]?.slice(0, 2)).toEqual(["/repo", 1]);
  expect(link.textContent).toBe(PULL_REQUEST.title);

  const section = link.closest("section");

  expect(section?.textContent).toContain("1 check failed");
  expect(section?.textContent).toContain(PULL_REQUEST.author);
  expect(
    section?.querySelector(`a[href="${PULL_REQUEST.url}"]`)
  ).not.toBeNull();
});

test("a pull request of another repository does not show the project's own one", async () => {
  const url = "https://github.com/other/lib/pull/1";
  const { container } = await openCodeStatus(url);

  const section = await waitFor(() => {
    const found = container
      .querySelector(`a[href="${url}"]`)
      ?.closest("section");

    return found?.textContent?.includes("other/lib #1") ? found : null;
  });

  expect(section.textContent).not.toContain(PULL_REQUEST.title);
  expect(section.querySelector('a[href^="/pull-requests"]')).toBeNull();
});

test("a merged pull request shows as merged, not with its old checks", async () => {
  const { container } = await openCodeStatus(PULL_REQUEST.url, {
    ...PULL_REQUEST,
    state: "merged",
  });

  const link = await waitFor(() =>
    container.querySelector('a[href="/pull-requests/1"]')
  );

  const text = link.closest("section")?.textContent;

  expect(text).toContain("Merged");
  expect(text).not.toContain("check failed");
});

/** Opens the panel for user "u" on an agent that `ownerUserId` owns. */
async function openAgentStatus(ownerUserId: string) {
  const { button, container } = await renderStatus(
    undefined,
    /* SAFETY: the agent row reads only these fields. */
    {
      id: "profile-1",
      isSuper: false,
      name: "Theo",
      ownerUserId,
      sharedWithTeam: true,
    } as ProfileSummary
  );

  await act(async () => button.click());

  return container;
}

test("the agent row opens the agent page", async () => {
  const container = await openAgentStatus("u");
  const link = container.querySelector('a[href="/profiles?profile=profile-1"]');

  expect(link?.textContent).toContain("Theo");
});

test("the agent row is not a link for a member who cannot manage the agent", async () => {
  const container = await openAgentStatus("someone-else");

  expect(container.textContent).toContain("Theo");
  expect(container.querySelector('a[href^="/profiles"]')).toBeNull();
});
