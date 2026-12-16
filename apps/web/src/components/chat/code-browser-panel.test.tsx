import { afterEach, expect, mock, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { CodeBrowserPanel } from "./code-browser-panel";

afterEach(() => {
  document.body.replaceChildren();
  window.nakamaDesktop = undefined;
});

function button(name: string) {
  return [...document.querySelectorAll("button")].find(
    (element) => element.textContent === name
  );
}

test("Stop closes this chat's browser and ends the frames", async () => {
  const bridge = mock((action: string) =>
    Promise.resolve(action === "frame" ? "data:image/jpeg;base64,AA==" : null)
  );

  window.nakamaDesktop = {
    codeBrowser: bridge,
    pickFolder: () => Promise.resolve(null),
    showInFolder: () => Promise.resolve(),
  };

  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);

  await act(async () => {
    root.render(
      <CodeBrowserPanel
        openError=""
        previewUrl="http://127.0.0.1:5173/preview-test"
        sessionId="chat-a"
      />
    );
  });
  await act(() => Bun.sleep(250));

  expect(element.textContent).toContain("127.0.0.1:5173");
  expect(document.querySelector("img")).not.toBeNull();

  await act(async () => {
    button("Stop")?.click();
  });

  expect(bridge).toHaveBeenCalledWith("close", "chat-a", undefined);
  expect(button("Take control")).toBeUndefined();
  expect(document.querySelector("img")).toBeNull();
  expect(document.querySelector("[role=alert]")).not.toBeNull();

  const frames = bridge.mock.calls.filter(([action]) => action === "frame");

  await act(() => Bun.sleep(450));

  expect(bridge.mock.calls.filter(([action]) => action === "frame")).toEqual(
    frames
  );

  act(() => root.unmount());
});

test("Enter goes to the browser while the user has control", async () => {
  const bridge = mock((action: string) =>
    Promise.resolve(action === "frame" ? "data:image/jpeg;base64,AA==" : null)
  );

  window.nakamaDesktop = {
    codeBrowser: bridge,
    pickFolder: () => Promise.resolve(null),
    showInFolder: () => Promise.resolve(),
  };

  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);

  await act(async () => {
    root.render(
      <CodeBrowserPanel
        openError=""
        previewUrl="http://127.0.0.1:5173/"
        sessionId="chat-a"
      />
    );
  });
  await act(() => Bun.sleep(250));
  await act(async () => {
    button("Take control")?.click();
  });

  const preview = document.querySelector("[aria-label='Project preview']");
  await act(async () => {
    preview?.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, key: "Enter" })
    );
  });

  expect(bridge).toHaveBeenCalledWith("input", "chat-a", { key: "Enter" });

  act(() => root.unmount());
});
