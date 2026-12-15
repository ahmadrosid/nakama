import { afterEach, expect, spyOn, test } from "bun:test";
import type { GithubAccountResponse } from "@nakama/core/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { CodeModeSettings } from "@/components/CodeModeSettings";
import { AppContext } from "@/context/app-context-shared";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { ThemeProvider } from "@/context/theme-context";
import { client } from "@/lib/client";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

async function waitFor<T>(find: () => T | null | undefined): Promise<T> {
  for (let tries = 0; tries < 50; tries++) {
    const found = find();

    if (found) {
      return found;
    }

    await act(() => Bun.sleep(10));
  }

  throw new Error("Element not found");
}

async function renderSettings(account: GithubAccountResponse) {
  const accountSpy = spyOn(client, "getGithubAccount").mockResolvedValue(
    account
  );

  // One provider: with none, the page shows the setup form instead.
  const providersSpy = spyOn(client, "listProviders").mockResolvedValue({
    defaultProviderId: "provider_1",
    providers: [
      {
        createdAt: "2026-12-01T00:00:00Z",
        hasApiKey: true,
        id: "provider_1",
        label: "DeepSeek",
        modelCount: 4,
        type: "deepseek",
      },
    ],
  });

  const modelsSpy = spyOn(client, "getModels").mockResolvedValue({
    currentProviderId: "provider_1",
    displayName: null,
    models: [],
    provider: null,
    providers: [],
  });

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  cleanups.push(async () => {
    accountSpy.mockRestore();
    providersSpy.mockRestore();
    modelsSpy.mockRestore();

    await act(async () => root.unmount());
    container.remove();
  });

  await act(async () => {
    root.render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <AuthContext.Provider
          value={
            /* SAFETY: The closed Add provider form reads only isAuthenticated. */
            { isAuthenticated: false } as AuthContextValue
          }
        >
          <AppContext.Provider
            value={
              /* SAFETY: createProvider runs only on submit, which this test never does. */
              {
                createProvider: () => Promise.reject(new Error("unused")),
              } as never
            }
          >
            <ThemeProvider>
              <CodeModeSettings />
            </ThemeProvider>
          </AppContext.Provider>
        </AuthContext.Provider>
      </QueryClientProvider>
    );
  });

  return { accountSpy, container };
}

function githubRow(container: HTMLElement) {
  return container.querySelector('[aria-labelledby="code-settings-github"]');
}

test("the GitHub CLI row shows the account gh is signed in to", async () => {
  const { accountSpy, container } = await renderSettings({
    login: "acme-dev",
    status: "ready",
  });

  await waitFor(() => githubRow(container)?.textContent?.includes("acme-dev"));

  expect(accountSpy).toHaveBeenCalledTimes(1);
});

test("the GitHub CLI row shows no account when gh is signed out", async () => {
  const { container } = await renderSettings({
    login: null,
    status: "signed-out",
  });

  await waitFor(() => githubRow(container)?.querySelector(".bg-destructive"));

  expect(githubRow(container)?.querySelector(".bg-emerald-500")).toBeNull();
});
