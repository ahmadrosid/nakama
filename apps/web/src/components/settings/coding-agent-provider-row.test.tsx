import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import type { CodingAgentProviderSummary } from "@nakama/core/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { client } from "@/lib/client";
import { CodingAgentModelPicker } from "./coding-agent-models";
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
  modelEfforts: { "opus-5": "high" },
  models: [
    {
      efforts: [
        { id: "high", name: "High" },
        { id: "max", name: "Max" },
      ],
      id: "opus-5",
      name: "Opus 5",
    },
    { efforts: [], id: "opus-4-8", name: "Opus 4.8" },
  ],
};

test("Manage adds an older model to the picker", async () => {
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

  await act(async () =>
    document.body
      .querySelector<HTMLButtonElement>('[aria-label="Add Opus 4.8"]')
      ?.click()
  );

  // A model with no effort levels gets no effort menu.
  expect(
    document.body.querySelector('[aria-label^="Opus 4.8 effort"]')
  ).toBeNull();
  expect(
    document.body.querySelector('[aria-label="Opus 5 effort: High"]')
  ).not.toBeNull();

  const save = [...document.body.querySelectorAll("button")].find(
    (button) => button.textContent === "Save"
  );

  await act(async () => save?.click());

  expect(update).toHaveBeenCalledWith("claude", {
    enabledModelIds: ["opus-5", "opus-4-8"],
    modelEfforts: { "opus-5": "high" },
  });

  update.mockRestore();
});

test("more chips than two rows hide behind Show more", async () => {
  // No layout in tests: report a third row of chips. The real sizes live on
  // Element.prototype, so deleting these own properties restores them.
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
    configurable: true,
    get: () => 112,
  });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get: () => 72,
  });

  await act(async () =>
    root.render(
      <CodingAgentModelPicker
        agentLabel="OpenCode"
        disabled={false}
        models={provider.models}
        onChange={() => undefined}
        value={{ enabledModelIds: ["opus-5"], modelEfforts: {} }}
      />
    )
  );

  const toggle = [...container.querySelectorAll("button")].find(
    (button) => button.getAttribute("aria-expanded") !== null
  );

  expect(toggle?.getAttribute("aria-expanded")).toBe("false");

  await act(async () => toggle?.click());

  expect(toggle?.getAttribute("aria-expanded")).toBe("true");

  Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
  Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
});
