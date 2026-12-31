import { createRoute, z } from "@hono/zod-openapi";
import { NakamaApiError } from "@nakama/core";
import type {
  MarketplaceInfoResponse,
  MarketplaceInstallPreviewResponse,
  MarketplaceInstallResponse,
  MarketplaceListingResponse,
  MarketplaceListingsResponse,
} from "@nakama/core/contract";
import type { Context } from "hono";
import {
  getMarketplaceListing,
  installMarketplaceListing,
  type MarketplaceInstallActor,
  marketplaceSubmitUrl,
  previewMarketplaceInstall,
  readMarketplaceLogo,
  searchMarketplace,
} from "../../services/marketplace";
import type { ServerOptions } from "../context";
import { hasOrgPermission, requireActiveOrgIdFromContext } from "../org-guards";
import { errorResponse, getRequestAuth, json } from "../shared";
import type { AppEnv, HonoApp } from "../types";
import { iconResponse, throwPluginHttpError } from "./plugins";

const errorSchema = z.object({ error: z.string() });

const errors = Object.fromEntries(
  [403, 404, 409, 422, 502].map((status) => [
    status,
    {
      content: { "application/json": { schema: errorSchema } },
      description: "Error",
    },
  ])
);

const listingSchema = z.object({}).passthrough().openapi("MarketplaceListing");

const slugParams = z.object({ slug: z.string() });

const installBody = z.object({
  expectedPin: z.string().min(1).max(200),
});

const jsonOk = (schema: z.ZodType, description: string) => ({
  200: { content: { "application/json": { schema } }, description },
});

/**
 * Org members browse and install agents. A platform admin need not be a
 * member of the org they install a plugin into, as on the Plugins page.
 */
function requireMarketplaceActor(c: Context<AppEnv>): MarketplaceInstallActor {
  const auth = getRequestAuth(c);
  const isOrgMember = auth.orgRole === "admin" || auth.orgRole === "member";

  if (!(isOrgMember || auth.isPlatformAdmin)) {
    throw new NakamaApiError("Forbidden", 403);
  }

  return {
    canCreateAgents:
      isOrgMember &&
      (auth.isPlatformAdmin || hasOrgPermission(auth, "agents.create")),
    isPlatformAdmin: auth.isPlatformAdmin,
    userId: auth.user.id,
  };
}

