import { afterEach, expect, spyOn, test } from "bun:test";
import type {
  GithubAccountResponse,
  ProviderInstanceSummary,
} from "@nakama/core/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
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

const DEEPSEEK: ProviderInstanceSummary = {
  createdAt: "2026-12-01T00:00:00Z",
  hasApiKey: true,
  id: "provider_1",
  label: "DeepSeek",
  modelCount: 4,
  type: "deepseek",
};

async function renderSettings(
  account: GithubAccountResponse,
  providers: ProviderInstanceSummary[] = [DEEPSEEK]
) {
  const accountSpy = spyOn(client, "getGithubAccount").mockResolvedValue(
    account
  );

  const providersSpy = spyOn(client, "listProviders").mockResolvedValue({
    defaultProviderId: providers[0]?.id ?? null,
    providers,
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
            /* SAFETY: The Add provider form reads only isAuthenticated before a submit. */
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
              <MemoryRouter>
                <CodeModeSettings />
              </MemoryRouter>
            </ThemeProvider>
          </AppContext.Provider>
        </AuthContext.Provider>
      </QueryClientProvider>
    );
  });

  return { accountSpy, container };
}

function githubRow(container: HTMLElement) {
  return container.querySelector('[aria-labelledby="code-settings-general"]');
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

  const row = await waitFor(() => {
    const found = githubRow(container);

    return found?.textContent?.includes("Not signed in") ? found : null;
  });

  expect(row.textContent).not.toContain("acme-dev");
});

test("Add provider opens its dialog when no provider is saved yet", async () => {
  const { container } = await renderSettings(
    { login: "acme-dev", status: "ready" },
    []
  );

  const addButton = await waitFor(() =>
    container.querySelector<HTMLButtonElement>(
      'button[aria-label="Add provider"]'
    )
  );

  await act(async () => addButton.click());

  await waitFor(() => document.querySelector('[role="dialog"]'));
});

test("a provider row's menu opens the remove dialog", async () => {
  const { container } = await renderSettings({
    login: "acme-dev",
    status: "ready",
  });

  const menuButton = await waitFor(() =>
    container.querySelector<HTMLButtonElement>(
      'button[aria-label="DeepSeek actions"]'
    )
  );

  await act(async () => menuButton.click());

  const remove = await waitFor(() =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent?.trim() === "Remove"
    )
  );

  await act(async () => remove.click());

  await waitFor(() => document.querySelector('[role="dialog"]'));
});

function backgroundOption(container: HTMLElement, value: string) {
  return container.querySelector<HTMLInputElement>(
    `input[name="code-background"][value="${value}"]`
  );
}

test("a background pick is checked, and None turns the opacity slider off", async () => {
  const { container } = await renderSettings({
    login: "acme-dev",
    status: "ready",
  });

  const hilltop = await waitFor(() => backgroundOption(container, "hilltop"));

  await act(async () => hilltop.click());

  expect(hilltop.checked).toBe(true);

  const slider = await waitFor(() =>
    container.querySelector<HTMLInputElement>('input[aria-label="Opacity"]')
  );

  expect(slider.disabled).toBe(false);

  await act(async () => backgroundOption(container, "none")?.click());

  expect(slider.disabled).toBe(true);
});

test("the opacity slider shows its new value", async () => {
  const { container } = await renderSettings({
    login: "acme-dev",
    status: "ready",
  });

  await act(async () =>
    (await waitFor(() => backgroundOption(container, "planet")))?.click()
  );

  const slider = await waitFor(() =>
    container.querySelector<HTMLInputElement>('input[aria-label="Opacity"]')
  );

  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )?.set?.call(slider, "40");
    slider.dispatchEvent(new window.Event("input", { bubbles: true }));
  });

  expect(slider.closest("div")?.textContent).toContain("40%");
});
