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
    models: [{ id: "sonnet", name: "Sonnet" }],
  });

  const readModels = spyOn(client, "readCodingAgentModels").mockResolvedValue({
    enabledModelIds: ["sonnet-5"],
    models: [
      { id: "sonnet-5", name: "Sonnet 5" },
      { id: "sonnet-4-6", name: "Sonnet 4.6" },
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

  // The agent's models load as a checklist, the newest ones ticked.
  const modelBox = (name: string) =>
    [...document.body.querySelectorAll("label")]
      .find((label) => label.textContent === name)
      ?.querySelector("input");

  expect(readModels).toHaveBeenCalledWith("claude");
  expect(modelBox("Sonnet 5")?.checked).toBe(true);
  expect(modelBox("Sonnet 4.6")?.checked).toBe(false);

  await act(async () => modelBox("Sonnet 4.6")?.click());

  const submit = [...document.body.querySelectorAll("button")].find(
    (button) => button.textContent === "Add provider"
  );

  await act(async () => submit?.click());

  expect(createCodingAgent).toHaveBeenCalledWith({
    agent: "claude",
    enabledModelIds: ["sonnet-5", "sonnet-4-6"],
  });
  expect(added).toEqual(["claude"]);

  createCodingAgent.mockRestore();
  readModels.mockRestore();
});
