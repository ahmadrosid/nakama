import { beforeEach, expect, spyOn, test } from "bun:test";
import type { CodePullRequestReadingOrderResponse } from "@nakama/core/contract";
import { client } from "@/lib/client";
import {
  buttonNamed,
  changedFile,
  clickNamed,
} from "./code-new-pull-request-test-helpers";
import {
  cleanups,
  openRow,
  PULL_REQUEST,
  renderPage,
  setUpCodeMode,
  waitFor,
} from "./code-pull-request-test-helpers";

setUpCodeMode();

beforeEach(() => {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: window.localStorage,
  });
  localStorage.clear();
  cleanups.push(() => Reflect.deleteProperty(globalThis, "localStorage"));
});

const PATHS = ["src/chat.ts", "src/contract.ts", "src/extra.ts"];

async function openFiles(
  order: () => Promise<CodePullRequestReadingOrderResponse>,
  filesReady = Promise.resolve()
) {
  const start = cleanups.length;
  const { container, queryClient } = await renderPage("/repo", true);

  const read = spyOn(
    client,
    "createCodePullRequestReadingOrder"
  ).mockImplementation(order);

  const spies = [
    read,
    spyOn(client, "getCodePullRequest").mockResolvedValue({
      pullRequest: { ...PULL_REQUEST, changedFiles: PATHS.length },
      status: "ready",
    }),
    spyOn(client, "listCodePullRequestFiles").mockImplementation(async () => {
      await filesReady;

      return {
        files: PATHS.map((path) => ({ ...changedFile, path })),
        status: "ready",
      };
    }),
    spyOn(client, "listCodePullRequestThreads").mockResolvedValue({
      cursor: null,
      status: "ready",
      threads: [],
      total: 0,
    }),
  ];

  cleanups.push(() => {
    for (const spy of spies) {
      spy.mockRestore();
    }
  });
  await openRow(container, "Change 1");
  await clickNamed("Files 3", container);

  return {
    close: () => {
      for (const cleanup of cleanups.splice(start).reverse()) {
        cleanup();
      }
    },
    container,
    queryClient,
    read,
  };
}

const READY: CodePullRequestReadingOrderResponse = {
  status: "ready",
  steps: [
    {
      explanation: "Read this first.",
      files: ["src/contract.ts", "src/gone.ts"],
      title: "Add a type",
    },
    {
      explanation: "",
      files: ["src/contract.ts", "src/chat.ts"],
      title: "Use the type",
    },
  ],
};

const steps = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLButtonElement>("ol [aria-expanded]")].map(
    (row) => ({
      file: row.querySelector(".font-mono")?.getAttribute("title"),
      open: row.getAttribute("aria-expanded") === "true",
    })
  );

const taskBox = (container: HTMLElement) =>
  container.querySelector('textarea[aria-label="Task"]');

test("each file is in one step, and a read step opens the next one", async () => {
  const { container } = await openFiles(() => Promise.resolve(READY));

  await waitFor(() => container.querySelector("ol [aria-expanded]"));
  // The model named one file twice, one that is gone, and left one out.
  expect(steps(container)).toEqual([
    { file: "src/contract.ts", open: true },
    { file: "src/chat.ts", open: false },
    { file: "src/extra.ts", open: false },
  ]);
  expect(taskBox(container)?.closest("[hidden]")).toBeNull();

  await clickNamed("Mark as read", container);
  expect(steps(container).map(({ open }) => open)).toEqual([
    false,
    true,
    false,
  ]);
  expect(document.activeElement?.getAttribute("aria-expanded")).toBe("true");

  // What is read stays read after a visit to another tab.
  await clickNamed("Conversation", container);
  await clickNamed("Files 3", container);
  await waitFor(() => container.querySelector("ol [aria-expanded]"));
  expect(steps(container).map(({ open }) => open)).toEqual([
    false,
    true,
    false,
  ]);
});

test("By folder stays the choice and asks no model", async () => {
  const first = await openFiles(() => Promise.resolve(READY));

  await waitFor(() => first.container.querySelector("ol [aria-expanded]"));
  await clickNamed("By folder", first.container);
  await waitFor(() =>
    first.container.querySelector('nav[aria-label="Changed files"]')
  );
  expect(taskBox(first.container)?.closest("[hidden]")).not.toBeNull();

  first.close();

  const second = await openFiles(() => Promise.resolve(READY));

  await waitFor(() =>
    second.container.querySelector('nav[aria-label="Changed files"]')
  );
  expect(second.read).not.toHaveBeenCalled();
});

test("without a model the files show by folder and there is no switch", async () => {
  const { container } = await openFiles(() =>
    Promise.resolve({ status: "no-model", steps: [] })
  );

  await waitFor(() =>
    container.querySelector('nav[aria-label="Changed files"]')
  );
  expect(container.querySelector("[aria-pressed]")).toBeNull();
});

test("a failed order can be asked for again", async () => {
  let calls = 0;

  const { container } = await openFiles(() => {
    calls += 1;

    return calls === 1
      ? Promise.reject(new Error("The model took too long."))
      : Promise.resolve(READY);
  });

  await waitFor(() => container.querySelector("[role=alert]"));
  expect(calls).toBe(1);
  await buttonNamed("By folder", container);
  await clickNamed("Try again", container);
  await waitFor(() => container.querySelector("ol [aria-expanded]"));
});

test("an order that fails before the files load still shows its error", async () => {
  const files = Promise.withResolvers<void>();

  const { container, queryClient } = await openFiles(
    () => Promise.reject(new Error("The model took too long.")),
    files.promise
  );

  await waitFor(() =>
    queryClient
      .getQueryCache()
      .getAll()
      .find(({ state }) => state.status === "error")
  );
  expect(container.querySelector("[role=alert]")).toBeNull();

  files.resolve();
  await waitFor(() => container.querySelector("[role=alert]"));
});
