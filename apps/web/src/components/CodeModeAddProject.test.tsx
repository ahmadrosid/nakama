import { afterEach, expect, spyOn, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { AddProjectButton } from "@/components/CodeModeAddProject";
import { client } from "@/lib/client";
import { useSelectedCodeProject } from "@/lib/code-mode";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

async function waitFor<T>(find: () => T | null | undefined): Promise<T> {
  for (let tries = 0; tries < 400; tries++) {
    const found = find();

    if (found) {
      return found;
    }

    await act(() => Bun.sleep(10));
  }

  throw new Error("Element not found");
}

function byText<T extends HTMLElement>(selector: string, text: string) {
  return [...document.querySelectorAll<T>(selector)].find(
    (element) => element.textContent?.trim() === text
  );
}

async function type(input: HTMLInputElement, text: string) {
  // React tracks the value; set it through the native setter so onChange runs.
  const setValue = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(input),
    "value"
  )?.set;

  await act(async () => {
    setValue?.call(input, text);

    // happy-dom gives each document a window with its own Event class.
    const view = input.ownerDocument.defaultView;

    if (!view) {
      throw new Error("The input has no window");
    }

    input.dispatchEvent(new view.Event("input", { bubbles: true }));
  });
}

test("Clone turns off when the pasted URL leaves the search box", async () => {
  const spy = spyOn(client, "listGithubRepositories").mockResolvedValue({
    repositories: [],
    status: "ready",
  });

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  cleanups.push(async () => {
    spy.mockRestore();

    await act(async () => root.unmount());
    container.remove();
  });

  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <AddProjectButton />
      </QueryClientProvider>
    );
  });

  const trigger = await waitFor(() =>
    container.querySelector<HTMLButtonElement>('[aria-label="Add project"]')
  );

  await act(async () => trigger.click());

  const githubChoice = await waitFor(() =>
    byText('[role="menuitem"]', "Start from GitHub")
  );

  await act(async () => githubChoice.click());

  const search = await waitFor(() =>
    document.querySelector<HTMLInputElement>(
      'input[aria-label="Search repositories"]'
    )
  );

  const cloneButton = () => byText<HTMLButtonElement>("button", "Clone");

  await type(search, "https://github.com/acme/billing-api");
  expect(cloneButton()?.disabled).toBe(false);

  await type(search, "billing");
  expect(cloneButton()?.disabled).toBe(true);
});

function PickedProject() {
  return <data>{useSelectedCodeProject()}</data>;
}

test("Start from scratch adds today's scratch folder and picks it", async () => {
  const project = {
    absolutePath: "/home/ada/code/scratch-2026-12-21",
    branch: null,
    isGit: true,
    name: "scratch-2026-12-21",
    path: "~/code/scratch-2026-12-21",
  };

  const spy = spyOn(client, "startScratchCodeProject").mockResolvedValue({
    project,
  });

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  cleanups.push(async () => {
    spy.mockRestore();

    await act(async () => root.unmount());
    container.remove();
  });

  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <AddProjectButton />
        <PickedProject />
      </QueryClientProvider>
    );
  });

  const trigger = await waitFor(() =>
    container.querySelector<HTMLButtonElement>('[aria-label="Add project"]')
  );

  await act(async () => trigger.click());

  const scratchChoice = await waitFor(() =>
    byText('[role="menuitem"]', "Start from scratch")
  );

  await act(async () => scratchChoice.click());

  await waitFor(
    () => container.querySelector("data")?.textContent === project.path
  );
  expect(spy).toHaveBeenCalledTimes(1);
});
