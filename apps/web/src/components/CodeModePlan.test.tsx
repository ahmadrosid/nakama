import { afterEach, expect, mock, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { CodePlanBridge, CodePlanCard } from "@/components/CodeModePlan";
import { ChatAttachmentPanelProvider } from "@/context/chat-attachment-panel-context";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

async function waitFor<T>(find: () => T | null | undefined | false) {
  for (let tries = 0; tries < 100; tries++) {
    const found = find();

    if (found) {
      return found;
    }

    await act(() => Bun.sleep(10));
  }

  throw new Error("Element not found");
}

async function mount() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  const onSave = mock(async (_plan: string) => undefined);

  const render = (plan: string | null, busy = false) =>
    act(async () => {
      root.render(
        <ChatAttachmentPanelProvider>
          <CodePlanBridge
            busy={busy}
            channel="code"
            onSave={onSave}
            plan={plan}
          />
          <CodePlanCard channel="code" onSave={onSave} plan={plan} />
        </ChatAttachmentPanelProvider>
      );
    });

  return { container, onSave, render };
}

function button(container: HTMLElement, text: string) {
  return [...container.querySelectorAll("button")].find((item) =>
    item.textContent?.includes(text)
  );
}

function editor(container: HTMLElement) {
  return container.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="Plan"]'
  );
}

async function type(textarea: HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      "value"
    )?.set?.call(textarea, value);
    textarea.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
}

test("the Plan row opens the editor, and Save plan sends the edit", async () => {
  const { container, onSave, render } = await mount();

  await render("# Goal\n\n1. One\n2. Two");
  expect(button(container, "Plan")?.textContent).toContain("2 steps");

  await act(async () => button(container, "Plan")?.click());

  const textarea = await waitFor(() => editor(container));
  expect(textarea.value).toBe("# Goal\n\n1. One\n2. Two");
  expect(button(container, "Save plan")).toBeUndefined();

  await type(textarea, "# Goal\n\n1. One");
  await act(async () => button(container, "Save plan")?.click());

  expect(onSave).toHaveBeenCalledWith("# Goal\n\n1. One");
  // The chat page passes the saved plan back in.
  await render("# Goal\n\n1. One");
  await waitFor(() => !button(container, "Save plan"));

  // Cancel goes back to the saved plan.
  await type(textarea, "changed");
  await act(async () => button(container, "Cancel")?.click());
  expect(editor(container)?.value).toBe("# Goal\n\n1. One");
});

test("a plan written during a turn opens the panel and keeps unsaved edits", async () => {
  const { container, render } = await mount();

  await render(null, true);
  await render("1. First", true);

  const textarea = await waitFor(() => editor(container));
  expect(textarea.value).toBe("1. First");

  await type(textarea, "1. Mine");
  await render("1. Second", true);
  expect(editor(container)?.value).toBe("1. Mine");
  expect(container.textContent).toContain("Unsaved changes");
});
