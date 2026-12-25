import { afterEach, expect, spyOn, test } from "bun:test";
import type { BackgroundJob } from "@nakama/core/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ChatAttachmentPanelProvider } from "@/context/chat-attachment-panel-context";
import { client } from "@/lib/client";
import {
  BackgroundJobsButton,
  BackgroundJobsPanel,
} from "./background-jobs-panel";

let root: Root | null = null;

const spies: { mockRestore: () => void }[] = [];

afterEach(async () => {
  await act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";

  for (const spy of spies.splice(0)) {
    spy.mockRestore();
  }
});

/** React applies updates after each act, and the output loads after the list. */
async function settle() {
  for (let round = 0; round < 4; round += 1) {
    await act(() => Bun.sleep(5));
  }
}

async function openPanel(
  jobs: BackgroundJob[],
  view = <BackgroundJobsPanel sessionId="chat" />
) {
  const read = spyOn(client, "getSessionJob").mockImplementation(
    async (_session, id) => ({
      command: id,
      exitCode: 1,
      id,
      output: `output-of-${id}`,
    })
  );

  const stop = spyOn(client, "stopSessionJob").mockImplementation(
    async (_session, id) => {
      const job = jobs.find((item) => item.id === id);

      if (job) {
        job.exitCode = 143;
      }
    }
  );

  spies.push(
    read,
    stop,
    spyOn(client, "getSessionJobs").mockImplementation(async () => ({
      jobs: jobs.map((job) => ({ ...job })),
      pending: false,
      wakeups: 0,
    }))
  );

  const element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  await act(() =>
    root?.render(
      <QueryClientProvider client={new QueryClient()}>
        {view}
      </QueryClientProvider>
    )
  );
  await settle();

  return { read, stop };
}

function button(name: string) {
  const found = [...document.querySelectorAll("button")].find((item) =>
    (item.getAttribute("aria-label") ?? item.textContent ?? "").startsWith(name)
  );

  if (!found) {
    throw new Error(`No button ${name}`);
  }

  return found;
}

async function click(name: string) {
  await act(() => button(name).click());
  await settle();
}

test("lists the jobs, shows the output of the picked one, and stops it", async () => {
  const { read, stop } = await openPanel([
    { command: "web", exitCode: null, id: "web" },
    { command: "api", exitCode: 1, id: "api" },
  ]);

  expect(read).not.toHaveBeenCalled();
  await click("web");
  expect(document.querySelector("pre")?.textContent).toBe("output-of-web");

  // Only a job that runs can be stopped.
  expect(() => button("Stop api")).toThrow();
  await click("Stop web");
  expect(stop).toHaveBeenCalledWith("chat", "web");
  expect(() => button("Stop web")).toThrow();
});

test("the only job shows its output at once, and can be folded", async () => {
  await openPanel([{ command: "web", exitCode: null, id: "web" }]);

  expect(document.querySelector("pre")?.textContent).toBe("output-of-web");
  await click("web");
  expect(document.querySelector("pre")).toBeNull();
});

test("the panel stays after its last job is gone", async () => {
  const jobs: BackgroundJob[] = [];
  await openPanel(jobs);

  expect(document.querySelector("ul")).toBeNull();
  expect(document.querySelector("p")).not.toBeNull();
});

test("leaves out jobs from before it opened, and runs that were started again", async () => {
  const { read } = await openPanel(
    [
      { command: "old", exitCode: 1, id: "old" },
      { command: "web", exitCode: 143, id: "first-web" },
      { command: "web", exitCode: null, id: "web" },
    ],
    <BackgroundJobsPanel hiddenIds={["old"]} sessionId="chat" />
  );

  expect(document.querySelectorAll("li")).toHaveLength(1);
  expect(read.mock.calls.every(([, id]) => id === "web")).toBe(true);
});

test("the top bar button shows only while a job runs", async () => {
  const agent = Object.getOwnPropertyDescriptor(globalThis, "navigator");

  process.env.VITE_CODE_MODE = "1";
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { ...navigator, userAgent: "Mozilla/5.0 Electron/45.0.0" },
  });

  const view = (
    <ChatAttachmentPanelProvider>
      <BackgroundJobsButton channel="code" sessionId="chat" />
    </ChatAttachmentPanelProvider>
  );

  try {
    await openPanel([{ command: "web", exitCode: null, id: "web" }], view);
    expect(() => button("Background jobs")).not.toThrow();

    await act(() => root?.unmount());
    await openPanel([{ command: "web", exitCode: 143, id: "web" }], view);
    expect(() => button("Background jobs")).toThrow();
  } finally {
    delete process.env.VITE_CODE_MODE;

    if (agent) {
      Object.defineProperty(globalThis, "navigator", agent);
    }
  }
});
