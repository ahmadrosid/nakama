import { afterEach, expect, spyOn, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { client } from "@/lib/client";
import { PluginsPage } from "./PluginsPage";

const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup();
  }
});

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

for (const availableMib of [980, 4096]) {
  test(`adding Supermemory states its memory need on a ${availableMib} MiB server`, async () => {
    const enough = availableMib >= 2048;

    const spies = [
      spyOn(client, "listOrgPlugins").mockResolvedValue({ plugins: [] }),
      spyOn(client, "listOfficialPlugins").mockResolvedValue({
        plugins: [
          {
            description: "Agent memories",
            id: "supermemory",
            memory: { availableMib, enough, requiredMib: 2048 },
            name: "Supermemory",
            version: "0.1.0",
          },
        ],
      }),
    ];

    // SAFETY: The page reads only the call itself, not the response body.
    const install = spyOn(client, "installOfficialPlugin").mockResolvedValue(
      {} as Awaited<ReturnType<typeof client.installOfficialPlugin>>
    );

    // SAFETY: The page reads only the active org, its role, and the user.
    const auth = {
      activeOrg: {
        createdAt: "",
        id: "org-a",
        name: "A",
        role: "admin",
        slug: "a",
        updatedAt: "",
      },
      user: { email: "admin@example.com", id: "admin", isPlatformAdmin: false },
    } as AuthContextValue;

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);

    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();

      for (const spy of [...spies, install]) {
        spy.mockRestore();
      }
    });

    await act(async () =>
      root.render(
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <AuthContext.Provider value={auth}>
            <MemoryRouter initialEntries={["/settings/plugins"]}>
              <Routes>
                <Route element={<PluginsPage />} path="/settings/plugins" />
              </Routes>
            </MemoryRouter>
          </AuthContext.Provider>
        </QueryClientProvider>
      )
    );
    await settle();

    await act(async () =>
      document
        .querySelector<HTMLButtonElement>('[aria-label="Add Supermemory"]')
        ?.click()
    );
    await settle();

    const dialog = document.querySelector('[role="dialog"]');

    const confirm = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
    ].find((item) => item.textContent === "Add");

    expect(confirm?.disabled).toBe(!enough);
    expect(Boolean(dialog?.querySelector('[role="alert"]'))).toBe(!enough);

    await act(async () => confirm?.click());
    await settle();

    expect(install).toHaveBeenCalledTimes(enough ? 1 : 0);
  });
}
