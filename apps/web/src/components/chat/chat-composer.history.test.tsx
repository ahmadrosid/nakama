import { afterEach, expect, test } from "bun:test";
import type { AcpSessionCommand, SkillSummary } from "@nakama/core/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type RefObject } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { PromptInputProvider } from "@/components/ai-elements/prompt-input";
import {
  ChatComposer,
  type ChatComposerProps,
} from "@/components/chat/chat-composer";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

// SAFETY: this composer reads only activeOrg and user from the auth context.
const auth = {
  activeOrg: {
    createdAt: "",
    id: "org-a",
    name: "A",
    role: "admin",
    slug: "a",
    updatedAt: "",
  },
  user: { email: "admin@example.com", id: "admin", isPlatformAdmin: true },
} as AuthContextValue;

const setTextareaValue = Object.getOwnPropertyDescriptor(
  window.HTMLTextAreaElement.prototype,
  "value"
)?.set;

// SAFETY: the composer reads only the id, name and description of a skill.
const codeReviewSkill = {
  description: "Review the current diff",
  id: "skill-code-review",
  name: "code-review",
} as SkillSummary;

async function renderComposer(
  onSubmit: (text: string) => void,
  promptHistoryRef?: RefObject<string[]>,
  availableSkills?: SkillSummary[],
  agentCommands?: AcpSessionCommand[],
  onStop?: () => void,
  plan?: Pick<
    Extract<ChatComposerProps, { onPlan?: unknown }>,
    | "busy"
    | "onLeavePlanMode"
    | "onPlan"
    | "optionsBelow"
    | "planMode"
    | "singleLine"
  >
) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <AuthContext.Provider value={auth}>
            <PromptInputProvider>
              <ChatComposer
                agentCommands={agentCommands}
                availableSkills={availableSkills}
                busy={Boolean(onStop)}
                canStop={Boolean(onStop)}
                chatStatus={onStop ? "streaming" : "ready"}
                currentModelSelection={null}
                error={null}
                onModelChange={() => undefined}
                onStop={onStop}
                onSubmit={(text) => onSubmit(text)}
                profileId="agent-a"
                promptHistoryRef={promptHistoryRef}
                providerModelGroups={[]}
                renderModelLabel={() => null}
                {...plan}
              />
            </PromptInputProvider>
          </AuthContext.Provider>
        </MemoryRouter>
      </QueryClientProvider>
    );
  });

  const textarea = container.querySelector("textarea");

  if (!textarea) {
    throw new Error("composer textarea not rendered");
  }

  return { container, root, textarea };
}

async function typeText(textarea: HTMLTextAreaElement, text: string) {
  await act(async () => {
    setTextareaValue?.call(textarea, text);
    textarea.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
}

async function submit(container: HTMLElement, textarea: HTMLTextAreaElement) {
  await typeText(textarea, textarea.value);

  const sendButton = container.querySelector<HTMLElement>(
    'button[aria-label="Send message"]'
  );

  await act(async () => sendButton?.click());
}

function caretUp(textarea: HTMLTextAreaElement) {
  textarea.setSelectionRange(0, 0);

  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    key: "ArrowUp",
  });

  textarea.dispatchEvent(event);

  return event;
}

function caretDown(textarea: HTMLTextAreaElement) {
  textarea.setSelectionRange(0, 0);

  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    key: "ArrowDown",
  });

  textarea.dispatchEvent(event);

  return event;
}

test("ArrowUp steps further back through older prompts, clamped at the oldest", async () => {
  const { container, textarea } = await renderComposer(() => undefined);

  await typeText(textarea, "first");
  await submit(container, textarea);
  await typeText(textarea, "second");
  await submit(container, textarea);

  await act(async () => caretUp(textarea));
  expect(textarea.value).toBe("second");

  await act(async () => caretUp(textarea));
  expect(textarea.value).toBe("first");

  // Already at the oldest entry: stays put instead of indexing out of bounds.
  await act(async () => caretUp(textarea));
  expect(textarea.value).toBe("first");
});

