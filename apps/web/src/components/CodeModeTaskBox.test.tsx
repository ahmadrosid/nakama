import { afterEach, expect, spyOn, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { TaskBox } from "@/components/CodeModeTaskBox";
import { client } from "@/lib/client";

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

test("a failed command read shows beside /plan", async () => {
  const failure = new Error("Codex is signed out");

  const read = spyOn(client, "readCodeAgentCommands").mockRejectedValue(
    failure
  );

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  cleanups.push(async () => {
    read.mockRestore();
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

  await act(async () => {
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(box),
      "value"
    )?.set?.call(box, "/");
    box.dispatchEvent(new view.Event("input", { bubbles: true }));
  });

  for (
    let tries = 0;
    tries < 400 && !container.textContent?.includes(failure.message);
    tries++
  ) {
    await act(() => Bun.sleep(10));
  }

  expect(container.querySelector('[role="option"]')?.textContent).toContain(
    "/plan"
  );
  expect(container.textContent).toContain(failure.message);
});
