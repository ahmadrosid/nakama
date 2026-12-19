import { afterEach, expect, spyOn, test } from "bun:test";
import type { MarketplaceListing } from "@nakama/core/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { client } from "@/lib/client";
import { MarketplacePage } from "./MarketplacePage";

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

const agent: MarketplaceListing = {
  agent: {
    composioToolkitSlugs: [],
    mcpServerNames: ["exa"],
    model: null,
    packSha256: "a".repeat(64),
    skillNames: [],
    toolNames: ["web_search"],
  },
  category: "Research",
  description: "Reads papers and cites them.",
  installCount: 12,
  kind: "agent",
  name: "Research Buddy",
  plugin: null,
  publisherName: "Ana",
  slug: "research-buddy",
  summary: "Finds and summarizes sources.",
  updatedAt: "2026-12-01T00:00:00.000Z",
  version: "1",
};

const plugin: MarketplaceListing = {
  ...agent,
  agent: null,
  kind: "plugin",
  name: "Notes",
  plugin: {
    integrity: "sha512-abc",
    minNakamaVersion: "0.9.0",
    packageName: "@acme/nakama-notes",
    pluginId: "notes",
    version: "1.2.0",
  },
  slug: "notes",
  summary: "Keeps notes for every agent.",
};

function Location() {
  const location = useLocation();

  return <output>{`${location.pathname}${location.search}`}</output>;
}

function button(label: string) {
  return [...document.querySelectorAll("button")].find(
    (item) => item.textContent === label
  );
}

async function mount(isPlatformAdmin: boolean, role?: "member") {
  const listings = spyOn(client, "listMarketplaceListings").mockImplementation(
    async (filter) => ({
      listings: filter?.kind === "plugin" ? [plugin] : [agent],
      submitUrl: "https://withnakama.com/marketplace/submit",
    })
  );

  // SAFETY: The marketplace page reads only the active org and the admin flag.
  const auth = {
    activeOrg: { id: "org-a", role },
    user: { id: "user-a", isPlatformAdmin },
  } as AuthContextValue;

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  cleanups.push(() => {
    act(() => root.unmount());
    container.remove();
    listings.mockRestore();
  });

  await act(async () =>
    root.render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <AuthContext.Provider value={auth}>
          <MemoryRouter initialEntries={["/marketplace"]}>
            <Routes>
              <Route element={<MarketplacePage />} path="/marketplace" />
              <Route element={<Location />} path="*" />
            </Routes>
          </MemoryRouter>
        </AuthContext.Provider>
      </QueryClientProvider>
    )
  );
  await settle();

  return { listings };
}

async function openListing(name: string) {
  await act(async () =>
    [...document.querySelectorAll<HTMLButtonElement>("li > button")]
      .find((item) => item.textContent?.includes(name))
      ?.click()
  );
  await settle();
}

test("a member installs an agent after seeing what this workspace lacks, and lands on it", async () => {
  const preview = spyOn(client, "previewMarketplaceInstall").mockResolvedValue({
    listing: agent,
    skippedAssignments: [
      {
        path: "MCP server:exa",
        reason:
          'MCP server "exa" is not available to this organization and will be skipped.',
      },
    ],
  });

  const install = spyOn(client, "installMarketplaceListing").mockResolvedValue({
    kind: "agent",
    listing: agent,
    profileId: "research-buddy",
    skippedAssignments: [],
  });

  cleanups.push(() => {
    preview.mockRestore();
    install.mockRestore();
  });

  await mount(false, "member");

  // The page is a tab of Connections, next to Connectors.
  expect(
    document.querySelector(
      'nav[aria-label="Connections"] a[href="/connectors"]'
    )
  ).not.toBeNull();
  expect(
    document.querySelector('a[aria-current="page"][href="/marketplace"]')
  ).not.toBeNull();
  expect(document.body.textContent).toContain("12 installs");
  expect(
    document.querySelector(
      'a[href="https://withnakama.com/marketplace/submit"]'
    )
  ).not.toBeNull();

  await openListing("Research Buddy");

  expect(preview).toHaveBeenCalledWith("research-buddy");
  expect(
    document.querySelectorAll("[data-marketplace-skipped] li")
  ).toHaveLength(1);

  await act(async () => button("Install")?.click());
  await settle();

  // The install names the version that was previewed.
  expect(install).toHaveBeenCalledWith("research-buddy", {
    expectedPin: agent.agent?.packSha256,
  });
  expect(document.querySelector("output")?.textContent).toBe(
    "/profiles?profile=research-buddy"
  );
});

test("a member sees a plugin but cannot install it", async () => {
  const preview = spyOn(client, "previewMarketplaceInstall");
  cleanups.push(() => preview.mockRestore());

  const { listings } = await mount(false, "member");

  await act(async () =>
    document.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]?.click()
  );
  await settle();

  expect(listings).toHaveBeenLastCalledWith({ kind: "plugin", query: "" });

  await openListing("Notes");

  expect(document.body.textContent).toContain("@acme/nakama-notes@1.2.0");
  expect(button("Install")).toBeUndefined();
  expect(preview).not.toHaveBeenCalled();
});

test("a failed install stays open and says why", async () => {
  const preview = spyOn(client, "previewMarketplaceInstall").mockResolvedValue({
    listing: agent,
    skippedAssignments: [],
  });

  const install = spyOn(client, "installMarketplaceListing").mockRejectedValue(
    new Error(
      "The download does not match the reviewed listing, so it was not installed."
    )
  );

  cleanups.push(() => {
    preview.mockRestore();
    install.mockRestore();
  });

  await mount(false, "member");
  await openListing("Research Buddy");
  await act(async () => button("Install")?.click());
  await settle();

  expect(document.querySelector('[role="alert"]')?.textContent).toBe(
    "The download does not match the reviewed listing, so it was not installed."
  );
  expect(button("Install")?.disabled).toBe(false);
  expect(document.querySelector("output")).toBeNull();
});

test("a platform admin outside the workspace cannot install an agent into it", async () => {
  const preview = spyOn(client, "previewMarketplaceInstall");
  cleanups.push(() => preview.mockRestore());

  await mount(true);
  await openListing("Research Buddy");

  expect(button("Install")).toBeUndefined();
  expect(preview).not.toHaveBeenCalled();
});
