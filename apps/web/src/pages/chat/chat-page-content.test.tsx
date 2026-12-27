import { afterEach, expect, spyOn, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { ClosedPanelOnly } from "@/components/chat/attachment-detail-panel";
import { ChatAttachmentPanelProvider } from "@/context/chat-attachment-panel-context";
import type { ChatAttachmentPanelContextValue } from "@/context/chat-attachment-panel-context-shared";
import { useChatAttachmentPanel } from "@/context/use-chat-attachment-panel";
import { client } from "@/lib/client";
import { CodeSidePanelButton } from "@/pages/chat/chat-page-content";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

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

async function mount() {
  codeMode();

  const changes = spyOn(client, "getCodeSessionChanges").mockResolvedValue({
    added: 0,
    branch: "main",
    files: [],
    removed: 0,
    turn: null,
  });

  let panel: ChatAttachmentPanelContextValue | null = null;

  function Probe() {
    panel = useChatAttachmentPanel();

    return null;
  }

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  cleanups.push(async () => {
    changes.mockRestore();
    await act(async () => root.unmount());
    container.remove();
  });

  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <ChatAttachmentPanelProvider
            codePanelTabs={<span />}
            sidePanelToggle={<CodeSidePanelButton sessionId="s1" />}
          >
            <Probe />
            <ClosedPanelOnly>
              <CodeSidePanelButton sessionId="s1" />
            </ClosedPanelOnly>
          </ChatAttachmentPanelProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );
  });

  const current = () => {
    if (!panel) {
      throw new Error("panel not mounted");
    }

    return panel;
  };

  const clickSidePanel = () =>
    act(async () =>
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Side panel"]')
        ?.click()
    );

  /** For each Side panel button: whether it is in the open panel. */
  const buttonsInPanel = () =>
    [...container.querySelectorAll('button[aria-label="Side panel"]')].map(
      (item) => item.closest("aside") !== null
    );

  return { buttonsInPanel, clickSidePanel, container, panel: current };
}

test("Side panel opens the panel list from the Changes tab, then closes it", async () => {
  const { clickSidePanel, panel } = await mount();

  act(() =>
    panel().show({ content: null, id: "code-changes", title: "Changes" })
  );
  await clickSidePanel();

  expect(panel().activeId).toBe("code-panels");

  await clickSidePanel();

  expect(panel().isOpen).toBe(false);
});

test("Side panel closes a panel that is not a Code tab", async () => {
  const { clickSidePanel, panel } = await mount();

  act(() =>
    panel().show({ content: null, id: "code-simulator", title: "Simulator" })
  );
  await clickSidePanel();

  expect(panel().isOpen).toBe(false);
});

for (const id of ["code-panels", "code-changes", "code-simulator"]) {
  test(`the one Side panel button moves into the open ${id} panel`, async () => {
    const { buttonsInPanel, container, panel } = await mount();
    expect(buttonsInPanel()).toEqual([false]);

    act(() => panel().show({ content: null, id, title: id }));
    expect(buttonsInPanel()).toEqual([true]);
    expect(
      container.querySelector('button[aria-label="Close attachment panel"]')
    ).toBeNull();

    act(() => panel().hide());
    expect(buttonsInPanel()).toEqual([false]);
  });
}
