import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { SimulatorEmptyState } from "@/components/chat/code-simulator-empty";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

const inventory = [
  { id: "one", name: "iPhone 17", runtime: "iOS 26.5", state: "Shutdown" },
  { id: "two", name: "iPhone 17 Pro", runtime: "iOS 26.5", state: "Booted" },
];

async function attach(selected: string, connecting = false) {
  const picked: string[] = [];
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  await act(async () =>
    root.render(
      <SimulatorEmptyState
        connected={false}
        connecting={connecting}
        inventory={inventory}
        onPick={(id) => picked.push(id)}
        selected={selected}
        status="Choose an iPhone"
      />
    )
  );

  const button = [...container.querySelectorAll("button")].find((node) =>
    node.textContent?.includes("Attach")
  );

  await act(async () => button?.click());

  return { button, container, picked };
}

test("Attach simulator connects the chosen iPhone, or the first one", async () => {
  const chosen = await attach("two");

  expect(chosen.picked).toEqual(["two"]);
  expect(chosen.container.textContent).toContain("iPhone 17 Pro");

  expect((await attach("")).picked).toEqual(["one"]);
});

test("Attach simulator is off while it connects", async () => {
  const { button, picked } = await attach("two", true);

  expect(button?.disabled).toBe(true);
  expect(picked).toEqual([]);
});
