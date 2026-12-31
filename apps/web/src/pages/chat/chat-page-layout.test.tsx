import { afterEach, expect, spyOn, test } from "bun:test";
import type { ProfileSummary, SessionSummary } from "@nakama/core/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { client } from "@/lib/client";
import { ChatSessionBar } from "@/pages/chat/chat-page-layout";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

async function waitFor<T>(find: () => T | null | undefined): Promise<T> {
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

// SAFETY: the bar reads only the fields set here.
const profile = { id: "p1", name: "Ada" } as ProfileSummary;

async function renderBar(summary: SessionSummary) {
  const getSession = spyOn(client, "getSession").mockResolvedValue(summary);

  const spies = [
    // The history list leaves out code chats.
    spyOn(client, "listSessions").mockResolvedValue({
      nextCursor: null,
      sessions: [],
    }),
    getSession,
  ];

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
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <ChatSessionBar
            cognito={false}
            profile={profile}
            profileId="p1"
            sessionId={summary.id}
          />
        </MemoryRouter>
      </QueryClientProvider>
    );
  });

  return { container, getSession };
}

function summaryFor(title: string | null): SessionSummary {
  // SAFETY: the bar reads only id and title of a summary.
  return { id: "s1", profileId: "p1", title } as SessionSummary;
}

test("a code chat, which the history list leaves out, shows its generated title", async () => {
  codeMode();

  const { container } = await renderBar(summaryFor("Fix the login redirect"));

  const heading = await waitFor(() =>
    container.querySelector("h1")?.textContent === "Fix the login redirect"
      ? container.querySelector("h1")
      : null
  );

  expect(heading.textContent).toBe("Fix the login redirect");
});

test("Code mode leaves the profile avatar out of the chat header", async () => {
  codeMode();

  const { container } = await renderBar(summaryFor(null));

  expect(container.querySelector("h1")?.textContent).toBe("New chat");
  expect(container.querySelector("img")).toBeNull();
});

test("agent mode keeps the profile avatar in the chat header", async () => {
  const { container } = await renderBar(summaryFor(null));

  expect(container.querySelector("img")).not.toBeNull();
});

test("agent mode does not ask for a new chat the full history list lacks", async () => {
  const { container, getSession } = await renderBar(summaryFor(null));

  await act(() => Bun.sleep(30));

  expect(container.querySelector("h1")?.textContent).toBe("New chat");
  expect(getSession).not.toHaveBeenCalled();
});

test("only the dots open the chat menu, not the title", async () => {
  const { container } = await renderBar(summaryFor(null));
  const heading = container.querySelector("h1")!;

  expect(heading.closest("button")).toBeNull();
  await act(async () => heading.click());
  expect(document.querySelector('[role="menu"]')).toBeNull();

  const dots = container.querySelector<HTMLButtonElement>(
    'button[aria-haspopup="menu"]'
  )!;

  await act(async () => dots.click());
  expect(
    await waitFor(() => document.querySelector('[role="menu"]'))
  ).not.toBeNull();
});

/** The app header, which takes the chat's controls on a phone. */
function headerSlot() {
  const slot = document.createElement("div");
  slot.setAttribute("data-page-header-actions", "");
  document.body.append(slot);
  cleanups.push(() => slot.remove());

  return slot;
}

test("the app header gets a new chat link and the chat menu on a phone", async () => {
  const slot = headerSlot();
  await renderBar(summaryFor("Weekly stock count"));

  expect(
    slot.querySelector('[aria-label="New chat"]')?.getAttribute("href")
  ).toContain("/chat");

  const menu = slot.querySelector<HTMLElement>(
    '[aria-label="More chat actions"]'
  );

  await act(async () => menu?.click());

  const items = await waitFor(() => {
    const found = [...document.querySelectorAll('[role="menuitem"]')];

    return found.length > 0 ? found : null;
  });

  expect(items.map((item) => item.textContent)).toContain("Rename");
});

test("Code mode leaves the app header as it is", async () => {
  const slot = headerSlot();
  codeMode();
  await renderBar(summaryFor("Fix the build"));

  expect(slot.childElementCount).toBe(0);
});
