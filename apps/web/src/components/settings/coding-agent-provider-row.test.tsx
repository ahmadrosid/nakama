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

test("Refresh models shows new models and keeps unsaved changes", async () => {
  const refreshed = {
    ...provider,
    models: [
      { efforts: [], id: "opus-5-5", name: "Opus 5.5" },
      ...provider.models,
    ],
  };

  const refresh = spyOn(client, "refreshCodingAgentProvider").mockResolvedValue(
    refreshed
  );

  const update = spyOn(client, "updateCodingAgentProvider").mockResolvedValue(
    refreshed
  );

  const render = (current: CodingAgentProviderSummary) =>
    act(async () =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <CodingAgentProviderRow
            busy={false}
            compact
            onRemove={async () => undefined}
            provider={current}
          />
        </QueryClientProvider>
      )
    );

  const click = (find: (button: HTMLButtonElement) => boolean) =>
    act(async () => {
      const button = [...document.body.querySelectorAll("button")].find(find);
      expect(button).toBeDefined();
      button?.click();
    });

  const queryClient = new QueryClient();

  try {
    document.body.append(container);
    await render(provider);
    await click(
      (button) => button.getAttribute("aria-label") === "Claude Code actions"
    );
    await act(async () =>
      [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')]
        .find((item) => item.textContent === "Manage")
        ?.click()
    );
    await click(
      (button) => button.getAttribute("aria-label") === "Add Opus 4.8"
    );
    await click((button) => button.textContent === "Refresh");
    expect(refresh).toHaveBeenCalledWith("claude");

    // The providers query brings the saved list.
    await render(refreshed);
    await click(
      (button) => button.getAttribute("aria-label") === "Add Opus 5.5"
    );
    await click((button) => button.textContent === "Save");

    expect(update).toHaveBeenCalledWith("claude", {
      enabledModelIds: ["opus-5", "opus-4-8", "opus-5-5"],
      modelEfforts: { "opus-5": "high" },
    });
  } finally {
    refresh.mockRestore();
    update.mockRestore();
    container.remove();
  }
});

test("Refresh stays when every model is on", async () => {
  let refreshes = 0;

  await act(async () =>
    root.render(
      <CodingAgentModelPicker
        agentLabel="Claude Code"
        disabled={false}
        models={provider.models}
        onChange={() => undefined}
        onRefresh={() => {
          refreshes += 1;
        }}
        value={{ enabledModelIds: ["opus-5", "opus-4-8"], modelEfforts: {} }}
      />
    )
  );

  expect(container.querySelector('button[aria-label^="Add "]')).toBeNull();

  await act(async () =>
    [...container.querySelectorAll("button")]
      .find((button) => button.textContent === "Refresh")
      ?.click()
  );

  expect(refreshes).toBe(1);
});

test("more chips than two rows hide behind Show more and a search", async () => {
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

  const models = [
    { efforts: [], id: "anthropic/opus-5", name: "Opus 5" },
    { efforts: [], id: "anthropic/sonnet-5", name: "Sonnet 5" },
    // OpenCode puts the provider in the name.
    { efforts: [], id: "bedrock/sonnet-5", name: "Bedrock/Sonnet 5" },
    { efforts: [], id: "google/gemini-3-pro", name: "Gemini 3 Pro" },
  ];

  const added: string[] = [];

  await act(async () =>
    root.render(
      <CodingAgentModelPicker
        agentLabel="OpenCode"
        disabled={false}
        models={models}
        onChange={(value) => added.push(...value.enabledModelIds.slice(1))}
        value={{ enabledModelIds: ["anthropic/opus-5"], modelEfforts: {} }}
      />
    )
  );

  const toggle = [...container.querySelectorAll("button")].find(
    (button) => button.getAttribute("aria-expanded") !== null
  );

  expect(toggle?.getAttribute("aria-expanded")).toBe("false");

  await act(async () => toggle?.click());

  expect(toggle?.getAttribute("aria-expanded")).toBe("true");

  const search = container.querySelector<HTMLInputElement>(
    'input[aria-label="Search models to add"]'
  );

  // React reads the value through the native setter.
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(search),
      "value"
    )?.set?.call(search, "sonnet bedrock");
    search?.dispatchEvent(new window.Event("input", { bubbles: true }));
  });

  const chips = [
    ...container.querySelectorAll<HTMLButtonElement>(
      'button[aria-label^="Add "]'
    ),
  ];

  expect(chips.map((chip) => chip.getAttribute("aria-label"))).toEqual([
    "Add Sonnet 5 from Bedrock",
  ]);

  await act(async () => chips[0]?.click());

  expect(added).toEqual(["bedrock/sonnet-5"]);

  Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
  Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
});
