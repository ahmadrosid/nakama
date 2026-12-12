import { afterEach, describe, expect, mock, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { getProfileSoulDir } from "@nakama/core";
import type {
  MarketplaceInstallResponse,
  MarketplaceListing,
  MarketplaceListingsResponse,
} from "@nakama/core/contract";
import { createInMemoryDatabaseAdapter } from "@nakama/db";
import { unzipSync, zipSync } from "fflate";
import { asTestFetch } from "../../providers/test-helpers";
import { AgentService } from "../../services/agent-service";
import { PluginHostError } from "../../services/plugin-service";
import { createProfilePackExport } from "../../services/profile-portability";
import { ProfileService } from "../../services/profile-service";
import { setupTestConfigDir } from "../../test-config-dir";
import { createMinimalHonoApp } from "../test-app-helpers";
import {
  createOrgAdminSession,
  loginUserSession,
  type TestBrowserSession,
} from "../test-session-helpers";

setupTestConfigDir("nakama-marketplace-routes-");

const BASE = "http://localhost:4310";

const CATALOG = "https://withnakama.com/api/marketplace";

const sha256 = (data: Uint8Array) =>
  createHash("sha256").update(data).digest("hex");

function agentListing(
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
    plugin: null,
    publisherName: "Ana",
    slug: "research-buddy",
    summary: "Finds and summarizes sources.",
    updatedAt: "2026-12-01T00:00:00.000Z",
    version: "1",
    ...overrides,
  };
}

const pluginListing: MarketplaceListing = {
  ...agentListing(new Uint8Array()),
  agent: null,
  kind: "plugin",
  name: "Notes",
  plugin: {
    integrity: `sha512-${"A".repeat(86)}==`,
    minNakamaVersion: "0.9.0",
    packageName: "@acme/nakama-notes",
    pluginId: "notes",
    version: "1.2.0",
  },
  slug: "notes",
  version: "1.2.0",
};

