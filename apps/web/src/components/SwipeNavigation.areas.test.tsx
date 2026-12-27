import { expect, spyOn, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode, useState } from "react";
import { createPortal } from "react-dom";
import { useShowTerminalPanel } from "@/components/CodeModeTerminal";
import { CodeBrowserPanel } from "@/components/chat/code-browser-panel";
import { useShowSimulatorPanel } from "@/components/chat/code-simulator-panel";
import {
  cleanups,
  renderPage,
  replaceProperty,
  setUpSwipeTests,
} from "@/components/swipe-navigation-test-page";
import { ChatAttachmentPanelContext } from "@/context/chat-attachment-panel-context-shared";
import { client } from "@/lib/client";

setUpSwipeTests();

test("a gesture inside a no-swipe area does nothing", async () => {
  const app = await renderPage({
    children: (
      <div data-no-swipe="">
        <span />
      </div>
    ),
  });

  await app.drag(-200, { target: app.container.querySelector("span")! });
  await app.lift();
  expect(app.shown()).toBe(0);
  expect(app.route()).toBe("/two");

  await app.drag(-140);
  await app.lift();
  expect(app.route()).toBe("/one");
});

test("a dialog in a portal does not navigate", async () => {
  const app = await renderPage({
    children: createPortal(<div role="dialog" />, document.body),
  });

  await app.drag(-200, { target: document.querySelector("[role=dialog]")! });
  await app.lift();
  expect(app.shown()).toBe(0);
  expect(app.route()).toBe("/two");

  await app.drag(-140);
  await app.lift();
  expect(app.route()).toBe("/one");
});

function PanelHost({ children }: { children: ReactNode }) {
  const [panel, setPanel] = useState<ReactNode>(null);

  return (
    <ChatAttachmentPanelContext.Provider
      value={{
        activeId: null,
        hide: () => {},
        isFullscreen: false,
        isOpen: false,
        requestRestore: () => () => {},
        show: ({ content }) => setPanel(content),
        update: () => {},
      }}
    >
      {children}
      <section data-panel="">{panel}</section>
    </ChatAttachmentPanelContext.Provider>
  );
}

function OpenSimulator() {
  const show = useShowSimulatorPanel("s");

  return (
    <button aria-label="Simulator" onClick={() => show?.()} type="button" />
  );
}

function OpenTerminal() {
  const show = useShowTerminalPanel("s");

  return <button aria-label="Terminal" onClick={() => show()} type="button" />;
}

const PANELS = [
  {
    name: "browser",
    panel: (
      <CodeBrowserPanel
        openError=""
        previewUrl="http://127.0.0.1:5173/"
        sessionId="s"
      />
    ),
  },
  {
    name: "Simulator",
    panel: <OpenSimulator />,
  },
  {
    name: "terminal",
    panel: <OpenTerminal />,
  },
];

for (const { name, panel } of PANELS) {
  test(`a gesture on the ${name} panel does nothing`, async () => {
    replaceProperty(process.env, "VITE_CODE_MODE", "1");
    replaceProperty(globalThis, "localStorage", window.localStorage);
    replaceProperty(globalThis, "navigator", {
      userAgent: "Mozilla/5.0 (Macintosh) Electron/45.0.0",
    });

    const spy = spyOn(client, "listCodeTerminals").mockReturnValue(
      new Promise(() => {})
    );

    cleanups.push(() => spy.mockRestore());

    const app = await renderPage({
      children: (
        <QueryClientProvider client={new QueryClient()}>
          <PanelHost>{panel}</PanelHost>
        </QueryClientProvider>
      ),
    });

    const open = app.main.querySelector<HTMLElement>(
      ":scope > [aria-label=Simulator], :scope > [aria-label=Terminal]"
    );

    await act(async () => open?.click());

    const target = open
      ? app.main.querySelector("[data-panel] > *")
      : app.main.querySelector("[aria-label=Browser]");

    await app.drag(-200, { target: target!.firstElementChild! });
    await app.lift();
    expect(app.shown()).toBe(0);
    expect(app.route()).toBe("/two");

    await app.drag(-140);
    await app.lift();
    expect(app.route()).toBe("/one");
  });
}

