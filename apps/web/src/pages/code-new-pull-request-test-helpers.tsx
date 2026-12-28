import { spyOn } from "bun:test";
import type {
  CodePullRequestBranchesResponse,
  CodePullRequestCompareResponse,
} from "@nakama/core/contract";
import { act } from "react";
import { client } from "@/lib/client";
import { isPrimaryKey } from "@/lib/code-mode";
import {
  cleanups,
  renderPage,
  waitFor,
} from "./code-pull-request-test-helpers";

export const branchList: CodePullRequestBranchesResponse = {
  bases: [{ name: "main", updatedAt: "2026-01-01T00:00:00Z" }],
  canCreate: true,
  canTriage: true,
  defaultBase: "main",
  headRepository: "ana/app",
  heads: ["one", "two", "empty", "slow"].map((name) => ({
    name,
    updatedAt: "2026-01-01T00:00:00Z",
  })),
  hiddenBases: 0,
  hiddenHeads: 0,
  repository: "acme/app",
  status: "ready",
  template: "## Summary",
  viewer: "ana",
};

export const changedFile = {
  additions: 1,
  cut: false,
  deletions: 0,
  patch: "@@ -0,0 +1,1 @@\n+new line",
  path: "src/one.ts",
  previousPath: null,
  status: "added",
};

export function compared(head: string): CodePullRequestCompareResponse {
  const commits =
    head === "empty"
      ? []
      : [
          {
            author: "ana",
            date: "2026-01-01T00:00:00Z",
            login: "ana",
            sha: head.repeat(10),
            title: `Commit ${head}`,
          },
        ];

  return {
    behindBy: 0,
    commitCount: commits.length,
    commits,
    existing: null,
    files: commits.length ? [changedFile] : [],
    filesMissing: false,
    status: "ready",
    url: "https://github.com/acme/app/compare/main...ana:one",
    version: `main...${head}`,
  };
}

let newPageCount = 0;

export async function prepareNew(
  canTriage = true,
  mockViewport = false,
  open = true
) {
  const path = `/new-pr-${++newPageCount}`;
  const page = await renderPage(path, mockViewport);

  const branches = spyOn(
    client,
    "listCodePullRequestBranches"
  ).mockResolvedValue({ ...branchList, canTriage });

  const compare = spyOn(client, "compareCodePullRequest").mockImplementation(
    async (_, _base, head) => compared(head)
  );

  const create = spyOn(client, "createCodePullRequest").mockResolvedValue({
    failed: [],
    number: 8,
  });

  const options = spyOn(client, "getCodePullRequestOptions").mockResolvedValue({
    hiddenLabels: 0,
    hiddenPeople: 0,
    labels: [{ color: "222222", name: "feature" }],
    people: ["ana", "lee"],
    status: "ready",
  });

  cleanups.push(() => {
    branches.mockRestore();
    compare.mockRestore();
    create.mockRestore();
    options.mockRestore();
  });

  if (open) {
    await clickNew(page.container);
  }

  return { ...page, branches, compare, create, options, path };
}

export async function clickNew(container: HTMLElement) {
  const link = await waitFor(() =>
    container.querySelector<HTMLAnchorElement>('a[href="/pull-requests/new"]')
  );

  await act(async () => link.click());
}

export function buttonNamed(label: string, scope: ParentNode = document) {
  return waitFor(() =>
    [...scope.querySelectorAll("button")].find(
      (item) =>
        item.getAttribute("aria-label") === label ||
        item.textContent?.trim() === label
    )
  );
}

export async function clickNamed(label: string, scope?: ParentNode) {
  const button = await buttonNamed(label, scope);
  await act(async () => button.click());
}

export async function typeIn(
  input: HTMLInputElement | HTMLTextAreaElement,
  text: string
) {
  await act(async () => {
    const prototype =
      input.tagName === "INPUT"
        ? window.HTMLInputElement.prototype
        : window.HTMLTextAreaElement.prototype;

    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(input, text);
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
}

export async function chooseOption(value: string) {
  const option = await waitFor(() =>
    document.querySelector<HTMLElement>(`[role=option][data-value="${value}"]`)
  );

  await act(async () => option.click());
}

export async function chooseHead(container: HTMLElement, name: string) {
  const trigger = await waitFor(() =>
    container.querySelector<HTMLButtonElement>(
      'button[aria-label^="Head branch"]'
    )
  );

  if (trigger.getAttribute("aria-expanded") !== "true") {
    await act(async () => trigger.click());
  }

  await chooseOption(name);
}

export function titleField(container: HTMLElement) {
  return waitFor(() =>
    container.querySelector<HTMLInputElement>('input[aria-label="Title"]')
  );
}

export function descriptionField(container: HTMLElement) {
  return waitFor(() =>
    container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Description"]'
    )
  );
}

export function pressEnter(
  input: HTMLElement,
  shortcut: boolean,
  isComposing = false
) {
  return act(async () => {
    const mac = isPrimaryKey(new KeyboardEvent("keydown", { metaKey: true }));
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        ctrlKey: shortcut && !mac,
        isComposing,
        key: "Enter",
        metaKey: shortcut && mac,
      })
    );
  });
}
