import { expect, spyOn, test } from "bun:test";
import { setImmediate } from "node:timers/promises";
import type { SystemStatusResponse } from "@nakama/core/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { AuthContext } from "@/context/auth-context-shared";
import { client } from "@/lib/client";
import { LlmUsageTab } from "./StatusPage";

test("a failed refresh keeps the usage that is already on screen", async () => {
  // SAFETY: The usage tab reads only llmUsage; the hook fills in the workers.
  const status: SystemStatusResponse = {
    llmUsage: {
      costEstimated: false,
      currentModel: "usage-test-model",
      daily: [],
      displayName: "OpenAI",
      estimatedCostUsd: 0,
      inputTokens: 0,
      models: [],
      outputTokens: 0,
      provider: "openai",
      providerConfigured: true,
      requestCount: 0,
      totalTokens: 0,
      trackedSince: "2026-06-22T10:00:00.000Z",
    },
  } as never;

  let down = false;

  const forOrg = spyOn(client, "forOrg").mockReturnValue(
    // SAFETY: The status query calls only this method of the org client.
    {
      getSystemStatus: async () => {
        if (down) {
          throw new Error("offline");
        }

        return status;
      },
    } as never
  );

  const queries = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  const container = document.createElement("div");
  const root = createRoot(container);

  const shown = async (selector: string) => {
    const deadline = Date.now() + 2000;

    while (!container.querySelector(selector) && Date.now() < deadline) {
      await act(() => setImmediate());
    }
  };

  try {
    await act(async () =>
      root.render(
        <MemoryRouter>
          <QueryClientProvider client={queries}>
            <AuthContext.Provider
              // SAFETY: Without an active org, the tab asks for the status only.
              value={{ activeOrg: null, orgs: [] } as never}
            >
              <LlmUsageTab />
            </AuthContext.Provider>
          </QueryClientProvider>
        </MemoryRouter>
      )
    );
    await shown("section");
    const usage = container.querySelector("section")?.textContent;

    down = true;
    await act(() => queries.refetchQueries());
    await shown('[role="status"]');

    expect(usage).toBeTruthy();
    expect(container.querySelector("section")?.textContent).toBe(usage);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector('[role="status"]')).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    queries.clear();
    forOrg.mockRestore();
  }
});