async function renderScroller(children: ReactNode, scrollLeft: number) {
  const app = await renderPage({ children });
  const scroller = app.main.firstElementChild!;

  Object.defineProperties(scroller, {
    clientWidth: { value: 200 },
    scrollLeft: { value: scrollLeft, writable: true },
    scrollWidth: { value: 500 },
  });

  return { ...app, scroller, target: scroller.firstElementChild ?? scroller };
}

const TABLE = (
  <div style={{ overflowX: "auto" }}>
    <span />
  </div>
);

const SCROLLERS = [
  { children: TABLE, name: "a table in the middle", page: "/two", x: 100 },
  { children: TABLE, name: "a table at its left edge", page: "/one", x: 0 },
  { children: <input />, name: "a long input", page: "/two", x: 100 },
  {
    children: (
      <div style={{ overflowX: "hidden" }}>
        <span />
      </div>
    ),
    name: "clipped content",
    page: "/one",
    x: 100,
  },
];

for (const { children, name, page, x } of SCROLLERS) {
  test(`a back swipe on ${name} ends on ${page}`, async () => {
    const app = await renderScroller(children, x);

    await app.drag(-200, { target: app.target });
    await app.lift();
    expect(app.shown() > 0).toBe(page === "/one");
    expect(app.route()).toBe(page);
  });
}

test("a table at its right edge lets only a forward swipe navigate", async () => {
  const app = await renderScroller(TABLE, 300);

  await app.drag(-200, { target: app.target });
  await app.lift();
  expect(app.route()).toBe("/two");

  await app.drag(200, { target: app.target });
  await app.lift();
  expect(app.route()).toBe("/three");
});

test("a gesture that began as a scroll does not navigate at the edge", async () => {
  const app = await renderScroller(TABLE, 40);

  await app.drag(-40, { target: app.target });
  app.scroller.scrollLeft = 0;
  await app.wheel(-20, { after: 900, target: app.target });
  await app.drag(-200, { target: app.target });
  await app.lift();
  expect(app.shown()).toBe(0);
  expect(app.route()).toBe("/two");

  await app.drag(-200, { target: app.target });
  await app.lift();
  expect(app.route()).toBe("/one");
});

test("a flick that scrolls a table to its edge before the wheel event does not navigate", async () => {
  const app = await renderScroller(TABLE, 20);

  const scroll = () =>
    act(async () => {
      app.scroller.dispatchEvent(new window.Event("scroll"));
    });

  await scroll();
  app.scroller.scrollLeft = 0;
  await app.wheel(-40, { target: app.target });
  await scroll();
  await app.drag(-200, { target: app.target });
  await app.lift();
  expect(app.shown()).toBe(0);
  expect(app.route()).toBe("/two");

  await app.drag(-140, { target: app.target });
  await scroll();
  await app.lift();
  expect(app.route()).toBe("/one");
});

for (const { name, page, without } of [
  { name: "the macOS app", page: "/one", without: undefined },
  { name: "a browser", page: "/two", without: "nakamaDesktop" },
  { name: "an older desktop app", page: "/two", without: "onScrollEnd" },
] as const) {
  test(`in ${name} a back swipe in the main area ends on ${page}`, async () => {
    replaceProperty(globalThis, "localStorage", window.localStorage);

    const spy = spyOn(globalThis, "fetch").mockReturnValue(
      new Promise(() => {})
    );

    cleanups.push(() => spy.mockRestore());

    const app = await renderPage({ layout: true, without });

    expect(app.overlay === null).toBe(without !== undefined);

    await app.drag(-200, { target: app.container.querySelector("nav")! });
    await app.lift();
    expect(app.route()).toBe("/two");

    await app.drag(-200, {
      target: app.container.querySelector("#main-content")!,
    });
    await app.lift();
    expect(app.route()).toBe(page);
  });
}
