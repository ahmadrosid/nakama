import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import type { CodingAgentProviderSummary } from "@nakama/core/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { client } from "@/lib/client";
import { CodingAgentProviderRow } from "./coding-agent-provider-row";

let container: HTMLDivElement;

let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
});

const provider: CodingAgentProviderSummary = {
  acpAgent: { args: [], command: "claude" },
  agent: "claude",
  createdAt: "2026-12-16T00:00:00.000Z",
  enabledModelIds: ["opus-5"],
  label: "Claude Code",
  models: [
    { id: "opus-5", name: "Opus 5" },
    { id: "opus-4-8", name: "Opus 4.8" },
  ],
};

test("Manage turns an older model on", async () => {
  const update = spyOn(client, "updateCodingAgentProvider").mockResolvedValue({
    ...provider,
    enabledModelIds: ["opus-5", "opus-4-8"],
  });

  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <table>
          <tbody>
            <CodingAgentProviderRow
              busy={false}
              onRemove={async () => undefined}
              provider={provider}
            />
          </tbody>
        </table>
      </QueryClientProvider>
    )
  );

  expect(container.textContent).toContain("1 model");

  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('[aria-label="Manage Claude Code"]')
      ?.click()
  );

  const older = [...document.body.querySelectorAll("label")].find((label) =>
    label.textContent?.includes("Opus 4.8")
  );

  await act(async () => older?.querySelector("input")?.click());

  const save = [...document.body.querySelectorAll("button")].find(
    (button) => button.textContent === "Save"
  );

  await act(async () => save?.click());

  expect(update).toHaveBeenCalledWith("claude", {
    enabledModelIds: ["opus-5", "opus-4-8"],
  });

  update.mockRestore();
});
