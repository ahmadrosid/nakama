import { expect, spyOn, test } from "bun:test";
import { act } from "react";
import { filePartsToDocumentAttachments } from "@/lib/chat-images";
import { client } from "@/lib/client";
import { takeCodeFiles, takeCodeTask } from "@/lib/code-mode";
import {
  cleanups,
  LIGHT_PULL_REQUEST,
  openRow,
  PULL_REQUEST,
  renderPage,
  setUpCodeMode,
  waitFor,
} from "./code-pull-request-test-helpers";

setUpCodeMode();

test("the pull request text shows first, with no checks, merge state or actions", async () => {
  const { container } = await renderPage();
  const full = Promise.withResolvers<void>();

  spyOn(client, "getCodePullRequest").mockImplementation(
    async (_path, _number, _signal, { light = false } = {}) => {
      if (light) {
        return { pullRequest: LIGHT_PULL_REQUEST, status: "ready" };
      }

      await full.promise;

      return { pullRequest: PULL_REQUEST, status: "ready" };
    }
  );
  await openRow(container, "Change 1");

  const description = await waitFor(() =>
    container.querySelector("section[aria-label=Description]")
  );

  expect(description.textContent).toContain(PULL_REQUEST.body);
  expect(container.querySelector("section[aria-label=Merge]")).toBeNull();
  expect(container.querySelector("textarea")).toBeNull();

  const checksTab = () =>
    container.querySelectorAll("[role=tab]")[1]?.querySelector("span");

  expect(checksTab()).toBeNull();

  await act(async () => full.resolve());
  await waitFor(() => container.querySelector("section[aria-label=Merge]"));

  expect(checksTab()?.textContent).toBe("1");
  expect(container.querySelector("textarea")).not.toBeNull();
});

test("a branch behind its base updates with the picked method", async () => {
  const { container } = await renderPage();

  const read = spyOn(client, "getCodePullRequest").mockResolvedValue({
    pullRequest: {
      ...PULL_REQUEST,
      can: { ...PULL_REQUEST.can, updateBranch: true },
      mergeStatus: "behind",
    },
    status: "ready",
  });

  const send = spyOn(client, "actOnCodePullRequest").mockResolvedValue();

  cleanups.push(() => {
    read.mockRestore();
    send.mockRestore();
  });
  await openRow(container, "Change 1");

  const menu = await waitFor(() =>
    container.querySelector<HTMLButtonElement>(
      'button[aria-label="Update method"]'
    )
  );

  await act(async () => menu.click());

  const items = await waitFor(() => {
    const found = document.querySelectorAll<HTMLElement>("[role=menuitem]");

    return found.length === 2 ? found : null;
  });

  await act(async () => items[1]?.click());
  expect(send).not.toHaveBeenCalled();

  const reads = read.mock.calls.length;

  await act(async () =>
    menu.parentElement?.querySelector<HTMLButtonElement>("button")?.click()
  );
  await waitFor(() => read.mock.calls.length > reads);

  expect(send.mock.calls.map(([, action]) => action)).toEqual([
    {
      action: "update-branch",
      headSha: PULL_REQUEST.headSha,
      method: "rebase",
    },
  ]);
});

test("a failed branch update shows the error and allows a retry", async () => {
  const { container } = await renderPage();

  const read = spyOn(client, "getCodePullRequest").mockResolvedValue({
    pullRequest: {
      ...PULL_REQUEST,
      can: { ...PULL_REQUEST.can, updateBranch: true },
      mergeStatus: "behind",
    },
    status: "ready",
  });

  const send = spyOn(client, "actOnCodePullRequest").mockRejectedValue(
    new Error("refused")
  );

  cleanups.push(() => {
    read.mockRestore();
    send.mockRestore();
  });
  await openRow(container, "Change 1");

  const menu = await waitFor(() =>
    container.querySelector('button[aria-label="Update method"]')
  );

  const button = menu.parentElement?.querySelector("button");

  await act(async () => button?.click());
  await waitFor(() => container.querySelector("[role=alert]"));

  expect(button?.disabled).toBe(false);
});

test("a branch that the user cannot update shows no update button", async () => {
  const { container } = await renderPage();

  const read = spyOn(client, "getCodePullRequest").mockResolvedValue({
    pullRequest: { ...PULL_REQUEST, mergeStatus: "behind" },
    status: "ready",
  });

  cleanups.push(() => read.mockRestore());
  await openRow(container, "Change 1");
  await waitFor(() => container.querySelector("section[aria-label=Merge]"));

  expect(
    container.querySelector('button[aria-label="Update method"]')
  ).toBeNull();
});

test("a task sent from a pull request starts a session with its link and its description attached", async () => {
  const { container } = await renderPage();

  spyOn(client, "getCodePullRequest").mockResolvedValue({
    pullRequest: { ...PULL_REQUEST, body: "Adds → naïve parser" },
    status: "ready",
  });

  const create = spyOn(client, "createCodeSession").mockResolvedValue({
    profileId: "p1",
    sessionId: "s1",
  });

  // happy-dom's FileReader reads only its own File type.
  const NativeFile = globalThis.File;
  globalThis.File = window.File;

  cleanups.push(() => {
    create.mockRestore();
    globalThis.File = NativeFile;
  });
  await openRow(container, "Change 1");

  // A prompt chip fills the task box.
  const chip = await waitFor(() =>
    [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Find risky files"
    )
  );

  await act(async () => chip.click());
  expect(create).not.toHaveBeenCalled();

  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('button[aria-label="Start session"]')
      ?.click()
  );

  await waitFor(() => container.querySelector('[data-testid="chat"]'));

  expect(create.mock.calls[0]?.[0]).toBe("/repo");

  const task = takeCodeTask("s1");

  expect(task).toStartWith("Find risky files");
  expect(task).toContain(PULL_REQUEST.url);
  expect(task).not.toContain("naïve parser");

  const [file, ...rest] = filePartsToDocumentAttachments(takeCodeFiles("s1"));

  expect(rest).toEqual([]);
  expect(file?.mediaType).toBe("text/markdown");
  expect(Buffer.from(file?.data ?? "", "base64").toString("utf8")).toBe(
    "Adds → naïve parser"
  );
});

test("a typed task stays after a prompt pick and a visit to Files", async () => {
  const { container } = await renderPage();

  const read = spyOn(client, "getCodePullRequest").mockResolvedValue({
    pullRequest: PULL_REQUEST,
    status: "ready",
  });

  cleanups.push(() => read.mockRestore());
  await openRow(container, "Change 1");

  const box = await waitFor(() =>
    container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Task"]')
  );

  const click = (selector: string, text: string) =>
    act(async () =>
      [...container.querySelectorAll<HTMLButtonElement>(selector)]
        .find((button) => button.textContent?.trim().startsWith(text))
        ?.click()
    );

  // One pick replaces another.
  await click("button", "Find risky files");
  await click("button", "Review the changes");
  expect(box.value).toBe("Review the changes");

  await act(async () => {
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(box),
      "value"
    )?.set?.call(box, "Look at the parser");
    box.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await click("button", "Review the changes");
  expect(box.value).toBe("Look at the parser\nReview the changes");

  await click("[role=tab]", "Files");
  expect(
    container.querySelectorAll("[role=tab]")[2]?.getAttribute("aria-selected")
  ).toBe("true");
  expect(box.closest("[hidden]")).not.toBeNull();

  await click("[role=tab]", "Conversation");

  const shown = container.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="Task"]'
  );

  expect(shown?.value).toBe("Look at the parser\nReview the changes");
  expect(shown?.closest("[hidden]")).toBeNull();
});
