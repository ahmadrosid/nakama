import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import type {
  CodeBranchesResponse,
  CodeSessionFolderResponse,
} from "@nakama/core/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { BranchPicker, CodeSessionFolder } from "@/components/CodeModeBranches";
import { BranchesDialog } from "@/components/CodeModeBranchesDialog";
import { client } from "@/lib/client";

const branches: CodeBranchesResponse = {
  branches: [
    { commitsNotInMain: 0, head: "a1", name: "main", openIn: "~/code/app" },
    { commitsNotInMain: 2, head: "b2", name: "feature", openIn: null },
    { commitsNotInMain: 1, head: "c3", name: "busy", openIn: "~/code/other" },
  ],
  changedFiles: [],
  changedFilesCount: 0,
  current: "main",
  main: "main",
  running: false,
};

const folder: CodeSessionFolderResponse = {
  branch: "main",
  isGit: true,
  project: "app",
  worktree: "app-1234",
};

const target = { projectPath: "/code/app" };

const list = spyOn(client, "listCodeBranches");

const create = spyOn(client, "createCodeBranch");

const switchTo = spyOn(client, "switchCodeBranch");

const remove = spyOn(client, "deleteCodeBranch");

const getFolder = spyOn(client, "getCodeSessionFolder");

const commits = spyOn(client, "getCodeBranchCommits");

const spies = [list, create, switchTo, remove, getFolder, commits];

let container: HTMLDivElement;

let root: Root;

let queryClient: QueryClient;

const settle = (ms = 0) =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

async function render(children: ReactNode) {
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    )
  );
  await settle();
}

function button(label: string) {
  const found = document.querySelector<HTMLButtonElement>(
    `button[aria-label="${label}"]`
  );

  if (!found) {
    throw new Error(`No button ${label}`);
  }

  return found;
}

function byText(text: string) {
  const found = [...document.querySelectorAll("button")].find(
    (item) => item.textContent === text
  );

  if (!found) {
    throw new Error(`No button ${text}`);
  }

  return found;
}

function option(text: string) {
  const found = [
    ...document.querySelectorAll<HTMLElement>("[role=option]"),
  ].find((item) => item.textContent?.startsWith(text));

  if (!found) {
    throw new Error(`No option ${text}`);
  }

  return found;
}

async function click(element: HTMLElement) {
  await act(async () => element.click());
  await settle();
}

async function type(value: string) {
  const input = document.querySelector<HTMLInputElement>("input");

  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )?.set?.call(input, value);
    input?.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await settle(250);
  await settle();
}

beforeEach(() => {
  list.mockResolvedValue(branches);
  create.mockResolvedValue(undefined);
  switchTo.mockResolvedValue(undefined);
  remove.mockResolvedValue(undefined);
  getFolder.mockResolvedValue(folder);
  commits.mockResolvedValue({ titles: ["one", "two"] });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  queryClient.clear();
  container.remove();

  for (const spy of spies) {
    spy.mockReset();
  }
});

test("switches to a free branch, not to one open in another folder", async () => {
  await render(<BranchPicker branch="main" target={target} />);
  expect(list).not.toHaveBeenCalled();
  await click(button("Branch: main"));

  expect(option("main").getAttribute("aria-selected")).toBe("true");
  expect(option("busy").getAttribute("aria-disabled")).toBe("true");
  await click(option("busy"));
  expect(switchTo).not.toHaveBeenCalled();

  await click(option("feature"));
  expect(switchTo).toHaveBeenCalledWith(target, "feature");
});

test("reads the branch at once when the project does not name it", async () => {
  await render(<BranchPicker branch={null} target={target} />);
  button("Branch: main");
});

test("offers a new branch only when no branch has the name", async () => {
  await render(<BranchPicker branch="main" target={target} />);
  await click(button("Branch: main"));
  await type("feature");
  expect(() => option("Create")).toThrow();

  await type("fix/title");
  await click(option("Create fix/title"));
  expect(create).toHaveBeenCalledWith(target, "fix/title");

  await render(<BranchPicker branch="fix/title" target={target} />);
  button("Branch: fix/title");
});

test("changed files block a switch and keep create", async () => {
  list.mockResolvedValue({
    ...branches,
    changedFiles: ["draft.txt"],
    changedFilesCount: 1,
  });
  await render(<BranchPicker branch="main" target={target} />);
  await click(button("Branch: main"));

  expect(document.body.textContent).toContain("draft.txt");
  expect(option("feature").getAttribute("aria-disabled")).toBe("true");
  await type("new");
  expect(option("Create new").getAttribute("aria-disabled")).not.toBe("true");
});

test("New branch asks for a name and a base, also with changed files", async () => {
  list.mockResolvedValue({
    ...branches,
    changedFiles: ["draft.txt"],
    changedFilesCount: 1,
  });
  await render(<BranchPicker branch="main" target={target} />);
  await click(button("Branch: main"));
  await click(option("New branch"));

  await type("feature");
  expect(byText("Create branch").disabled).toBe(true);
  await type(" fix/title ");

  await click(byText("feature"));
  await click(byText("Create branch"));
  expect(create).toHaveBeenCalledWith(target, "fix/title", "feature");
  expect(document.querySelector("[role=dialog]")).toBeNull();
});

test("an open session manages the branches of its own folder", async () => {
  await render(<BranchPicker branch="main" target={{ sessionId: "s1" }} />);
  await click(button("Branch: main"));
  await click(option("Manage branches"));
  expect(button("Delete main").disabled).toBe(true);
  expect(button("Delete feature").disabled).toBe(false);
  expect(list.mock.calls.at(-1)?.[0]).toEqual({ sessionId: "s1" });
});

test("a running session blocks both, and a refusal stays on screen", async () => {
  await render(<BranchPicker branch="main" busy target={target} />);
  await click(button("Branch: main"));
  expect(option("New branch").getAttribute("aria-disabled")).toBe("true");
  await type("new");
  expect(option("Create new").getAttribute("aria-disabled")).toBe("true");

  await render(<BranchPicker branch="main" target={target} />);
  create.mockRejectedValue(new Error("refused"));
  await click(option("Create new"));
  expect(document.querySelector("[role=alert]")?.textContent).toContain(
    "refused"
  );
});

test("an open session shows its place during a turn and reads the branch after it", async () => {
  await render(<CodeSessionFolder busy sessionId="s1" />);
  expect(container.textContent).toContain("app");
  expect(container.textContent).toContain("Worktree");
  button("Branch: main");

  getFolder.mockResolvedValue({ ...folder, branch: "by-agent" });
  await render(<CodeSessionFolder busy={false} sessionId="s1" />);
  await settle();
  button("Branch: by-agent");
});

test("a folder without Git has no branch picker", async () => {
  getFolder.mockResolvedValue({
    branch: null,
    isGit: false,
    project: "plain",
    worktree: null,
  });
  await render(<CodeSessionFolder busy={false} sessionId="s1" />);
  expect(container.textContent).toContain("plain");
  expect(container.textContent).toContain("Local");
  expect(container.querySelector("button")).toBeNull();
});

test("the dialog deletes a branch at the commit it showed", async () => {
  await render(<BranchesDialog onClose={() => undefined} target={target} />);
  expect(button("Delete main").disabled).toBe(true);
  expect(button("Delete busy").disabled).toBe(true);

  await click(button("Delete feature"));
  expect(document.body.textContent).toContain("two");
  expect(remove).not.toHaveBeenCalled();

  await click(byText("Delete"));
  expect(remove).toHaveBeenCalledWith(target, "feature", "b2");
});
