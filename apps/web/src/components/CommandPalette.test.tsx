import { expect, spyOn, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router-dom";
import { CommandPalette } from "@/components/CommandPalette";
import { useActiveChatProfileStore } from "@/context/active-chat-profile-store";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { client } from "@/lib/client";

test("platform admin finds and opens an agent in another organization", async () => {
  const getContext = spyOn(
    window.HTMLCanvasElement.prototype,
    "getContext"
  ).mockImplementation(
    () =>
      // SAFETY: The command palette reads only these canvas methods in this test.
      ({
        createImageData: (width: number, height: number) => ({
          data: new Uint8ClampedArray(width * height * 4),
        }),
        putImageData: () => {},
      }) as never
  );

  const listProfiles = spyOn(client, "listProfiles").mockImplementation(
    async (orgId) =>
      // SAFETY: The test supplies the profile fields consumed by this view.
      ({
        profiles: [
          {
            hasAvatar: true,
            id: orgId === "org-c" ? "default-c" : `agent-${orgId}`,
            isDefault: orgId !== "org-a",
            isSuper: false,
            model: "test-model",
            name: orgId === "org-c" ? "Default Bot" : "Shared name",
            updatedAt: "2026-10-06T00:00:00Z",
          },
          {
            hasAvatar: false,
            id: `super-${orgId}`,
            isSuper: true,
            model: "test-model",
            name: `Super Nakama ${orgId}`,
            updatedAt: "2026-10-06T00:00:00Z",
          },
          ...(orgId === "org-a"
            ? [
                {
                  hasAvatar: false,
                  id: "default-a",
                  isDefault: true,
                  isSuper: false,
                  model: "test-model",
                  name: "Default Bot",
                  updatedAt: "2026-10-06T00:00:00Z",
                },
              ]
            : []),
        ],
      }) as never
  );

  // SAFETY: The switcher consumes only activeOrgId from this mocked response.
  const switchOrg = spyOn(client, "setActiveOrg").mockResolvedValue({
    activeOrgId: "org-b",
  } as never);

  const auth: AuthContextValue = {
    activeOrg: {
      createdAt: "2026-10-06T00:00:00Z",
      id: "org-a",
      name: "Org A",
      role: "admin",
      slug: "org-a",
      updatedAt: "2026-10-06T00:00:00Z",
    },
    archiveOrg: async () => {},
    createOrg: async () => {},
    isAuthenticated: true,
    isLoading: false,
    login: async () => ({ email: "admin@example.com", id: "admin" }),
    logout: async () => {},
    orgs: [],
    platformOrgs: [
      {
        createdAt: "2026-10-06T00:00:00Z",
        id: "org-a",
        name: "Org A",
        slug: "org-a",
        updatedAt: "2026-10-06T00:00:00Z",
      },
      {
        createdAt: "2026-10-06T00:00:00Z",
        id: "org-b",
        name: "Org B",
        slug: "org-b",
        updatedAt: "2026-10-06T00:00:00Z",
      },
      {
        createdAt: "2026-10-06T00:00:00Z",
        id: "org-c",
        name: "Org C",
        slug: "org-c",
        updatedAt: "2026-10-06T00:00:00Z",
      },
    ],
    platformOrgsError: false,
    refreshPlatformOrgs: async () => {},
    refreshSession: async () => {},
    setup: async () => {},
    switchOrg: async (orgId) => {
      await switchOrg(orgId);
    },
    updateOrg: async () => {},
    user: { email: "admin@example.com", id: "admin", isPlatformAdmin: true },
  };

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  let path = "";

  function LocationProbe() {
    const location = useLocation();
    path = `${location.pathname}${location.search}`;

    return null;
  }

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <AuthContext.Provider value={auth}>
            <MemoryRouter initialEntries={["/chat"]}>
              <CommandPalette />
              <LocationProbe />
            </MemoryRouter>
          </AuthContext.Provider>
        </QueryClientProvider>
      );
    });
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", metaKey: true })
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(document.body.textContent).toContain("Org B");
    expect(document.body.textContent).toContain("Super Nakama org-a");
    expect(document.body.textContent).not.toContain("Super Nakama org-b");
    expect(document.body.textContent).toContain("Default Bot");
    expect(listProfiles).toHaveBeenCalledWith("org-b");
    expect(document.body.textContent).not.toContain("Org C");

    const remoteAvatar = document.querySelector(
      'img[src*="agent-org-b"][src*="orgId=org-b"]'
    );

    expect(remoteAvatar).toBeTruthy();
    await act(async () => {
      remoteAvatar?.dispatchEvent(new window.Event("error"));
    });
    expect(document.querySelector('img[src*="agent-org-b"]')).toBeNull();

    const remoteItems = [...document.querySelectorAll("[cmdk-item]")].filter(
      (item) => item.textContent?.includes("Org B")
    );

    expect(remoteItems).toHaveLength(1);
    const remote = remoteItems[0];
    expect(remote?.textContent).toContain("Shared name");
    expect(remote).toBeTruthy();

    if (!(remote instanceof HTMLElement)) {
      throw new Error("Org row was not found.");
    }

    await act(async () => remote.click());
    expect(switchOrg).toHaveBeenCalledWith("org-b");
    expect(path).toBe("/chat?new=1&profile=agent-org-b");
    expect(useActiveChatProfileStore.getState()).toMatchObject({
      orgId: "org-b",
      profileId: "agent-org-b",
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    queryClient.clear();
    listProfiles.mockRestore();
    switchOrg.mockRestore();
    getContext.mockRestore();
    useActiveChatProfileStore.setState({ orgId: null, profileId: null });
  }
});

