import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { CodeSimulatorPanel } from "@/components/chat/code-simulator-panel";
import { client } from "@/lib/client";

afterEach(() => {
  document.body.replaceChildren();
  window.nakamaDesktop = undefined;
  mock.restore();
});

test("the panel joins the agent's iPhone, and input waits for Take control", async () => {
  spyOn(client, "authorizeCodeSimulator").mockResolvedValue({ ok: true });

  Object.assign(globalThis, {
    VideoDecoder: class {
      static isConfigSupported() {
        return Promise.resolve({ supported: true });
      }
      close() {}
      configure() {}
      decode() {}
      reset() {}
      state = "configured";
    },
  });

  let control: "agent" | "user" = "agent";
  let refused: string | null = "Claude Code";

  // Each action answers with its own result shape, so the mock is untyped.
  // oxlint-disable-next-line typescript/no-explicit-any -- See above.
  const bridge = mock((action: string, _id?: string): Promise<any> =>
    Promise.resolve(
      action === "devices"
        ? {
            attached: "one",
            devices: [
              {
                id: "one",
                name: "iPhone 17",
                runtime: "iOS 27.2",
                state: "Booted",
              },
            ],
            refused,
            selected: "one",
          }
        : action === "frame"
          ? {
              bytes: new Uint8Array(),
              control,
              height: 874,
              reset: false,
              width: 402,
            }
          : action === "challenge"
            ? "challenge"
            : true
    )
  );

  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);

  await act(async () =>
    root.render(<CodeSimulatorPanel command={bridge} sessionId="chat-a" />)
  );
  await act(() => Bun.sleep(100));

  const button = (name: string) =>
    [...document.querySelectorAll("button")].find(
      (item) =>
        item.textContent === name || item.getAttribute("aria-label") === name
    );

  const inputs = () =>
    bridge.mock.calls.filter(([action]) => action === "input").length;

  expect(bridge.mock.calls.some(([action]) => action === "connect")).toBe(
    false
  );

  expect(button("Home")).toBeDefined();
  await act(async () => button("Home")?.click());
  expect(inputs()).toBe(0);

  // The person refused the coding agent before, and changes that here.
  refused = null;
  await act(async () => button("Allow")?.click());
  expect(bridge).toHaveBeenCalledWith("allow", "chat-a");
  expect(button("Allow")).toBeUndefined();

  await act(async () => button("Take control")?.click());
  expect(bridge).toHaveBeenCalledWith("take", "chat-a");

  control = "user";
  await act(() => Bun.sleep(100));
  await act(async () => button("Home")?.click());
  expect(inputs()).toBe(1);
  expect(button("Hand back to agent")).toBeDefined();

  // The window is hidden and comes back: the panel joins the iPhone again.
  const setHidden = async (hidden: boolean) => {
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: hidden,
    });
    await act(async () => {
      document.dispatchEvent(new window.Event("visibilitychange"));
      await Bun.sleep(100);
    });
  };

  await setHidden(true);
  await act(async () => button("Home")?.click());
  expect(inputs()).toBe(1);

  await setHidden(false);
  await act(async () => button("Home")?.click());
  expect(inputs()).toBe(2);
  Reflect.deleteProperty(document, "hidden");

  await act(async () => root.unmount());
});
