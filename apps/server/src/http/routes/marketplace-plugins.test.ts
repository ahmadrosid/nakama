import { describe, expect, mock, test } from "bun:test";
import { PluginHostError } from "../../services/plugin-service";
import { setupTestConfigDir } from "../../test-config-dir";
import {
  CATALOG,
  pluginListing,
  restoreFetchAfterEach,
  serveCatalog,
  setup,
} from "./marketplace-test-helpers";

setupTestConfigDir("nakama-marketplace-plugins-");

/** The pin a person gets from the preview: the reviewed package integrity. */
const pin = { expectedPin: pluginListing.plugin?.integrity ?? "" };

describe("marketplace plugin installs", () => {
  restoreFetchAfterEach();

  test("a plugin the workspace already has is not installed or counted again", async () => {
    const context = await setup();
    const requests = serveCatalog([pluginListing]);

    context.addOrgPlugin.mockImplementation(async () => {
      throw new PluginHostError("invalid_state");
    });

    const response = await context.post(
      context.platformSession,
      "/v1/marketplace/listings/notes/install",
      pin
    );

    expect(response.status).toBe(409);
    expect(requests.filter((request) => request.startsWith("POST"))).toEqual(
      []
    );
  });

  test("only a platform admin installs a plugin, pinned to the reviewed integrity", async () => {
    const context = await setup();
    const requests = serveCatalog([pluginListing]);

    for (const session of [context.member, context.adminSession]) {
      const refused = await context.post(
        session,
        "/v1/marketplace/listings/notes/install",
        pin
      );

      expect(refused.status).toBe(403);
    }

    expect(context.installPluginPackage).not.toHaveBeenCalled();

    const response = await context.post(
      context.platformSession,
      "/v1/marketplace/listings/notes/install",
      pin
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      kind: "plugin",
      pluginId: "notes",
    });
    expect(context.installPluginPackage).toHaveBeenCalledWith(
      { packageName: "@acme/nakama-notes", version: "1.2.0" },
      {
        expectedIntegrity: pluginListing.plugin?.integrity,
        expectedManifest: { id: "notes", version: "1.2.0" },
      }
    );
    expect(context.addOrgPlugin).toHaveBeenCalledWith(
      context.orgId,
      "notes",
      "1.2.0"
    );
    expect(requests.at(-1)).toBe(`POST ${CATALOG}/listings/notes/installed`);
  });

  test("a plugin the workspace has is refused before any download", async () => {
    const context = await setup();
    serveCatalog([pluginListing]);

    // SAFETY: Only the presence of a row matters to the install.
    context.databaseAdapter.getOrgPlugin = mock(async () => ({}) as never);

    const response = await context.post(
      context.platformSession,
      "/v1/marketplace/listings/notes/install",
      pin
    );

    expect(response.status).toBe(409);
    expect(context.installPluginPackage).not.toHaveBeenCalled();
  });

  test("a plugin the workspace removed can be installed again", async () => {
    const context = await setup();
    serveCatalog([pluginListing]);

    // SAFETY: Only the lifecycle state matters to the install.
    context.databaseAdapter.getOrgPlugin = mock(
      async () => ({ lifecycleState: "retained" }) as never
    );

    const response = await context.post(
      context.platformSession,
      "/v1/marketplace/listings/notes/install",
      pin
    );

    expect(response.status).toBe(200);
    expect(context.addOrgPlugin).toHaveBeenCalledWith(
      context.orgId,
      "notes",
      "1.2.0"
    );
  });

  test("a package that is not the listed plugin is not added", async () => {
    const context = await setup();
    serveCatalog([pluginListing]);

    // The plugin service refuses another plugin before it publishes it.
    context.installPluginPackage.mockImplementation(async () => {
      throw new PluginHostError("manifest_mismatch");
    });

    const response = await context.post(
      context.platformSession,
      "/v1/marketplace/listings/notes/install",
      pin
    );

    expect(response.status).toBe(502);
    expect(context.addOrgPlugin).not.toHaveBeenCalled();
  });

  test("a plugin for a newer Nakama is refused before any download", async () => {
    const context = await setup();
    const previous = process.env.NAKAMA_VERSION;
    process.env.NAKAMA_VERSION = "0.1.0";

    try {
      serveCatalog([
        {
          ...pluginListing,
          plugin: pluginListing.plugin && {
            ...pluginListing.plugin,
            minNakamaVersion: "0.2.0",
          },
        },
      ]);

      const response = await context.post(
        context.platformSession,
        "/v1/marketplace/listings/notes/install",
        pin
      );

      expect(response.status).toBe(422);
      expect(context.installPluginPackage).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) {
        delete process.env.NAKAMA_VERSION;
      } else {
        process.env.NAKAMA_VERSION = previous;
      }
    }
  });
});
