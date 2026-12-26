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
import { MarketplaceListingPage } from "./marketplace/marketplace-listing-page";

const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup();
  }
});

let queryClient: QueryClient;

let requestEvents = 0;

/**
 * Waits until no request runs and a whole wait passes with no request event. A
 * listing's preview starts only once the listing has rendered, and a mocked one
 * can start and finish inside a single wait.
 */
async function settle() {
  for (let tries = 0; tries < 100; tries++) {
    const before = requestEvents;
    await act(() => Bun.sleep(20));

    if (
      requestEvents === before &&
      queryClient.isFetching() + queryClient.isMutating() === 0
    ) {
      return;
    }
  }

  throw new Error("Requests did not finish");
}

/** Waits for what a chain of queries renders, which a busy CI runner can take past one settle. */
async function waitFor<T>(find: () => T | null | undefined): Promise<T> {
  for (let tries = 0; tries < 400; tries++) {
    const found = find();

    if (found) {
      return found;
    }

    await act(() => Bun.sleep(10));
  }

  throw new Error("Element not found");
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
  official: false,
  plugin: null,
  publisherName: "Ana",
  slug: "research-buddy",
  summary: "Finds and summarizes sources.",
  updatedAt: "2026-12-01T00:00:00.000Z",
  version: "1",
};

const writer: MarketplaceListing = {
  ...agent,
  category: "Engineering",
  installCount: 1,
  name: "Release Notes Writer",
  official: true,
  slug: "release-notes-writer",
  summary: "Turns merged pull requests into release notes.",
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

function agentsFor(query: string | undefined) {
  // A search for "research" holds only the Research listing.
  return query === "research" ? [agent] : [agent, writer];
}

async function mount(
  isPlatformAdmin: boolean,
  role?: "member",
  path = "/marketplace"
) {
  const listings = spyOn(client, "listMarketplaceListings").mockImplementation(
    async (filter) => ({
      listings: filter?.kind === "plugin" ? [plugin] : agentsFor(filter?.query),
      submitUrl: "https://withnakama.com/marketplace/submit",
    })
  );

  const listing = spyOn(client, "getMarketplaceListing").mockImplementation(
    async (slug) => ({
      listing:
        [agent, writer, plugin].find((item) => item.slug === slug) ?? agent,
    })
  );

  // SAFETY: The marketplace page reads only the active org and the admin flag.
  const auth = {
    activeOrg: { id: "org-a", role },
    user: { id: "user-a", isPlatformAdmin },
  } as AuthContextValue;

  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  const countEvent = () => {
    requestEvents += 1;
  };

  queryClient.getQueryCache().subscribe(countEvent);
  queryClient.getMutationCache().subscribe(countEvent);

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  cleanups.push(() => {
    act(() => root.unmount());
    container.remove();
    listings.mockRestore();
    listing.mockRestore();
  });

  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider value={auth}>
          <MemoryRouter initialEntries={[path]}>
            <Routes>
              <Route element={<MarketplacePage />} path="/marketplace" />
              <Route
                element={<MarketplaceListingPage />}
                path="/marketplace/:slug"
              />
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

async function openListing(slug: string) {
  await act(async () =>
    document
      .querySelector<HTMLAnchorElement>(`a[href^="/marketplace/${slug}"]`)
      ?.click()
  );
  await settle();
}

test("only a listing the catalog calls official carries the badge", async () => {
  await mount(false, "member");
  const badges = [...document.querySelectorAll("[data-marketplace-official]")];
  expect(badges.length).toBeGreaterThan(0);
  expect(
    new Set(badges.map((badge) => badge.closest("a")?.getAttribute("href")))
  ).toEqual(new Set(["/marketplace/release-notes-writer"]));

  await openListing("release-notes-writer");
  expect(
    document.querySelector("header [data-marketplace-official]")
  ).not.toBeNull();
});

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
  expect(
    document.querySelector(
      'a[href="https://withnakama.com/marketplace/submit"]'
    )
  ).not.toBeNull();

  await openListing("research-buddy");

  expect(document.querySelector("h1")?.textContent).toBe("Research Buddy");
  expect(preview).toHaveBeenCalledWith("research-buddy");

  // The preview starts once the listing has loaded.
  const skipped = await waitFor(() =>
    document.querySelector("[data-marketplace-skipped]")
  );

  expect(skipped.querySelectorAll("li")).toHaveLength(1);

  await act(async () => button("Add agent")?.click());
  await settle();

  // The install names the version that was previewed.
  expect(install).toHaveBeenCalledWith("research-buddy", {
    expectedPin: agent.agent?.packSha256,
  });
  expect(document.querySelector("output")?.textContent).toBe(
    "/profiles?profile=research-buddy"
  );
});