test.each([true, false])(
  "code pages follow Code mode, and closing keeps focus on the page (%p)",
  async (codeMode) => {
    const auth: AuthContextValue = {
      activeOrg: {
        createdAt: "2026-10-06T00:00:00Z",
        id: "org-a",
        name: "Org A",
        role: "member",
        slug: "org-a",
        updatedAt: "2026-10-06T00:00:00Z",
      },
      archiveOrg: async () => {},
      createOrg: async () => {},
      isAuthenticated: true,
      isLoading: false,
      login: async () => ({ email: "member@example.com", id: "member" }),
      logout: async () => {},
      orgs: [],
      platformOrgs: [],
      platformOrgsError: false,
      refreshPlatformOrgs: async () => {},
      refreshSession: async () => {},
      setup: async () => {},
      switchOrg: async () => {},
      updateOrg: async () => {},
      user: {
        email: "member@example.com",
        id: "member",
        isPlatformAdmin: false,
      },
    };

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    const listProfiles = spyOn(client, "listProfiles").mockResolvedValue({
      profiles: [],
    });

    Object.defineProperty(navigator, "userAgent", {
      configurable: true,
      value: "Mozilla/5.0 Electron/45.0.0",
    });

    if (codeMode) {
      process.env.VITE_CODE_MODE = "1";
    }

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);

    const pressCmdK = () =>
      act(async () => {
        window.dispatchEvent(
          new KeyboardEvent("keydown", { key: "k", metaKey: true })
        );
        await new Promise((resolve) => setTimeout(resolve, 20));
      });

    try {
      await act(async () => {
        root.render(
          <QueryClientProvider client={queryClient}>
            <AuthContext.Provider value={auth}>
              <MemoryRouter>
                <main id="main-content" tabIndex={-1}>
                  <a href="/issues">First link</a>
                </main>
                <CommandPalette />
              </MemoryRouter>
            </AuthContext.Provider>
          </QueryClientProvider>
        );
      });

      const main = document.getElementById("main-content");
      main?.focus();
      await pressCmdK();

      const labels = [...document.querySelectorAll("[cmdk-item]")].map(
        (item) => item.querySelector("span")?.textContent
      );

      const count = (label: string) =>
        labels.filter((entry) => entry === label).length;

      expect(count("Automations")).toBe(1);
      expect(count("Pull requests")).toBe(codeMode ? 1 : 0);
      expect(count("Issues")).toBe(codeMode ? 1 : 0);

      await pressCmdK();
      expect(document.querySelector("[cmdk-item]")).toBeNull();
      expect(document.activeElement?.id).toBe("main-content");
    } finally {
      await act(async () => root.unmount());
      container.remove();
      queryClient.clear();
      listProfiles.mockRestore();
      Reflect.deleteProperty(navigator, "userAgent");
      delete process.env.VITE_CODE_MODE;
    }
  }
);
