import { createHash } from "node:crypto";
import {
  getNakamaVersion,
  isPluginIconMediaType,
  NakamaApiError,
  PLUGIN_ICON_MAX_BYTES,
} from "@nakama/core";
import type {
  MarketplaceInstallPreviewResponse,
  MarketplaceInstallResponse,
  MarketplaceListing,
  MarketplaceListingKind,
  MarketplaceListingsResponse,
  ProfilePackPreviewResponse,
} from "@nakama/core/contract";
import type { DatabaseAdapter } from "@nakama/db";
import { z } from "zod";
import { PluginHostError, type PluginService } from "./plugin-service";
import {
  importProfilePack,
  MARKETPLACE_EXCLUDED_FILE,
  previewProfilePackImport,
} from "./profile-portability";

const DEFAULT_MARKETPLACE_URL = "https://withnakama.com";

/** The catalog refuses larger packs, so a larger download is not one of its packs. */
const MAX_PACK_BYTES = 1024 * 1024;

/** A listings page or one listing is small; a larger answer is not the catalog's. */
const MAX_CATALOG_JSON_BYTES = 1024 * 1024;

const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

const names = z.array(z.string()).catch([]);

const listingSchema = z.object({
  agent: z
    .object({
      composioToolkitSlugs: names,
      mcpServerNames: names,
      model: z.string().nullable().catch(null),
      packSha256: z.string().regex(/^[0-9a-f]{64}$/),
      skillNames: names,
      toolNames: names,
    })
    .nullable(),
  category: z.string().catch(""),
  description: z.string().catch(""),
  hasLogo: z.boolean().catch(false),
  installCount: z.number().catch(0),
  kind: z.enum(["agent", "plugin"]),
  name: z.string(),
  // Only the catalog's own `true` counts; anything else is a community listing.
  official: z.boolean().catch(false),
  plugin: z
    .object({
      integrity: z.string().regex(/^sha512-[A-Za-z0-9+/]+={0,2}$/),
      minNakamaVersion: z.string().nullable().catch(null),
      packageName: z.string(),
      pluginId: z.string(),
      version: z.string(),
    })
    .nullable(),
  publisherName: z.string().catch(""),
  slug: z.string().regex(SLUG),
  summary: z.string().catch(""),
  updatedAt: z.string().catch(""),
  version: z.string().catch(""),
});

export interface MarketplaceInstallActor {
  canCreateAgents: boolean;
  isPlatformAdmin: boolean;
  userId: string;
}

/** The marketplace catalog this install reads; another catalog can be named for testing. */
function marketplaceBaseUrl(): string {
  const configured = process.env.NAKAMA_MARKETPLACE_URL?.trim();

  return (configured || DEFAULT_MARKETPLACE_URL).replace(/\/+$/, "");
}

export function marketplaceSubmitUrl(): string {
  return `${marketplaceBaseUrl()}/marketplace/submit`;
}

function unavailable(): NakamaApiError {
  return new NakamaApiError(
    "The marketplace is unavailable. Try again in a moment.",
    502
  );
}

