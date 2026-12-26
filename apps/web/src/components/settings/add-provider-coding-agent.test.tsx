import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AppContext } from "@/context/app-context-shared";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { client } from "@/lib/client";
import { AddProviderDialog } from "./ProviderSettingsCard";

let container: HTMLDivElement;

let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
});

test("a coding agent picked in Add provider is added with its own request", async () => {
  const createCodingAgent = spyOn(
    client,
    "createCodingAgentProvider"
  ).mockResolvedValue({
    acpAgent: { args: [], command: "claude" },
    agent: "claude",
    createdAt: "2026-12-16T00:00:00.000Z",
    enabledModelIds: ["sonnet"],
    label: "Claude Code",
    modelEfforts: {},
    models: [{ efforts: [], id: "sonnet", name: "Sonnet" }],
  });

  const efforts = [
    { id: "low", name: "Low" },
    { id: "high", name: "High" },
  ];

  const readModels = spyOn(client, "readCodingAgentModels").mockResolvedValue({
    enabledModelIds: ["default", "sonnet-5"],
    modelEfforts: { default: "high", "sonnet-4-6": "high", "sonnet-5": "high" },
    models: [
      { efforts, id: "default", name: "Default (recommended)" },
      { efforts, id: "sonnet-5", name: "Sonnet 5" },
      { efforts, id: "sonnet-4-6", name: "Sonnet 4.6" },
    ],
  });

  const added: string[] = [];

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider
          value={
            /* SAFETY: The form reads only isAuthenticated before anything is submitted. */
            { isAuthenticated: false } as AuthContextValue
          }
        >
          <AppContext.Provider
            value={
              /* SAFETY: An LLM provider is never submitted in this test. */
              {
                createProvider: () => Promise.reject(new Error("unused")),
              } as never
            }
          >
            <AddProviderDialog
              codingAgents={{
                available: ["claude", "codex"],
                onAddFailed: () => undefined,
                onAdded: (provider) => added.push(provider.agent),
              }}
              onAdded={() => undefined}
              onClosed={() => undefined}
              onOpenChange={() => undefined}
              open
            />
          </AppContext.Provider>
        </AuthContext.Provider>
      </QueryClientProvider>
    )
  );

  const trigger = document.body.querySelector<HTMLButtonElement>(
    '[aria-label="Select provider"]'
  );

  await act(async () => trigger?.click());

  const claude = [
    ...document.body.querySelectorAll<HTMLElement>("[cmdk-item]"),
  ].find((item) => item.textContent === "Claude Code");

  await act(async () => claude?.click());

  // The newest models load as rows, with High effort; the others as chips.
  const button = (label: string) =>
    document.body.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);

  // The list shows once the agent's models arrive.
  for (let tries = 0; tries < 400 && !button("Remove Sonnet 5"); tries++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }

  expect(readModels).toHaveBeenCalledWith("claude");
  expect(button("Remove Sonnet 5")).not.toBeNull();
  expect(button("Sonnet 5 effort: High")).not.toBeNull();
  expect(button("Remove Sonnet 4.6")).toBeNull();

  // Add Sonnet 4.6, then move it above Sonnet 5.
  await act(async () => button("Add Sonnet 4.6")?.click());

  await act(async () =>
    button("Move Sonnet 4.6")?.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, key: "ArrowUp" })
    )
  );

  const submit = [...document.body.querySelectorAll("button")].find(
    (button) => button.textContent === "Add provider"
  );

  await act(async () => submit?.click());

  expect(createCodingAgent).toHaveBeenCalledWith({
    agent: "claude",
    enabledModelIds: ["default", "sonnet-4-6", "sonnet-5"],
    modelEfforts: { default: "high", "sonnet-4-6": "high", "sonnet-5": "high" },
  });
  expect(added).toEqual(["claude"]);
  // Saving must not read the models again: each read starts the agent.
  expect(readModels).toHaveBeenCalledTimes(1);

  createCodingAgent.mockRestore();
  readModels.mockRestore();
});
