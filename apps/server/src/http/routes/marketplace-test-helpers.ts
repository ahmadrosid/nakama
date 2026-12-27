import { afterEach, mock } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { getProfileSoulDir } from "@nakama/core";
import type { MarketplaceListing } from "@nakama/core/contract";
import { createInMemoryDatabaseAdapter } from "@nakama/db";
import { asTestFetch } from "../../providers/test-helpers";
import { AgentService } from "../../services/agent-service";
import { createProfilePackExport } from "../../services/profile-portability";
import { ProfileService } from "../../services/profile-service";
import { createMinimalHonoApp } from "../test-app-helpers";
import {
  createOrgAdminSession,
  loginUserSession,
  type TestBrowserSession,
} from "../test-session-helpers";

export const BASE = "http://localhost:4310";

export const CATALOG = "https://withnakama.com/api/marketplace";

export const sha256 = (data: Uint8Array) =>
  createHash("sha256").update(data).digest("hex");

export function agentListing(
  pack: Uint8Array,
  overrides: Partial<MarketplaceListing> = {}
): MarketplaceListing {
  return {
    agent: {
      composioToolkitSlugs: [],
      mcpServerNames: [],
      model: null,
      packSha256: sha256(pack),
      skillNames: [],
      toolNames: [],
    },
    category: "Research",
    description: "",
    installCount: 3,
    kind: "agent",
    name: "Research Buddy",
    official: false,
    plugin: null,
    publisherName: "Ana",
    slug: "research-buddy",
    summary: "Finds and summarizes sources.",
    updatedAt: "2026-12-01T00:00:00.000Z",
    version: "1",
    ...overrides,
  };
}

export const pluginListing: MarketplaceListing = {
  ...agentListing(new Uint8Array()),
  agent: null,
  kind: "plugin",
  name: "Notes",
  plugin: {
    integrity: `sha512-${"A".repeat(86)}==`,
    minNakamaVersion: "0.1.0",
    packageName: "@acme/nakama-notes",
    pluginId: "notes",
    version: "1.2.0",
  },
  slug: "notes",
  version: "1.2.0",
};

/** Stands in for the marketplace catalog on withnakama.com. */
export function serveCatalog(
  listings: MarketplaceListing[],
  packs: Record<string, Uint8Array> = {}
) {
  const requests: string[] = [];

  // SAFETY: This test controls the fixture shape at this boundary.
  globalThis.fetch = asTestFetch(
    mock(async (input, init) => {
      const url = String(input);
      requests.push(`${init?.method ?? "GET"} ${url}`);

      const [slug, action] =
        url
          .slice(`${CATALOG}/listings`.length)
          .split("?")[0]
          ?.split("/")
          .filter(Boolean) ?? [];

      const listing = listings.find((item) => item.slug === slug);

      if (!slug) {
        return Response.json({ listings: [...listings, { slug: "broken" }] });
      }

      if (!listing) {
        return Response.json({ error: "Not found" }, { status: 404 });
      }

      if (action === "pack") {
        return new Response(new Uint8Array(packs[slug] ?? []));
      }

      return Response.json(action ? { ok: true } : { listing });
    })
  );

  return requests;
}

function createApp() {
  const databaseAdapter = createInMemoryDatabaseAdapter();
  const profileService = new ProfileService(databaseAdapter);

  const installPluginPackage = mock(async () => ({
    pluginId: "notes",
    version: "1.2.0",
  }));

  const addOrgPlugin = mock(async () => ({ pluginId: "notes" }));

  return {
    ...createMinimalHonoApp({
      agent: {
        getProfile: (orgId: string, profileId: string) =>
          profileService.getProfile(orgId, profileId),
        getProfileAccess: (orgId: string, profileId: string) =>
          new AgentService(null, null, databaseAdapter).getProfileAccess(
            orgId,
            profileId
          ),
        listProfiles: async (orgId: string) => ({
          profiles: await databaseAdapter.listProfilesForOrg(orgId),
        }),
      },
      databaseAdapter,
      // SAFETY: The marketplace install calls only these two methods.
      pluginService: { addOrgPlugin, installPluginPackage } as never,
    }),
    addOrgPlugin,
    databaseAdapter,
    installPluginPackage,
    profileService,
  };
}

export async function setup() {
  const context = createApp();
  const { app, authService, databaseAdapter } = context;

  const { orgId, adminSession, platformSession } = await createOrgAdminSession(
    app,
    authService,
    databaseAdapter,
    "market",
    "market-admin@example.com"
  );

  const now = new Date().toISOString();
  await databaseAdapter.createUser({
    createdAt: now,
    email: "market-member@example.com",
    id: "user_market_member",
    passwordHash: await authService.hashPassword("password123"),
    updatedAt: now,
  });
  await databaseAdapter.upsertOrgMember({
    createdAt: now,
    orgId,
    role: "member",
    userId: "user_market_member",
  });

  const member = await loginUserSession(
    app,
    "market-member@example.com",
    "password123",
    orgId
  );

  const post = (
    session: TestBrowserSession,
    pathname: string,
    body?: Record<string, string>
  ) =>
    app.fetch(
      new Request(`${BASE}${pathname}`, {
        body: body ? JSON.stringify(body) : undefined,
        headers: session.headers(
          {
            "Content-Type": "application/json",
            "X-CSRF-Token": session.csrfToken,
          },
          orgId
        ),
        method: "POST",
      })
    );

  return { ...context, adminSession, member, orgId, platformSession, post };
}

/** A pack the way "Publish to marketplace" exports it from a real agent. */
export async function exportedPack(
  context: Awaited<ReturnType<typeof setup>>,
  forMarketplace = true
) {
  const created = await context.profileService.createProfile(context.orgId, {
    name: "Source Agent",
    systemPrompt: "Cite every source.",
  });

  const soulDir = getProfileSoulDir(context.orgId, created.profile.id);
  await mkdir(soulDir, { recursive: true });
  await mkdir(path.join(soulDir, "knowledge-base"), { recursive: true });
  await writeFile(path.join(soulDir, "MEMORY.md"), "The user's home address.");
  await writeFile(
    path.join(soulDir, "knowledge-base", "contract.md"),
    "A private contract."
  );

  const result = await createProfilePackExport(
    context.databaseAdapter,
    context.orgId,
    created.profile.id,
    { forMarketplace }
  );

  return new Uint8Array(result.data);
}

/** Puts the real fetch back after each test that stands in for the catalog. */
export function restoreFetchAfterEach(): void {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });
}
