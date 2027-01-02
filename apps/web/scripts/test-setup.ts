import { afterAll } from "bun:test";
import { Window } from "happy-dom";

// With this, React's development build times renders and reads every prop. That
// hides a query result with a missed update, which the production build shows.
Reflect.deleteProperty(console, "timeStamp");

// Base UI chooses its layout hook at import time, before individual tests run.
const dom = new Window({ url: "http://localhost" });

const globals = {
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
  DOMRect: dom.DOMRect,
  DocumentFragment: dom.DocumentFragment,
  document: dom.document,
  Element: dom.Element,
  FileReader: dom.FileReader,
  getComputedStyle: dom.getComputedStyle.bind(dom),
  HTMLElement: dom.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  KeyboardEvent: dom.KeyboardEvent,
  MouseEvent: dom.MouseEvent,
  MutationObserver: dom.MutationObserver,
  Node: dom.Node,
  navigator: dom.navigator,
  ResizeObserver: dom.ResizeObserver,
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  window: dom,
};

for (const [key, value] of Object.entries(globals)) {
  Object.defineProperty(globalThis, key, {
    configurable: true,
    value,
    writable: true,
  });
}

// Keep the globals: React can still have work queued when a file's last test
// ends, and it reads `window`. Taking them away failed the run with "window is
// not defined", but only when the shuffled order put such a test last.
afterAll(() => {
  dom.happyDOM.abort();
});