export function registerMarketplaceRoutes(
  app: HonoApp,
  options: ServerOptions
): void {
  const tags = ["Marketplace"];

  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      operationId: "listMarketplaceListings",
      path: "/v1/marketplace/listings",
      request: {
        query: z.object({
          kind: z.enum(["agent", "plugin"]).optional(),
          q: z.string().optional(),
        }),
      },
      responses: {
        ...jsonOk(
          z.object({ listings: z.array(listingSchema), submitUrl: z.string() }),
          "Agents and plugins on the marketplace"
        ),
        ...errors,
      },
      summary: "Browse the Nakama marketplace",
      tags,
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      operationId: "getMarketplaceInfo",
      path: "/v1/marketplace/info",
      responses: {
        ...jsonOk(
          z.object({ submitUrl: z.string() }),
          "Where this install's marketplace lives"
        ),
        ...errors,
      },
      summary: "Read where to submit to the marketplace",
      tags,
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      operationId: "getMarketplaceListing",
      path: "/v1/marketplace/listings/{slug}",
      request: { params: slugParams },
      responses: {
        ...jsonOk(z.object({ listing: listingSchema }), "Marketplace listing"),
        ...errors,
      },
      summary: "Read one marketplace listing",
      tags,
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      operationId: "getMarketplaceListingLogo",
      path: "/v1/marketplace/listings/{slug}/logo",
      request: { params: slugParams },
      responses: { 200: { description: "Logo image" }, ...errors },
      summary: "Serve the logo of a marketplace listing",
      tags,
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      operationId: "previewMarketplaceInstall",
      path: "/v1/marketplace/listings/{slug}/install/preview",
      request: { params: slugParams },
      responses: {
        ...jsonOk(
          z.object({
            listing: listingSchema,
            skippedAssignments: z.array(
              z.object({ path: z.string(), reason: z.string() })
            ),
          }),
          "What installing the listing would do"
        ),
        ...errors,
      },
      summary: "Preview installing a marketplace listing",
      tags,
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      operationId: "installMarketplaceListing",
      path: "/v1/marketplace/listings/{slug}/install",
      request: {
        body: {
          content: { "application/json": { schema: installBody } },
          required: true,
        },
        params: slugParams,
      },
      responses: {
        ...jsonOk(z.object({}).passthrough(), "Installed agent or plugin"),
        ...errors,
      },
      summary: "Install a marketplace agent or plugin",
      tags,
    })
  );

  app.get("/v1/marketplace/info", (c) => {
    requireMarketplaceActor(c);

    return json<MarketplaceInfoResponse>({ submitUrl: marketplaceSubmitUrl() });
  });

  app.get("/v1/marketplace/listings", async (c) => {
    requireMarketplaceActor(c);
    const kind = c.req.query("kind");

    return json<MarketplaceListingsResponse>(
      await searchMarketplace({
        kind: kind === "agent" || kind === "plugin" ? kind : undefined,
        query: c.req.query("q"),
      })
    );
  });

  app.get("/v1/marketplace/listings/:slug", async (c) => {
    requireMarketplaceActor(c);

    return json<MarketplaceListingResponse>({
      listing: await getMarketplaceListing(c.req.param("slug")),
    });
  });

  app.get("/v1/marketplace/listings/:slug/logo", async (c) => {
    requireMarketplaceActor(c);

    return iconResponse(await readMarketplaceLogo(c.req.param("slug")));
  });

  app.post("/v1/marketplace/listings/:slug/install/preview", async (c) => {
    const actor = requireMarketplaceActor(c);
    const orgId = requireActiveOrgIdFromContext(c);

    try {
      return json<MarketplaceInstallPreviewResponse>(
        await previewMarketplaceInstall(
          requireDatabase(options),
          orgId,
          c.req.param("slug"),
          actor
        )
      );
    } catch (error) {
      return formatInstallError(error);
    }
  });

  app.post("/v1/marketplace/listings/:slug/install", async (c) => {
    const actor = requireMarketplaceActor(c);
    const orgId = requireActiveOrgIdFromContext(c);

    // The pin names the version the person previewed. Without it there is
    // nothing to hold the catalog to, so the install is refused.
    const text = await c.req.text();
    let parsed: ReturnType<typeof installBody.safeParse>;

    try {
      parsed = installBody.safeParse(text.trim() ? JSON.parse(text) : {});
    } catch {
      return errorResponse("The request body is not valid JSON.", 400);
    }

    if (!parsed.success) {
      return errorResponse(
        "Preview the listing first, then install the version you saw.",
        400
      );
    }

    const body = parsed.data;

    try {
      return json<MarketplaceInstallResponse>(
        await installMarketplaceListing(
          {
            db: requireDatabase(options),
            plugins: options.pluginService ?? null,
          },
          orgId,
          c.req.param("slug"),
          actor,
          body.expectedPin
        )
      );
    } catch (error) {
      return formatInstallError(error);
    }
  });
}

function requireDatabase(options: ServerOptions) {
  if (!options.databaseAdapter) {
    throw new NakamaApiError("Database is not configured.", 500);
  }

  return options.databaseAdapter;
}

/** API errors carry a message for the person; plugin errors carry a code. Anything else stays in the log. */
function formatInstallError<T>(error: T): Response {
  if (error instanceof NakamaApiError) {
    return errorResponse(error.message, error.status);
  }

  try {
    throwPluginHttpError(error);
  } catch (mapped) {
    if (mapped instanceof NakamaApiError) {
      return errorResponse(mapped.message, mapped.status);
    }
  }

  console.error("[marketplace] install failed", {
    error: error instanceof Error ? error.message : String(error),
  });

  return errorResponse("The install failed. Try again in a moment.", 500);
}
