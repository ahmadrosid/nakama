import { afterEach, expect, spyOn, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { TaskBox } from "@/components/CodeModeTaskBox";
import { client } from "@/lib/client";
import { waitFor } from "@/pages/code-pull-request-test-helpers";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

function CodexTaskBox() {
  const [task, setTask] = useState("");

  return (
    <TaskBox
      canStart={false}
      commands={{ agent: "codex", projectPath: "/repo/app" }}
      onChange={setTask}
      onSubmit={() => undefined}
      placeholder="Task"
      value={task}
    >
      {null}
    </TaskBox>
  );
}

async function renderTaskBox() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <CodexTaskBox />
      </QueryClientProvider>
    )
  );

  const box = container.querySelector("textarea");
  const view = box?.ownerDocument.defaultView;

  if (!(box && view)) {
    throw new Error("The task box did not render.");
  }

  const type = (text: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(
        Object.getPrototypeOf(box),
        "value"
      )?.set?.call(box, text);
      box.dispatchEvent(new view.Event("input", { bubbles: true }));
    });

  return { box, container, type };
}

test("a failed command read shows beside /plan", async () => {
  const failure = new Error("Codex is signed out");

  const read = spyOn(client, "readCodeAgentCommands").mockRejectedValue(
    failure
  );

  cleanups.push(async () => read.mockRestore());

  const { container, type } = await renderTaskBox();

  await type("/");
  await waitFor(() => container.textContent?.includes(failure.message) || null);

  expect(container.querySelector('[role="option"]')?.textContent).toContain(
    "/plan"
  );
});

test("a slash after other text lists the agent's commands", async () => {
  const read = spyOn(client, "readCodeAgentCommands").mockResolvedValue({
    commands: [
      { description: "Review the changes", name: "review" },
      { description: "Shorten the chat", name: "compact" },
      { description: "Codex's own plan", name: "plan" },
    ],
  });

  cleanups.push(async () => read.mockRestore());

  const { box, container, type } = await renderTaskBox();

  const names = () =>
    [...container.querySelectorAll('[role="option"] .font-mono')].map(
      (name) => name.textContent
    );

  // `/plan` works only at the start, so it is not offered here.
  await type("run /");
  await waitFor(() => (names().length > 0 ? true : null));
  expect(names()).toEqual(["/review", "/compact"]);

  await type("/");
  expect(names()).toEqual(["/plan", "/review", "/compact"]);

  // A path that only loosely matches a name is left alone.
  await type("run /cat");
  expect(names()).toEqual([]);

  await type("run /rev");
  await act(async () => {
    box.dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: "Enter",
      })
    );
  });
  expect(box.value).toBe("run /review ");
});