test("ArrowDown moves forward and clears the input after the newest entry", async () => {
  const { container, textarea } = await renderComposer(() => undefined);

  await typeText(textarea, "first");
  await submit(container, textarea);
  await typeText(textarea, "second");
  await submit(container, textarea);

  await act(async () => caretUp(textarea));
  await act(async () => caretUp(textarea));
  expect(textarea.value).toBe("first");

  await act(async () => caretDown(textarea));
  expect(textarea.value).toBe("second");

  await act(async () => caretDown(textarea));
  expect(textarea.value).toBe("");
});

test("ArrowDown does nothing when not browsing history", async () => {
  const { textarea } = await renderComposer(() => undefined);

  let event: KeyboardEvent | undefined;
  await act(async () => {
    event = caretDown(textarea);
  });

  expect(event?.defaultPrevented).toBe(false);
  expect(textarea.value).toBe("");
});

test("ArrowUp does nothing when the cursor is not at the start of the text", async () => {
  const { container, textarea } = await renderComposer(() => undefined);

  await typeText(textarea, "first");
  await submit(container, textarea);
  await typeText(textarea, "draft");
  await act(() => {
    textarea.setSelectionRange(5, 5);
  });

  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    key: "ArrowUp",
  });

  await act(async () => textarea.dispatchEvent(event));

  expect(event.defaultPrevented).toBe(false);
  expect(textarea.value).toBe("draft");
});

test("typing while browsing history resets the pointer back to the newest entry", async () => {
  const { container, textarea } = await renderComposer(() => undefined);

  await typeText(textarea, "first");
  await submit(container, textarea);
  await typeText(textarea, "second");
  await submit(container, textarea);

  await act(async () => caretUp(textarea));
  await act(async () => caretUp(textarea));
  expect(textarea.value).toBe("first");

  await typeText(textarea, "editing");
  await act(async () => caretUp(textarea));

  expect(textarea.value).toBe("second");
});

test("history survives the composer remounting, when the caller owns the ref", async () => {
  // Mirrors the real app: the first send in a new chat changes `session`
  // from null to a real id, which changes `PromptInputProvider`'s key and
  // remounts ChatComposer. A ref owned one level up (use-chat-page.ts)
  // outlives that remount; an internal `useRef` inside ChatComposer would not.
  const promptHistoryRef: RefObject<string[]> = { current: [] };

  const first = await renderComposer(() => undefined, promptHistoryRef);
  await typeText(first.textarea, "hello from the first chat");
  await submit(first.container, first.textarea);

  await act(async () => first.root.unmount());
  first.container.remove();

  const second = await renderComposer(() => undefined, promptHistoryRef);

  let event: KeyboardEvent | undefined;
  await act(async () => {
    event = caretUp(second.textarea);
  });

  expect(event?.defaultPrevented).toBe(true);
  expect(second.textarea.value).toBe("hello from the first chat");
});

test("Backspace at the start removes the selected command", async () => {
  const sent: string[] = [];

  const { container, textarea } = await renderComposer(
    (text) => sent.push(text),
    undefined,
    [codeReviewSkill]
  );

  await typeText(textarea, "/skill code-review the auth change");
  expect(textarea.value).toBe("the auth change");
  expect(container.textContent).toContain("code-review");

  await act(async () => {
    textarea.setSelectionRange(0, 0);
    textarea.dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: "Backspace",
      })
    );
  });

  expect(container.textContent).not.toContain("code-review");

  await submit(container, textarea);
  expect(sent).toEqual(["the auth change"]);
});

test("a coding agent's slash command is offered at the start and sent as typed", async () => {
  const sent: string[] = [];

  const { container, textarea } = await renderComposer(
    (text) => sent.push(text),
    undefined,
    undefined,
    [{ description: "Review the changes", name: "review" }]
  );

  const options = () =>
    [...container.querySelectorAll('[role="option"]')].filter((option) =>
      option.textContent?.includes("/review")
    );

  await typeText(textarea, "please /rev");
  expect(options()).toHaveLength(0);

  await typeText(textarea, "/rev");
  expect(options()).toHaveLength(1);

  await act(async () => {
    textarea.dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: "Enter",
      })
    );
  });
  expect(textarea.value).toBe("/review ");

  await typeText(textarea, "/review src");
  await submit(container, textarea);
  expect(sent).toEqual(["/review src"]);
});

