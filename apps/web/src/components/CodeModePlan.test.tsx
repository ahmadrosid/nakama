import { afterEach, expect, mock, test } from "bun:test";
import type { SessionPlanReview } from "@nakama/core/contract";
import { act } from "react";
import { createRoot } from "react-dom/client";
import {
  CodePlanBridge,
  CodePlanCard,
  type CodePlanDraft,
} from "@/components/CodeModePlan";
import { ChatAttachmentPanelProvider } from "@/context/chat-attachment-panel-context";
import { ThemeProvider } from "@/context/theme-context";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

async function waitFor<T>(find: () => T | null | undefined | false) {
  for (let tries = 0; tries < 400; tries++) {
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

  const onApprove = mock((_revision: number) => undefined);

  const render = (
    plan: string | null,
    writes = 0,
    review?: SessionPlanReview,
    draft?: CodePlanDraft
  ) =>
    act(async () => {
      root.render(
        <ThemeProvider>
          <ChatAttachmentPanelProvider>
            <textarea aria-label="Composer" data-chat-composer-input />
            <CodePlanBridge
              channel="code"
              draft={draft}
              onApprove={onApprove}
              onSave={onSave}
              plan={plan}
              review={review}
              writes={writes}
            />
            <CodePlanCard
              channel="code"
              draft={draft}
              onApprove={onApprove}
              onSave={onSave}
              plan={plan}
              review={review}
            />
          </ChatAttachmentPanelProvider>
        </ThemeProvider>
      );
    });

  return { container, onApprove, onSave, render };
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

test("a written plan opens the panel; a loaded plan does not", async () => {
  const { container, render } = await mount();

  await render(null);
  await render("1. Loaded");
  expect(editor(container)).toBeNull();

  await render("1. First", 1);

  const textarea = await waitFor(() => editor(container));
  expect(textarea.value).toBe("1. First");
});

test("a cleared plan closes its panel, and the next plan opens it", async () => {
  const { container, render } = await mount();

  await render(null);
  await render("1. First", 1);
  await waitFor(() => editor(container));

  // A retry clears the plan.
  await render(null, 1);
  expect(container.querySelector("aside")).toBeNull();

  await render("1. Second", 2);
  const textarea = await waitFor(() => editor(container));
  expect(textarea.value).toBe("1. Second");
});

test("a new agent plan keeps the edit and disables a stale save", async () => {
  const { container, onSave, render } = await mount();

  await render(null);
  await render("1. First", 1);
  const textarea = await waitFor(() => editor(container));

  await type(textarea, "1. Mine");
  expect(container.textContent).toContain("Unsaved changes");

  await render("1. Second", 2);
  expect(editor(container)?.value).toBe("1. Mine");
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  expect(button(container, "Save plan")?.disabled).toBe(true);
  expect(onSave).not.toHaveBeenCalled();
});

test("a failed save keeps the edit and shows the error", async () => {
  const { container, onSave, render } = await mount();
  onSave.mockRejectedValueOnce(new Error("no chat"));

  await render(null);
  await render("1. First", 1);
  const textarea = await waitFor(() => editor(container));

  await type(textarea, "1. Mine");
  await act(async () => button(container, "Save plan")?.click());

  expect(editor(container)?.value).toBe("1. Mine");
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
});

test("a ready plan offers the same actions in chat and in the open preview", async () => {
  const { container, onApprove, render } = await mount();

  const review: SessionPlanReview = {
    approvedPromptId: null,
    mode: "plan",
    ready: true,
    revision: 3,
  };

  const plan = "# Goal\n\n1. One";

  const actions = (label: string) =>
    [...container.querySelectorAll("button")].filter(
      (item) => item.textContent?.trim() === label
    );

  await render(plan, 0, review);
  expect(actions("Approve plan")).toHaveLength(1);

  await act(async () => button(container, "Plan")?.click());
  await waitFor(() => actions("Approve plan").length === 2);
  expect(actions("Edit plan")).toHaveLength(2);
  expect(actions("Keep planning")).toHaveLength(2);

  for (const approve of actions("Approve plan")) {
    await act(async () => approve.click());
  }

  expect(onApprove.mock.calls).toEqual([[3], [3]]);

  await act(async () => actions("Keep planning").at(-1)?.click());
  expect(document.activeElement).toBe(
    container.querySelector("[data-chat-composer-input]")
  );
  expect(onApprove).toHaveBeenCalledTimes(2);

  await act(async () => actions("Edit plan")[0]?.click());
  const textarea = await waitFor(() => editor(container));
  expect(document.activeElement).toBe(textarea);

  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('button[aria-label="Preview"]')
      ?.click()
  );
  await act(async () => actions("Edit plan").at(-1)?.click());
  expect(document.activeElement).toBe(await waitFor(() => editor(container)));

  expect(actions("Approve plan")).toHaveLength(2);
  expect(actions("Edit plan")).toHaveLength(2);
  expect(actions("Keep planning")).toHaveLength(2);

  const draft = { base: plan, revision: 3, text: "Unsaved" };
  await render(plan, 0, review, draft);
  expect(actions("Approve plan")).toHaveLength(1);
  expect(actions("Approve plan").every((item) => item.disabled)).toBe(true);

  const togglePanel = () =>
    container
      .querySelector<HTMLElement>('section[aria-label="Plan"] > button')
      ?.click();

  await act(async () => togglePanel());
  expect(editor(container)).toBeNull();
  expect(actions("Approve plan")).toHaveLength(1);

  await act(async () => togglePanel());
  expect((await waitFor(() => editor(container))).value).toBe(draft.text);
  expect(actions("Approve plan")).toHaveLength(1);
  expect(actions("Approve plan").every((item) => item.disabled)).toBe(true);
  expect(actions("Edit plan")).toHaveLength(1);
  expect(actions("Keep planning")).toHaveLength(1);
  expect(button(container, "Save plan")).toBeDefined();

  await render(plan, 0, review);
  expect(button(container, "Save plan")).toBeUndefined();
  expect(actions("Approve plan")).toHaveLength(2);
  expect(actions("Edit plan")).toHaveLength(2);
  expect(actions("Keep planning")).toHaveLength(2);
  expect(onApprove).toHaveBeenCalledTimes(2);
});
