import { describe, expect, mock, test } from "bun:test";
import type {
  MarketplaceInstallResponse,
  MarketplaceListingsResponse,
} from "@nakama/core/contract";
import { unzipSync, zipSync } from "fflate";
import { asTestFetch } from "../../providers/test-helpers";
import { setupTestConfigDir } from "../../test-config-dir";
import {
  agentListing,
  BASE,
  CATALOG,
  exportedPack,
  pluginListing,
  restoreFetchAfterEach,
  serveCatalog,
  setup,
  sha256,
} from "./marketplace-test-helpers";

setupTestConfigDir("nakama-marketplace-routes-");

describe("marketplace routes", () => {
  restoreFetchAfterEach();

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

  test("only the catalog's own flag makes a listing official", async () => {
    const context = await setup();
    const listing = agentListing(new Uint8Array(), { publisherName: "Nakama" });
    const { official: _, ...withoutFlag } = listing;

    // SAFETY: This test controls the fixture shape at this boundary.
    globalThis.fetch = asTestFetch(
      mock(async () =>
        Response.json({
          listings: [
            { ...listing, official: true, slug: "official" },
            { ...listing, official: "true", slug: "wrong-type" },
            { ...withoutFlag, slug: "older-catalog" },
          ],
        })
      )
    );

    const response = await context.app.fetch(
      new Request(`${BASE}/v1/marketplace/listings`, {
        headers: context.member.headers({}, context.orgId),
      })
    );

    // SAFETY: The route's response type.
    const body = (await response.json()) as MarketplaceListingsResponse;
    expect(body.listings.map((item) => [item.slug, item.official])).toEqual([
      ["official", true],
      ["wrong-type", false],
      ["older-catalog", false],
    ]);
  });

  test("passes a listing's logo through, and nothing that is not an image", async () => {
    const context = await setup();

    // SAFETY: This test controls the fixture shape at this boundary.
    globalThis.fetch = asTestFetch(
      mock(async (input) =>
        String(input) === `${CATALOG}/listings/notes/logo`
          ? new Response("png", {
              headers: { "Content-Type": "Image/PNG; charset=utf-8" },
            })
          : new Response("<script>", {
              headers: { "Content-Type": "text/html" },
            })
      )
    );

    const read = (slug: string) =>
      context.app.fetch(
        new Request(`${BASE}/v1/marketplace/listings/${slug}/logo`, {
          headers: context.member.headers({}, context.orgId),
        })
      );

    const logo = await read("notes");
    expect(logo.status).toBe(200);
    expect(logo.headers.get("content-type")).toBe("image/png");
    expect(await logo.text()).toBe("png");
    expect((await read("page")).status).toBe(502);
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

  test("a catalog answer over the size limit is an outage, not read whole", async () => {
    const context = await setup();
    const padding = "x".repeat(2 * 1024 * 1024);

    // SAFETY: This test controls the fixture shape at this boundary.
    globalThis.fetch = asTestFetch(
      mock(async () => Response.json({ listings: [], padding }))
    );

    const response = await context.app.fetch(
      new Request(`${BASE}/v1/marketplace/listings`, {
        headers: context.member.headers({}, context.orgId),
      })
    );

    expect(response.status).toBe(502);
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
      "/v1/marketplace/listings/research-buddy/install",
      { expectedPin: sha256(pack) }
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
      "/v1/marketplace/listings/research-buddy/install",
      { expectedPin: sha256(reviewed) }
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
        `/v1/marketplace/listings/research-buddy/${action}`,
        { expectedPin: sha256(pack) }
      );

      expect(response.status).toBe(422);
    }

    expect(
      await context.databaseAdapter.listProfilesForOrg(context.orgId)
    ).toHaveLength(before.length);
  });

  test("an org admin's install is private to them, whatever the pack says", async () => {
    const context = await setup();
    const pack = await exportedPack(context);
    serveCatalog([agentListing(pack)], { "research-buddy": pack });

    const response = await context.post(
      context.adminSession,
      "/v1/marketplace/listings/research-buddy/install",
      { expectedPin: sha256(pack) }
    );

    expect(response.status).toBe(200);
    // SAFETY: The route's response type.
    const installed = (await response.json()) as MarketplaceInstallResponse;

    const profile = await context.databaseAdapter.getProfileForOrg(
      installed.profileId ?? "",
      context.orgId
    );

    expect(profile?.ownerUserId).toBeTruthy();
    expect(profile?.sharedWithTeam).toBe(false);
    expect(profile?.skillsWriteApproval ?? null).toBeNull();
  });

  test("an install with no pin, or a body that cannot be read, is refused", async () => {
    const context = await setup();
    const pack = await exportedPack(context);
    serveCatalog([agentListing(pack)], { "research-buddy": pack });

    const before = await context.databaseAdapter.listProfilesForOrg(
      context.orgId
    );

    const tooLong = await context.post(
      context.member,
      "/v1/marketplace/listings/research-buddy/install",
      { expectedPin: "0".repeat(201) }
    );

    expect(tooLong.status).toBe(400);

    const noPin = await context.post(
      context.member,
      "/v1/marketplace/listings/research-buddy/install"
    );

    expect(noPin.status).toBe(400);

    const malformed = await context.app.fetch(
      new Request(`${BASE}/v1/marketplace/listings/research-buddy/install`, {
        body: "{",
        headers: context.member.headers(
          {
            "Content-Type": "application/json",
            "X-CSRF-Token": context.member.csrfToken,
          },
          context.orgId
        ),
        method: "POST",
      })
    );

    expect(malformed.status).toBe(400);
    expect(
      await context.databaseAdapter.listProfilesForOrg(context.orgId)
    ).toHaveLength(before.length);
  });

  test("a pack that matches the hash but is not a pack gives no raw error", async () => {
    const context = await setup();
    const junk = zipSync({ "notes.txt": Buffer.from("not an agent") });
    serveCatalog([agentListing(junk)], { "research-buddy": junk });

    const response = await context.post(
      context.member,
      "/v1/marketplace/listings/research-buddy/install",
      { expectedPin: sha256(junk) }
    );

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      error: "The marketplace sent a pack that is not a valid agent pack.",
    });
  });

  test("a platform admin outside the org cannot install an agent into it", async () => {
    const context = await setup();
    const pack = await exportedPack(context);
    serveCatalog([agentListing(pack)], { "research-buddy": pack });

    const response = await context.post(
      context.platformSession,
      "/v1/marketplace/listings/research-buddy/install",
      { expectedPin: sha256(pack) }
    );

    expect(response.status).toBe(403);
  });

  test("a listing that is gone answers 404, and a catalog outage answers 502", async () => {
    const context = await setup();
    serveCatalog([]);

    const gone = await context.post(
      context.member,
      "/v1/marketplace/listings/research-buddy/install",
      { expectedPin: "0".repeat(64) }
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