test("while the agent replies, one button stops it, or queues what is typed", async () => {
  const sent: string[] = [];
  let stops = 0;

  const { container, textarea } = await renderComposer(
    (text) => sent.push(text),
    undefined,
    undefined,
    undefined,
    () => {
      stops += 1;
    }
  );

  const button = (label: string) =>
    container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

  expect(button("Send message")).toBeNull();
  await act(async () => button("Stop response")?.click());
  expect(stops).toBe(1);

  await typeText(textarea, "then lint");
  expect(button("Stop response")).toBeNull();
  await act(async () => button("Queue message")?.click());
  expect(sent).toEqual(["then lint"]);
  expect(stops).toBe(1);

  // The box is empty again, so Stop is back.
  expect(button("Stop response")).not.toBeNull();
});

test("/plan is offered at the start, runs the task, and stays in the box when it cannot run", async () => {
  const sent: string[] = [];
  const planned: string[] = [];
  let accepts = true;

  const { container, textarea } = await renderComposer(
    (text) => sent.push(text),
    undefined,
    undefined,
    undefined,
    undefined,
    {
      busy: false,
      onPlan: (task) => {
        planned.push(task);

        return accepts;
      },
    }
  );

  const offered = () =>
    [...container.querySelectorAll('[role="option"]')].some((option) =>
      option.textContent?.includes("/plan")
    );

  await typeText(textarea, "please /pla");
  expect(offered()).toBe(false);
  await typeText(textarea, "/pla");
  expect(offered()).toBe(true);

  await typeText(textarea, "/plan fix the login");
  await submit(container, textarea);
  expect(planned).toEqual(["fix the login"]);
  expect(textarea.value).toBe("");

  accepts = false;
  await typeText(textarea, "/plan ");
  await submit(container, textarea);
  expect(planned).toEqual(["fix the login", ""]);
  expect(textarea.value).toBe("/plan ");
  expect(sent).toEqual([]);
});

test("a chat without plan mode sends /plan as text", async () => {
  const sent: string[] = [];

  const { container, textarea } = await renderComposer((text) =>
    sent.push(text)
  );

  await typeText(textarea, "/plan a trip");
  expect(container.querySelector('[role="option"]')).toBeNull();
  await submit(container, textarea);
  expect(sent).toEqual(["/plan a trip"]);
});

test.each([
  [false, 1],
  [true, 0],
])("the Plan chip turns plan mode off, busy %p", async (busy, leaves) => {
  let left = 0;

  const { container } = await renderComposer(
    () => undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      busy,
      onLeavePlanMode: () => {
        left += 1;
      },
      optionsBelow: true,
      planMode: true,
    }
  );

  const leave = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Turn off plan mode"]'
  );

  expect(leave).not.toBeNull();
  await act(async () => leave?.click());
  expect(left).toBe(leaves);
});

test("the one-row box moves its buttons under the text at the second line, until the text is empty", async () => {
  const { container, textarea } = await renderComposer(
    () => undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { busy: false, singleLine: true }
  );

  // Happy DOM has no layout: 24px for each line, and 8px of padding.
  Object.defineProperty(textarea, "scrollHeight", {
    get: () => textarea.value.split("\n").length * 24 + 8,
  });

  // In one row the + comes before the text; under the text it keeps its place.
  const isOneRow = () =>
    container
      .querySelector('button[aria-label="Add attachment"]')
      ?.closest('[role="toolbar"]')
      ?.classList.contains("-order-1");

  await typeText(textarea, "one line");
  expect(isOneRow()).toBe(true);

  textarea.focus();
  await typeText(textarea, "one line\nand one more");
  expect(isOneRow()).toBe(false);
  // The same field: the cursor stays in the text.
  expect(document.activeElement).toBe(textarea);

  // Back to one line: the box must not jump while you edit.
  await typeText(textarea, "one line");
  expect(isOneRow()).toBe(false);

  await typeText(textarea, "");
  expect(isOneRow()).toBe(true);
});