/** Stands in for the marketplace catalog on withnakama.com. */
function serveCatalog(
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

async function setup() {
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
async function exportedPack(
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

describe("marketplace routes", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test("a member browses the catalog; unreadable listings are left out", async () => {
    const context = await setup();

    const requests = serveCatalog([
      agentListing(new Uint8Array()),
      pluginListing,
    ]);

    const response = await context.app.fetch(
      new Request(`${BASE}/v1/marketplace/listings?kind=agent&q=research`, {
        headers: context.member.headers({}, context.orgId),
      })
    );

    expect(response.status).toBe(200);
    // SAFETY: The route's response type.
    const body = (await response.json()) as MarketplaceListingsResponse;
    expect(body.listings.map((listing) => listing.slug)).toEqual([
      "research-buddy",
      "notes",
    ]);
    expect(body.submitUrl).toBe("https://withnakama.com/marketplace/submit");
    expect(requests).toEqual([`GET ${CATALOG}/listings?kind=agent&q=research`]);

    const info = await context.app.fetch(
      new Request(`${BASE}/v1/marketplace/info`, {
        headers: context.member.headers({}, context.orgId),
      })
    );

    expect(await info.json()).toEqual({ submitUrl: body.submitUrl });
  });

  test("the catalog is not readable without signing in", async () => {
    const context = await setup();
    serveCatalog([]);

    const response = await context.app.fetch(
      new Request(`${BASE}/v1/marketplace/listings`)
    );

    expect(response.status).toBe(401);
  });

  test("the marketplace export leaves out memory and the knowledge base", async () => {
    const context = await setup();
    const privateFiles = ["MEMORY.md", "knowledge-base/contract.md"];

    expect(Object.keys(unzipSync(await exportedPack(context, false)))).toEqual(
      expect.arrayContaining(privateFiles)
    );

    const published = Object.keys(unzipSync(await exportedPack(context)));

    expect(published.filter((name) => privateFiles.includes(name))).toEqual([]);
  });

  test("an install is refused when the listing changed after the preview", async () => {
    const context = await setup();
    const pack = await exportedPack(context);
    serveCatalog([agentListing(pack)], { "research-buddy": pack });

    const before = await context.databaseAdapter.listProfilesForOrg(
      context.orgId
    );

    const stale = await context.post(
      context.member,
      "/v1/marketplace/listings/research-buddy/install",
      { expectedPin: "0".repeat(64) }
    );

    expect(stale.status).toBe(409);
    expect(
      await context.databaseAdapter.listProfilesForOrg(context.orgId)
    ).toHaveLength(before.length);

    const current = await context.post(
      context.member,
      "/v1/marketplace/listings/research-buddy/install",
      { expectedPin: sha256(pack) }
    );

    expect(current.status).toBe(200);
  });

  test("a plugin the workspace already has is not installed or counted again", async () => {
    const context = await setup();
    const requests = serveCatalog([pluginListing]);

    context.addOrgPlugin.mockImplementation(async () => {
      throw new PluginHostError("invalid_state");
    });

    const response = await context.post(
      context.platformSession,
      "/v1/marketplace/listings/notes/install"
    );

    expect(response.status).toBe(409);
    expect(requests.filter((request) => request.startsWith("POST"))).toEqual(
      []
    );
  });

  test("a catalog answer in another shape is an outage, not an empty marketplace", async () => {
    const context = await setup();

    // SAFETY: This test controls the fixture shape at this boundary.
    globalThis.fetch = asTestFetch(
      mock(async () => Response.json({ error: "moved" }))
    );

    const response = await context.app.fetch(
      new Request(`${BASE}/v1/marketplace/listings`, {
        headers: context.member.headers({}, context.orgId),
      })
    );

    expect(response.status).toBe(502);
  });

  test("a member installs an agent as their own private agent", async () => {
    const context = await setup();
    const pack = await exportedPack(context);

    const requests = serveCatalog([agentListing(pack)], {
      "research-buddy": pack,
    });

    const preview = await context.post(
      context.member,
      "/v1/marketplace/listings/research-buddy/install/preview"
    );

    expect(preview.status).toBe(200);
    // A preview is not an install, so nothing is reported to the catalog.
    expect(requests.filter((request) => request.startsWith("POST"))).toEqual(
      []
    );

    const response = await context.post(
      context.member,
      "/v1/marketplace/listings/research-buddy/install"
    );

    expect(response.status).toBe(200);
    // SAFETY: The route's response type.
    const installed = (await response.json()) as MarketplaceInstallResponse;
    expect(installed.kind).toBe("agent");

    const profile = await context.databaseAdapter.getProfileForOrg(
      installed.profileId ?? "",
      context.orgId
    );

    expect(profile).toMatchObject({
      name: "Research Buddy",
      ownerUserId: "user_market_member",
      sharedWithTeam: false,
      systemPrompt: "Cite every source.",
    });
    expect(requests.at(-1)).toBe(
      `POST ${CATALOG}/listings/research-buddy/installed`
    );
  });

  test("a download that is not the reviewed pack is not installed", async () => {
    const context = await setup();
    const reviewed = await exportedPack(context);
    const other = await exportedPack(context);

    const before = await context.databaseAdapter.listProfilesForOrg(
      context.orgId
    );

    serveCatalog([agentListing(reviewed)], {
      "research-buddy": zipSync({
        ...unzipSync(other),
        "SOUL.md": Buffer.from("x"),
      }),
    });

    const response = await context.post(
      context.member,
      "/v1/marketplace/listings/research-buddy/install"
    );

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      error:
        "The download does not match the reviewed listing, so it was not installed.",
    });
    expect(
      await context.databaseAdapter.listProfilesForOrg(context.orgId)
    ).toHaveLength(before.length);
  });

  test("a pack with memory is refused even when the catalog lists it", async () => {
    const context = await setup();
    const pack = await exportedPack(context, false);

    const before = await context.databaseAdapter.listProfilesForOrg(
      context.orgId
    );

    serveCatalog([agentListing(pack)], { "research-buddy": pack });

    for (const action of ["install/preview", "install"]) {
      const response = await context.post(
        context.adminSession,
        `/v1/marketplace/listings/research-buddy/${action}`
      );

      expect(response.status).toBe(422);
    }

    expect(
      await context.databaseAdapter.listProfilesForOrg(context.orgId)
    ).toHaveLength(before.length);
  });

  test("only a platform admin installs a plugin, pinned to the reviewed integrity", async () => {
    const context = await setup();
    const requests = serveCatalog([pluginListing]);

    for (const session of [context.member, context.adminSession]) {
      const refused = await context.post(
        session,
        "/v1/marketplace/listings/notes/install"
      );

      expect(refused.status).toBe(403);
    }

    expect(context.installPluginPackage).not.toHaveBeenCalled();

    const response = await context.post(
      context.platformSession,
      "/v1/marketplace/listings/notes/install"
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      kind: "plugin",
      pluginId: "notes",
    });
    expect(context.installPluginPackage).toHaveBeenCalledWith(
      { packageName: "@acme/nakama-notes", version: "1.2.0" },
      { expectedIntegrity: pluginListing.plugin?.integrity }
    );
    expect(context.addOrgPlugin).toHaveBeenCalledWith(
      context.orgId,
      "notes",
      "1.2.0"
    );
    expect(requests.at(-1)).toBe(`POST ${CATALOG}/listings/notes/installed`);
  });

  test("a platform admin outside the org cannot install an agent into it", async () => {
    const context = await setup();
    const pack = await exportedPack(context);
    serveCatalog([agentListing(pack)], { "research-buddy": pack });

    const response = await context.post(
      context.platformSession,
      "/v1/marketplace/listings/research-buddy/install"
    );

    expect(response.status).toBe(403);
  });

  test("a listing that is gone answers 404, and a catalog outage answers 502", async () => {
    const context = await setup();
    serveCatalog([]);

    const gone = await context.post(
      context.member,
      "/v1/marketplace/listings/research-buddy/install"
    );

    expect(gone.status).toBe(404);

    // SAFETY: This test controls the fixture shape at this boundary.
    globalThis.fetch = asTestFetch(
      mock(async () => {
        throw new Error("connect ECONNREFUSED");
      })
    );

    const outage = await context.app.fetch(
      new Request(`${BASE}/v1/marketplace/listings`, {
        headers: context.member.headers({}, context.orgId),
      })
    );

    expect(outage.status).toBe(502);
    expect(await outage.json()).toEqual({
      error: "The marketplace is unavailable. Try again in a moment.",
    });
  });
});