async function fetchCatalog(path: string, init?: RequestInit) {
  let response: Response;

  try {
    response = await fetch(`${marketplaceBaseUrl()}/api/marketplace${path}`, {
      ...init,
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw unavailable();
  }

  if (response.status === 404) {
    throw new NakamaApiError("That listing is no longer available.", 404);
  }

  if (!response.ok) {
    throw unavailable();
  }

  return response;
}

/** The catalog's answer in the shape asked for. Any other answer is an outage. */
async function readCatalog<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  const response = await fetchCatalog(path);
  const text = await readAtMost(response, MAX_CATALOG_JSON_BYTES);

  if (!text) {
    throw unavailable();
  }

  let parsed: ReturnType<typeof schema.safeParse>;

  try {
    parsed = schema.safeParse(JSON.parse(text.toString("utf8")));
  } catch {
    throw unavailable();
  }

  if (!parsed.success) {
    throw unavailable();
  }

  return parsed.data;
}

/** A listing is usable only when it carries the contents of its kind. */
function usable(listing: z.infer<typeof listingSchema>): boolean {
  return listing.kind === "agent"
    ? listing.agent !== null
    : listing.plugin !== null;
}

export async function searchMarketplace(filter: {
  kind?: MarketplaceListingKind;
  query?: string;
}): Promise<MarketplaceListingsResponse> {
  const params = new URLSearchParams();

  if (filter.kind) {
    params.set("kind", filter.kind);
  }

  const query = filter.query?.trim();

  if (query) {
    params.set("q", query.slice(0, 100));
  }

  const body = await readCatalog(
    `/listings?${params}`,
    z.object({ listings: z.array(z.unknown()) })
  );

  return {
    // One listing this version cannot read must not hide the rest.
    listings: body.listings.flatMap((item) => {
      const listing = listingSchema.safeParse(item);

      return listing.success && usable(listing.data) ? [listing.data] : [];
    }),
    submitUrl: marketplaceSubmitUrl(),
  };
}

export async function getMarketplaceListing(
  slug: string
): Promise<MarketplaceListing> {
  if (!SLUG.test(slug)) {
    throw new NakamaApiError("That listing is no longer available.", 404);
  }

  const body = await readCatalog(
    `/listings/${slug}`,
    z.object({ listing: listingSchema })
  );

  if (!usable(body.listing)) {
    throw unavailable();
  }

  return body.listing;
}

/** The body, read no further than the limit; null when it is longer. */
async function readAtMost(
  response: Response,
  limit: number
): Promise<Buffer | null> {
  const reader = response.body?.getReader();

  if (!reader) {
    return Buffer.alloc(0);
  }

  const chunks: Uint8Array[] = [];
  let size = 0;

  for (;;) {
    const { done, value } = await reader.read();

    if (done) {
      return Buffer.concat(chunks);
    }

    size += value.byteLength;

    if (size > limit) {
      await reader.cancel().catch(() => null);

      return null;
    }

    chunks.push(value);
  }
}

/** A listing's logo. The app's own pages load no image from another host. */
export async function readMarketplaceLogo(slug: string) {
  if (!SLUG.test(slug)) {
    throw new NakamaApiError("That listing is no longer available.", 404);
  }

  const response = await fetchCatalog(`/listings/${slug}/logo`);

  // A server may add a parameter, such as "image/svg+xml; charset=utf-8".
  const mediaType = (response.headers.get("content-type") ?? "")
    .split(";")[0]!
    .trim()
    .toLowerCase();

  if (!isPluginIconMediaType(mediaType)) {
    await response.body?.cancel();
    throw unavailable();
  }

  const bytes = await readAtMost(response, PLUGIN_ICON_MAX_BYTES);

  if (!bytes) {
    throw unavailable();
  }

  return { bytes: new Uint8Array(bytes), mediaType };
}

/** The listing's pack, only when it is the exact file the marketplace reviewed. */
async function downloadPack(listing: MarketplaceListing): Promise<Buffer> {
  const response = await fetchCatalog(`/listings/${listing.slug}/pack`);
  const declared = Number(response.headers.get("content-length") ?? 0);

  if (declared > MAX_PACK_BYTES) {
    throw new NakamaApiError(
      "The marketplace sent a pack that is too large.",
      502
    );
  }

  const data = await readAtMost(response, MAX_PACK_BYTES);

  if (!data) {
    throw new NakamaApiError(
      "The marketplace sent a pack that is too large.",
      502
    );
  }

  const sha256 = createHash("sha256").update(data).digest("hex");

  if (sha256 !== listing.agent?.packSha256) {
    throw new NakamaApiError(
      "The download does not match the reviewed listing, so it was not installed.",
      502
    );
  }

  return data;
}

/**
 * The marketplace applies these rules at review. They are checked again here
 * so that a catalog that serves something else still cannot install it.
 */
function assertMarketplacePack(preview: ProfilePackPreviewResponse): void {
  const { meta } = preview.manifest;

  if (
    preview.topLevelPaths.includes(MARKETPLACE_EXCLUDED_FILE) ||
    preview.topLevelPaths.includes("custom-tools") ||
    (meta.customTools?.length ?? 0) > 0 ||
    meta.sharedAgent
  ) {
    throw new NakamaApiError(
      "This agent carries memory or custom tool code, which marketplace agents may not. It was not installed.",
      422
    );
  }
}

async function loadAgentPack(
  db: DatabaseAdapter,
  orgId: string,
  listing: MarketplaceListing
) {
  const data = await downloadPack(listing);

  // Marketplace packs never restore custom tools or Python skill scripts,
  // whoever installs them.
  let preview: ProfilePackPreviewResponse;

  try {
    preview = await previewProfilePackImport(db, orgId, data, {
      allowPythonSkillTools: false,
      isPlatformAdmin: false,
      restoreCustomTools: false,
    });
  } catch (error) {
    if (error instanceof NakamaApiError) {
      throw error;
    }

    console.error("[marketplace] pack could not be read", {
      error: error instanceof Error ? error.message : String(error),
      slug: listing.slug,
    });

    throw new NakamaApiError(
      "The marketplace sent a pack that is not a valid agent pack.",
      502
    );
  }

  assertMarketplacePack(preview);

  return { data, preview };
}

/** An agent is installed for someone in the org, so only its members who may create agents install one. */
function requireAgentInstaller(actor: MarketplaceInstallActor): void {
  if (!actor.canCreateAgents) {
    throw new NakamaApiError("Forbidden", 403);
  }
}

function requirePluginInstaller(actor: MarketplaceInstallActor): void {
  if (!actor.isPlatformAdmin) {
    throw new NakamaApiError(
      "Only a platform admin can install a plugin. Ask your admin to install it.",
      403
    );
  }
}

/**
 * The install count is the catalog's. An install neither fails nor waits
 * because of it.
 */
function reportInstall(listing: MarketplaceListing): void {
  fetchCatalog(`/listings/${listing.slug}/installed`, {
    method: "POST",
  }).catch(() => null);
}

export async function previewMarketplaceInstall(
  db: DatabaseAdapter,
  orgId: string,
  slug: string,
  actor: MarketplaceInstallActor
): Promise<MarketplaceInstallPreviewResponse> {
  const listing = await getMarketplaceListing(slug);

  if (listing.kind === "plugin") {
    requirePluginInstaller(actor);

    return { listing, skippedAssignments: [] };
  }

  requireAgentInstaller(actor);
  const { preview } = await loadAgentPack(db, orgId, listing);

  return { listing, skippedAssignments: preview.skippedAssignments };
}

function alreadyInstalled(): NakamaApiError {
  return new NakamaApiError(
    "This workspace already has this plugin. Update or manage it from Plugins.",
    409
  );
}

/** What pins a listing to one reviewed version: the pack hash or the package integrity. */
function marketplaceListingPin(listing: MarketplaceListing): string {
  return listing.agent?.packSha256 ?? listing.plugin?.integrity ?? "";
}

export async function installMarketplaceListing(
  deps: { db: DatabaseAdapter; plugins: PluginService | null },
  orgId: string,
  slug: string,
  actor: MarketplaceInstallActor,
  /** The pin of the version the person previewed. */
  expectedPin: string
): Promise<MarketplaceInstallResponse> {
  const listing = await getMarketplaceListing(slug);

  if (expectedPin !== marketplaceListingPin(listing)) {
    throw new NakamaApiError(
      "This listing was updated after you opened it. Open it again to see the new version.",
      409
    );
  }

  if (listing.kind === "plugin" && listing.plugin) {
    requirePluginInstaller(actor);

    if (!deps.plugins) {
      throw new NakamaApiError("Plugin service not configured", 500);
    }

    const { minNakamaVersion, pluginId, version } = listing.plugin;
    const nakamaVersion = getNakamaVersion();

    if (
      minNakamaVersion &&
      nakamaVersion !== "dev" &&
      !Bun.semver.satisfies(nakamaVersion, `>=${minNakamaVersion}`)
    ) {
      throw new NakamaApiError(
        `This plugin needs Nakama ${minNakamaVersion} or later. Update Nakama first.`,
        422
      );
    }

    // Checked before the download, so a repeat install fetches nothing. A
    // removed plugin keeps a retained row, which addOrgPlugin reinstalls.
    const existing = await deps.db.getOrgPlugin(orgId, pluginId);

    if (existing && existing.lifecycleState !== "retained") {
      throw alreadyInstalled();
    }

    // The integrity pins the install to the tarball the marketplace reviewed,
    // and the manifest check refuses it before publish when it is another plugin.
    let installed: Awaited<ReturnType<PluginService["installPluginPackage"]>>;

    try {
      installed = await deps.plugins.installPluginPackage(
        { packageName: listing.plugin.packageName, version },
        {
          expectedIntegrity: listing.plugin.integrity,
          expectedManifest: { id: pluginId, version },
        }
      );
    } catch (error) {
      if (
        error instanceof PluginHostError &&
        error.code === "manifest_mismatch"
      ) {
        throw new NakamaApiError(
          "The package is not the plugin the listing names, so it was not installed.",
          502
        );
      }

      throw error;
    }

    try {
      await deps.plugins.addOrgPlugin(
        orgId,
        installed.pluginId,
        installed.version
      );
    } catch (error) {
      // The workspace already has the plugin, turned on or at another version.
      if (error instanceof PluginHostError && error.code === "invalid_state") {
        throw alreadyInstalled();
      }

      throw error;
    }

    reportInstall(listing);

    return {
      kind: "plugin",
      listing,
      pluginId: installed.pluginId,
      skippedAssignments: [],
    };
  }

  requireAgentInstaller(actor);
  const { data } = await loadAgentPack(deps.db, orgId, listing);

  const imported = await importProfilePack(deps.db, orgId, data, {
    actorUserId: actor.userId,
    allowPythonSkillTools: false,
    confirm: true,
    isPlatformAdmin: false,
    name: listing.name,
    // Everyone installs for themselves: the agent is private and owned by
    // them, so the publisher's pack never sets admin-only agent settings.
    ownerUserId: actor.userId,
    restoreCustomTools: false,
  });

  reportInstall(listing);

  return {
    kind: "agent",
    listing,
    profileId: imported.profileId,
    skippedAssignments: imported.skippedAssignments,
  };
}
