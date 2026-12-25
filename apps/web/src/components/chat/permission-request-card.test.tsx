import { afterEach, expect, mock, test } from "bun:test";
import type { PermissionRequest } from "@nakama/core/contract";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { PermissionRequestCard } from "@/components/chat/permission-request-card";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

async function renderCard(request: PermissionRequest, arrives = true) {
  const onAnswer = mock((_decision: string) => Promise.resolve(arrives));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  await act(async () =>
    root.render(<PermissionRequestCard onAnswer={onAnswer} request={request} />)
  );

  return { container, onAnswer };
}

const button = (name: string) =>
  [...document.querySelectorAll("button")].find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent) === name
  );

const click = (item: HTMLElement | undefined) =>
  act(async () => {
    item?.click();
    await Bun.sleep(20);
  });

test("a command can be allowed once, allowed for good or denied", async () => {
  const { container, onAnswer } = await renderCard(
    { always: "git push", command: "git push -u", id: "1", kind: "command" },
    false
  );

  expect(container.querySelector("pre")?.textContent).toBe("git push -u");
  expect(button("View diff")).toBeUndefined();

  // The answers did not arrive, so each button works again.
  await click(button("Allow"));
  await click(button("Deny"));
  await click(button("More allow options"));
  await click(
    document.querySelector<HTMLElement>('[role="menuitem"]') ?? undefined
  );

  expect(onAnswer.mock.calls).toEqual([["allow"], ["deny"], ["always"]]);
});

test("one answer turns the buttons off", async () => {
  const { onAnswer } = await renderCard({
    always: null,
    command: "rm x",
    id: "1",
    kind: "command",
  });

  expect(button("More allow options")).toBeUndefined();

  await click(button("Allow"));
  await click(button("Deny"));

  expect(onAnswer.mock.calls).toEqual([["allow"]]);
});

test("a file edit shows its line counts and opens its diff", async () => {
  const { container } = await renderCard({
    action: "edit",
    always: "edits",
    change: { after: "a\nc\nd", before: "a\nb" },
    id: "1",
    kind: "file",
    path: "src/a.ts",
  });

  expect(container.textContent).toContain("+2 −1");

  await click(button("View diff"));

  expect(
    [...document.querySelectorAll('[role="dialog"] code')].map(
      (line) => line.textContent
    )
  ).toEqual(["a", "b", "c", "d"]);
});