test("a category shows only its own listings", async () => {
  await mount(false, "member");

  // With no filter, the most installed listings lead.
  expect(document.querySelector("[data-marketplace-featured]")).not.toBeNull();

  await act(async () => button("Engineering")?.click());
  await settle();

  expect(document.querySelector("[data-marketplace-featured]")).toBeNull();
  expect(
    document.querySelector('a[href^="/marketplace/release-notes-writer"]')
  ).not.toBeNull();
  expect(
    document.querySelector('a[href^="/marketplace/research-buddy"]')
  ).toBeNull();
});

test("a listing opens on its own page", async () => {
  await mount(false, "member");
  await openListing("release-notes-writer");

  expect(document.querySelector("h1")?.textContent).toBe(
    "Release Notes Writer"
  );
  expect(client.getMarketplaceListing).toHaveBeenCalledWith(
    "release-notes-writer"
  );
});

test("a member sees a plugin but cannot install it", async () => {
  const preview = spyOn(client, "previewMarketplaceInstall");
  cleanups.push(() => preview.mockRestore());

  const { listings } = await mount(false, "member");

  await act(async () => button("Browse plugins")?.click());
  await settle();

  expect(listings).toHaveBeenLastCalledWith({ kind: "plugin", query: "" });

  await openListing("notes");

  expect(document.body.textContent).toContain("@acme/nakama-notes@1.2.0");
  expect(button("Add plugin")).toBeUndefined();
  expect(preview).not.toHaveBeenCalled();
});

test("a failed install stays on the listing and says why", async () => {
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
  await openListing("research-buddy");
  await act(async () => button("Add agent")?.click());
  await settle();

  expect(document.querySelector('[role="alert"]')?.textContent).toBe(
    "The download does not match the reviewed listing, so it was not installed."
  );
  expect(button("Add agent")?.disabled).toBe(false);
  expect(document.querySelector("output")).toBeNull();
});

test("a platform admin outside the workspace cannot install an agent into it", async () => {
  const preview = spyOn(client, "previewMarketplaceInstall");
  cleanups.push(() => preview.mockRestore());

  await mount(true);
  await openListing("research-buddy");

  expect(button("Add agent")).toBeUndefined();
  expect(preview).not.toHaveBeenCalled();
});

test("a search that leaves the chosen category empty shows all results", async () => {
  await mount(false, "member", "/marketplace?category=Engineering&q=research");

  expect(
    document.querySelector('a[href^="/marketplace/research-buddy"]')
  ).not.toBeNull();
});

test("going back from a listing keeps the kind and the search", async () => {
  await mount(false, "member", "/marketplace?kind=plugin&q=notes");
  await openListing("notes");

  await act(async () =>
    document
      .querySelector<HTMLAnchorElement>(
        'a[href="/marketplace?kind=plugin&q=notes"]'
      )
      ?.click()
  );
  await settle();

  expect(document.querySelector("input")?.value).toBe("notes");
  expect(
    document.querySelector('a[href^="/marketplace/notes"]')
  ).not.toBeNull();
});

test("rows offer Add only to people who can install", async () => {
  await mount(true);

  expect(document.querySelector("[data-marketplace-add]")).toBeNull();
});

test("the listing shows the previewed version, the one Add installs", async () => {
  const preview = spyOn(client, "previewMarketplaceInstall").mockResolvedValue({
    listing: { ...agent, version: "2" },
    skippedAssignments: [],
  });

  cleanups.push(() => preview.mockRestore());

  await mount(false, "member");
  await openListing("research-buddy");

  const versions = [...document.querySelectorAll("dd")].map(
    (item) => item.textContent
  );

  expect(versions).toContain("2");
  expect(versions).not.toContain("1");
});

test("a preview with no reviewed version cannot be installed", async () => {
  const preview = spyOn(client, "previewMarketplaceInstall").mockResolvedValue({
    listing: {
      ...agent,
      agent: agent.agent && { ...agent.agent, packSha256: "" },
    },
    skippedAssignments: [],
  });

  const install = spyOn(client, "installMarketplaceListing");
  cleanups.push(() => {
    preview.mockRestore();
    install.mockRestore();
  });

  await mount(false, "member");
  await openListing("research-buddy");

  expect(button("Add agent")?.disabled).toBe(true);
  expect(document.querySelector('[role="alert"]')).not.toBeNull();
  expect(install).not.toHaveBeenCalled();
});
