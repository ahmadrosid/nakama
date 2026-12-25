import { afterEach, expect, spyOn, test } from "bun:test";
import {
  type CodePullRequestOptionsResponse,
  NO_ASSIGNEE,
} from "@nakama/core/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { client } from "@/lib/client";
import { IssueFilters } from "./CodeIssuesControls";
import type { IssueFilterValues } from "./CodeIssuesPage";

const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup();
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

test("searching the assignee filter for its unassigned option finds it", async () => {
  const options = spyOn(client, "getCodePullRequestOptions").mockResolvedValue({
    hiddenLabels: 0,
    hiddenPeople: 0,
    labels: [],
    people: ["ana"],
    status: "ready",
  } satisfies CodePullRequestOptionsResponse);

  const changes: Partial<IssueFilterValues>[] = [];
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const queryClient = new QueryClient();

  cleanups.push(() => {
    act(() => root.unmount());
    queryClient.clear();
    container.remove();
    options.mockRestore();
  });

  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <IssueFilters
          active={0}
          filters={{ assignee: "", label: "", show: "everyone" }}
          onChange={(change) => changes.push(change)}
          onClear={() => undefined}
          path="/repo"
        />
      </QueryClientProvider>
    )
  );

  await act(async () => container.querySelector("button")?.click());

  const submenu = await waitFor(() =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent?.startsWith("Assignee")
    )
  );

  await act(async () => submenu.click());

  const input = await waitFor(() =>
    document.querySelector<HTMLInputElement>('input[aria-label^="Search"]')
  );

  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )?.set?.call(input, "no assignees");
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });

  const found = document.querySelectorAll<HTMLElement>(
    '[role="menuitemcheckbox"]'
  );

  expect(found).toHaveLength(1);

  await act(async () => found[0]?.click());

  expect(changes).toEqual([{ assignee: NO_ASSIGNEE }]);
});
