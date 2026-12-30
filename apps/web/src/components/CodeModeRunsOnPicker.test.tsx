import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import type {
  CodeWorktree,
  CodeWorktreeStatusResponse,
} from "@nakama/core/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RunsOnPicker } from "@/components/CodeModeRunsOnPicker";
import { client } from "@/lib/client";

const project = {
  absolutePath: "/repo/app",
  branch: "main",
  isGit: true,
  name: "app",
  path: "~/repo/app",
};

const tree = (
  name: string,
  fields: Partial<CodeWorktree> = {}
): CodeWorktree => ({
  absolutePath: `/worktrees/app-${name}`,
  branch: `nakama/${name}`,
  missing: false,
  name,
  running: false,
  sessionCount: 1,
  ...fields,
});

const status: CodeWorktreeStatusResponse = {
  branch: "nakama/login",
  changedFiles: ["draft.txt"],
  changedFilesCount: 1,
  commitsOnNoBranch: 0,
  missing: false,
  running: false,
  sessionCount: 1,
  snapshot: "seen",
  submodules: false,
};

const list = spyOn(client, "listCodeWorktrees");

const branches = spyOn(client, "listCodeBranches");

const create = spyOn(client, "createCodeWorktree");

const getStatus = spyOn(client, "getCodeWorktreeStatus");

const remove = spyOn(client, "removeCodeWorktree");

const init = spyOn(client, "initCodeProjectGit");

let container: HTMLDivElement;

let root: Root;

let picks: Array<string | null>;

beforeEach(() => {
  list.mockResolvedValue({
    worktrees: [
      tree("login", { branch: "fix/login" }),
      tree("gone", { missing: true }),
      tree("busy", { running: true }),
    ],
  });
  branches.mockResolvedValue({
    branches: ["main", "dev"].map((name) => ({
      commitsNotInMain: 0,
      head: name,
      name,
      openIn: null,
    })),
    changedFiles: [],
    changedFilesCount: 0,
    current: "main",
    main: "main",
    running: false,
  });
  create.mockResolvedValue(undefined);
  getStatus.mockResolvedValue(status);
  remove.mockResolvedValue({ sessionIds: [] });
  init.mockResolvedValue({ project });
  picks = [];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();

  for (const spy of [list, branches, create, getStatus, remove, init]) {
    spy.mockReset();
  }
});

async function waitFor<T>(find: () => T | null | undefined): Promise<T> {
  const deadline = Date.now() + 4000;

  while (Date.now() < deadline) {
    const found = find();

    if (found) {
      return found;
    }

    await act(() => new Promise<void>((resolve) => setTimeout(resolve)));
  }

  throw new Error("Element not found");
}

const option = (text: string) =>
  waitFor(() =>
    [...document.querySelectorAll<HTMLElement>("[role=option]")].find((item) =>
      item.textContent?.startsWith(text)
    )
  );

const button = (text: string) =>
  waitFor(() =>
    [...document.querySelectorAll("button")].find(
      (item) =>
        (item.textContent === text ||
          item.getAttribute("aria-label") === text) &&
        !item.disabled
    )
  );

async function open(picked?: string, isGit = true) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <RunsOnPicker
          onPick={(name) => picks.push(name)}
          picked={picked}
          project={{ ...project, isGit }}
          task={"Fix the retry loop\nmore"}
          worktree={false}
        />
      </QueryClientProvider>
    );
  });

  const trigger = await button(`Runs on: ${picked ?? "Local"}`);
  await act(async () => trigger.click());
}

test("lists the worktrees when it opens, and picks one that still exists", async () => {
  await open();
  const login = await option("login");
  expect(login.textContent).toContain("fix/login");

  const gone = await option("gone");
  expect(gone.getAttribute("aria-disabled")).toBe("true");
  await act(async () => gone.click());
  expect(picks).toEqual([]);

  await act(async () => login.click());
  expect(picks).toEqual(["login"]);
});

test("with no worktree it offers only a new one", async () => {
  list.mockResolvedValue({ worktrees: [] });
  await open();
  await waitFor(() => document.body.textContent?.includes("No worktrees"));
  expect(document.querySelector("input[type=text], [cmdk-input]")).toBeNull();
  expect(document.body.textContent).not.toContain("Manage worktrees");

  const item = await button("New worktree");
  await act(async () => item.click());
  await button("Create worktree");
});

test("a folder without Git offers to initialize it, not a worktree", async () => {
  await open(undefined, false);
  await waitFor(() =>
    document.body.textContent?.includes("Not a Git repository")
  );
  expect(list).not.toHaveBeenCalled();
  expect(document.body.textContent).not.toContain("New worktree");

  init.mockRejectedValueOnce(new Error("refused"));
  const item = await button("Initialize Git");
  await act(async () => item.click());
  await waitFor(() => document.body.textContent?.includes("refused"));

  const again = await button("Initialize Git");
  await act(async () => again.click());
  expect(init).toHaveBeenLastCalledWith("/repo/app");
});

test("a project with no commit needs no base branch", async () => {
  list.mockResolvedValue({ worktrees: [] });
  branches.mockResolvedValue({
    branches: [],
    changedFiles: ["draft.txt"],
    changedFilesCount: 1,
    current: "main",
    main: "main",
    running: false,
  });
  await open();
  const item = await button("New worktree");
  await act(async () => item.click());
  const submit = await button("Create worktree");
  expect(document.body.textContent).not.toContain("Base branch");
  expect(document.body.textContent).toContain("starts empty");
  await act(async () => submit.click());
  await waitFor(() => picks.length > 0);

  expect(create).toHaveBeenCalledWith(
    "/repo/app",
    "fix-the-retry-loop",
    "main"
  );
});

test("a new worktree takes its name from the task and its base from the list", async () => {
  await open();
  const item = await option("New worktree");
  await act(async () => item.click());

  const base = await button("dev");
  await act(async () => base.click());
  const submit = await button("Create worktree");
  await act(async () => submit.click());
  await waitFor(() => picks.length > 0);

  expect(create).toHaveBeenCalledWith("/repo/app", "fix-the-retry-loop", "dev");
  expect(picks).toEqual(["fix-the-retry-loop"]);
});

test("Remove shows what is lost first, and picks nothing itself", async () => {
  await open("login");
  const item = await option("Manage worktrees");
  await act(async () => item.click());

  const busy = await waitFor(() =>
    document.querySelector<HTMLButtonElement>(
      'button[aria-label="Remove busy"]'
    )
  );

  expect(busy.disabled).toBe(true);

  const login = await button("Remove login");
  await act(async () => login.click());
  await waitFor(() => document.body.textContent?.includes("draft.txt"));
  expect(remove).not.toHaveBeenCalled();

  const confirm = await button("Remove");
  await act(async () => confirm.click());
  await waitFor(() => remove.mock.calls.length > 0);
  expect(remove).toHaveBeenCalledWith("/repo/app", "login", "seen");
  expect(picks).toEqual([]);
});
