import { createRoute, z } from "@hono/zod-openapi";
import {
  type InstallPluginPackageResponse,
  type InvokePluginActionResponse,
  type ListOrgPluginsResponse,
  type ListPluginReleasesResponse,
  type ListPluginUpdatesResponse,
  NakamaApiError,
  type OrgPluginDetail,
  type PluginContributionChangePreview,
  type PluginExecutionActor,
  type PluginPackagePreviewResponse,
  type PluginUsageResponse,
} from "@nakama/core";
import type { Context } from "hono";
import {
  PluginHostError,
  type PluginService,
} from "../../services/plugin-service";
import type { ServerOptions } from "../context";
import { errorSchema } from "../openapi";
import {
  requireActiveOrgIdFromContext,
  requireOrgAdminOrPlatformAdminFromContext,
  requireOrgMemberFromContext,
  requireOrgPermissionFromContext,
  requirePlatformAdminFromContext,
} from "../org-guards";
import {
  contentDisposition,
  type getRequestAuth,
  json,
  readJson,
} from "../shared";
import type { AppEnv, HonoApp } from "../types";

const UI_MIME_TYPES = new Map(
  Object.entries({
    css: "text/css; charset=utf-8",
    html: "text/html; charset=utf-8",
    jpeg: "image/jpeg",
    jpg: "image/jpeg",
    js: "text/javascript; charset=utf-8",
    json: "application/json; charset=utf-8",
    map: "application/json; charset=utf-8",
    mjs: "text/javascript; charset=utf-8",
    png: "image/png",
    svg: "image/svg+xml",
    woff2: "font/woff2",
  })
);

const ROUTE_GUARDS = {
  integrations: (c: Context<AppEnv>) =>
    requireOrgPermissionFromContext(c, "integrations.manage", {
      allowPlatformAdmin: true,
    }),
  member: requireOrgMemberFromContext,
  "org-admin": requireOrgAdminOrPlatformAdminFromContext,
  "platform-admin": requirePlatformAdminFromContext,
};

const packageRequestSchema = z
  .object({
    packageName: z.string().min(1).max(214),
    version: z.string().min(1).max(128),
  })
  .strict()
  .openapi("PluginPackageRequest");

const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);

const installRequestSchema = packageRequestSchema
  .extend({
    expectedDigest: digestSchema,
    expectedIntegrity: z.string().regex(/^sha512-[A-Za-z0-9+/]+={0,2}$/),
  })
  .openapi("InstallPluginPackageRequest");

const draftIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);

const localDraftSchema = z
  .object({
    draftId: draftIdSchema,
    orgId: draftIdSchema,
    profileId: draftIdSchema,
  })
  .strict();

const localApprovalSchema = localDraftSchema
  .extend({
    expectedDigest: digestSchema,
    expectedRevision: z.number().int().nonnegative().nullable(),
  })
  .strict();

const localFileSchema = localDraftSchema
  .extend({
    expectedDigest: digestSchema,
    offset: z.number().int().nonnegative().optional(),
    path: z.string().min(1).max(240),
  })
  .strict();

const revisionRequestSchema = z
  .object({ expectedRevision: z.number() })
  .openapi("PluginRevisionRequest");

const installOrgRequestSchema = z
  .object({ version: z.string().optional() })
  .openapi("InstallOrgPluginRequest");

const updateRequestSchema = z
  .object({ expectedRevision: z.number(), targetVersion: z.string() })
  .openapi("UpdateOrgPluginRequest");

const deleteRetainedSchema = z
  .object({
    confirm: z.literal(true),
    expectedRevision: z.number(),
    orgId: z.string(),
    pluginId: z.string(),
  })
  .openapi("DeleteRetainedPluginDataRequest");

const invokeRequestSchema = z
  .object({ input: z.unknown().optional() })
  .openapi("InvokePluginActionRequest");

const errorResponse = {
  content: { "application/json": { schema: errorSchema } },
  description: "Error",
};

interface PluginRouteDocs {
  body?: z.ZodTypeAny;
  /** Error statuses the caller should expect. */
  errors?: Array<400 | 403 | 404 | 409>;
  /** Success description, and the response schema name when there is a body. */
  ok: [description: string, schemaName?: string];
  okStatus?: 200 | 204;
  operationId: string;
  query?: z.ZodObject;
  summary: string;
}

type PluginRouteAccess = keyof typeof ROUTE_GUARDS;

interface PluginRouteCall {
  auth: ReturnType<typeof getRequestAuth>;
  c: Context<AppEnv>;
  param(name: string): string;
  plugins: PluginService;
}

function documentPluginRoute(
  app: HonoApp,
  method: "delete" | "get" | "post",
  path: string,
  docs: PluginRouteDocs
) {
  const names = [...path.matchAll(/\{(\w+)\}/g)].map((match) => match[1]!);
  const [description, schemaName] = docs.ok;

  app.openAPIRegistry.registerPath(
    createRoute({
      method,
      operationId: docs.operationId,
      path,
      request: {
        body: docs.body && {
          content: { "application/json": { schema: docs.body } },
          required: true,
        },
        params: names.length
          ? z.object(
              Object.fromEntries(
                names.map((name) => [
                  name,
                  z.string().openapi({ param: { in: "path", name } }),
                ])
              )
            )
          : undefined,
        query: docs.query,
      },
      responses: {
        [docs.okStatus ?? 200]: {
          description,
          ...(schemaName && {
            content: {
              "application/json": {
                schema: z.object({}).passthrough().openapi(schemaName),
              },
            },
          }),
        },
        ...Object.fromEntries(
          (docs.errors ?? []).map((status) => [status, errorResponse])
        ),
      },
      summary: docs.summary,
      tags: path.startsWith("/v1/platform/")
        ? ["Platform", "Plugins"]
        : ["Plugins"],
    })
  );
}

export function registerPluginRoutes(
  app: HonoApp,
  options: ServerOptions
): void {
  /** Checks access, runs the handler, and maps plugin errors to a status. */
  function route(
    method: "delete" | "get" | "post",
    path: string,
    access: PluginRouteAccess,
    docs: PluginRouteDocs | null,
    handle: (call: PluginRouteCall) => Promise<Response>
  ) {
    if (docs) {
      documentPluginRoute(app, method, path, docs);
    }

    app.on(method, path.replace(/\{(\w+)\}/g, ":$1"), async (c) => {
      const auth = ROUTE_GUARDS[access](c);

      try {
        return await handle({
          auth,
          c,
          param: (name) => decodeURIComponent(c.req.param(name) ?? ""),
          plugins: requirePluginService(options),
        });
      } catch (error) {
        throwPluginHttpError(error);
      }
    });
  }

  /** An integrations route that changes one install and answers with its detail. */
  function installRoute<Body>(
    action: string,
    body: z.ZodType<Body>,
    docs: Omit<PluginRouteDocs, "body" | "errors" | "ok"> & { ok: string },
    change: (
      plugins: PluginService,
      target: [orgId: string, pluginId: string],
      body: Body
    ) => Promise<{ pluginId: string }>
  ) {
    route(
      "post",
      `/v1/plugins/{pluginId}/${action}`,
      "integrations",
      { ...docs, body, errors: [403], ok: [docs.ok, "OrgPluginDetail"] },
      async ({ c, param, plugins }) => {
        const orgId = requireActiveOrgIdFromContext(c);
        const input = await readJson(c.req.raw, body);

        const install = await change(
          plugins,
          [orgId, param("pluginId")],
          input
        );

        const detail = await plugins.getOrgPluginDetail(
          orgId,
          install.pluginId
        );

        return json<OrgPluginDetail>(detail!);
      }
    );
  }

  route(
    "get",
    "/v1/plugins/official",
    "member",
    null,
    async ({ auth, plugins }) =>
      json({
        plugins: await plugins.listOfficialPlugins({
          showMachineMemory: auth.isPlatformAdmin,
        }),
      })
  );
  route(
    "post",
    "/v1/plugins/official/{pluginId}/install",
    "integrations",
    null,
    async ({ auth, c, param, plugins }) =>
      json({
        install: await plugins.installOfficialPlugin(
          requireActiveOrgIdFromContext(c),
          param("pluginId"),
          { id: auth.user.id, role: "admin" }
        ),
      })
  );
  route(
    "post",
    "/v1/plugins/official/{pluginId}/reinstall",
    "integrations",
    {
      body: revisionRequestSchema,
      errors: [400, 403, 409],
      ok: ["Reinstalled official plugin", "ReinstallOfficialPluginResponse"],
      operationId: "reinstallOfficialPlugin",
      summary:
        "Reload a bundled official plugin while preserving organization data",
    },
    async ({ auth, c, param, plugins }) => {
      const orgId = requireActiveOrgIdFromContext(c);
      const body = await readJson(c.req.raw, revisionRequestSchema);

      if (!Number.isSafeInteger(body?.expectedRevision)) {
        return json({ error: "expectedRevision is required" }, 400);
      }

      return json({
        install: await plugins.installOfficialPlugin(
          orgId,
          param("pluginId"),
          { id: auth.user.id, role: "admin" },
          body
        ),
      });
    }
  );

  route(
    "post",
    "/v1/platform/plugins/releases/preview",
    "platform-admin",
    {
      body: packageRequestSchema,
      errors: [400, 403],
      ok: ["Plugin package preview", "PluginPackagePreviewResponse"],
      operationId: "previewPluginPackage",
      summary: "Inspect an npm plugin package without executing it",
    },
    async ({ c, plugins }) => {
      const parsed = packageRequestSchema.safeParse(
        await readJson(c.req.raw, z.unknown())
      );

      if (!parsed.success) {
        throw new NakamaApiError(
          "Package name and exact version are required.",
          400
        );
      }

      return json<PluginPackagePreviewResponse>(
        await plugins.previewPluginPackage(parsed.data)
      );
    }
  );
  route(
    "post",
    "/v1/platform/plugins/releases",
    "platform-admin",
    {
      body: installRequestSchema,
      errors: [403],
      ok: ["Installed plugin release", "InstallPluginPackageResponse"],
      operationId: "installPluginPackage",
      summary: "Install an npm plugin package without executing it",
    },
    async ({ c, plugins }) => {
      const parsed = installRequestSchema.safeParse(
        await readJson(c.req.raw, z.unknown())
      );

      if (!parsed.success) {
        throw new NakamaApiError("Preview approval is required.", 400);
      }

      // The release folder is a server path, so it stays out of the response.
      const { releaseDir: _releaseDir, ...installed } =
        await plugins.installPluginPackage(parsed.data, parsed.data);

      return json<InstallPluginPackageResponse>(installed);
    }
  );
  route(
    "get",
    "/v1/platform/plugins/releases",
    "platform-admin",
    {
      errors: [403],
      ok: ["Approved plugin releases", "ListPluginReleasesResponse"],
      operationId: "listPluginReleases",
      summary: "List approved plugin releases",
    },
    async ({ plugins }) =>
      json<ListPluginReleasesResponse>({
        releases: await plugins.listApprovedPluginReleases(),
      })
  );
  route(
    "get",
    "/v1/platform/plugins/updates",
    "platform-admin",
    {
      errors: [403],
      ok: ["Registry versions not approved yet", "ListPluginUpdatesResponse"],
      operationId: "listPluginUpdates",
      summary: "Check the registry for newer versions of approved plugins",
    },
    async ({ plugins }) =>
      json<ListPluginUpdatesResponse>({
        updates: await plugins.listPluginUpdates(),
      })
  );
  route(
    "get",
    "/v1/platform/plugins/{pluginId}/usage",
    "platform-admin",
    {
      errors: [403],
      ok: ["Organizations and agents using the plugin", "PluginUsageResponse"],
      operationId: "getPluginUsage",
      summary: "List organizations and agents that still use a plugin",
    },
    async ({ param, plugins }) =>
      json<PluginUsageResponse>({
        orgs: await plugins.listPluginUsage(param("pluginId")),
      })
  );
  route(
    "get",
    "/v1/platform/plugins/releases/{pluginId}/{version}/export",
    "platform-admin",
    {
      errors: [403, 404],
      ok: ["Plugin package archive (.tgz)"],
      operationId: "exportPluginRelease",
      summary: "Download a plugin release as an npm package archive",
    },
    async ({ param, plugins }) => {
      const { data, filename } = await plugins.exportPluginRelease(
        param("pluginId"),
        param("version")
      );

      return new Response(data, {
        headers: {
          "Cache-Control": "no-store",
          "Content-Disposition": contentDisposition("attachment", filename),
          "Content-Type": "application/gzip",
        },
      });
    }
  );
  route(
    "delete",
    "/v1/platform/plugins/releases/{pluginId}/{version}",
    "platform-admin",
    {
      errors: [403, 409],
      ok: ["Release removed"],
      okStatus: 204,
      operationId: "removePluginRelease",
      summary: "Remove a plugin release that no installation depends on",
    },
    async ({ param, plugins }) => {
      await plugins.removePluginRelease(param("pluginId"), param("version"));

      return new Response(null, { status: 204 });
    }
  );

  function localRoute<Body>(
    name: string,
    operationId: string,
    body: z.ZodType<Body>,
    run: (
      plugins: PluginService,
      input: Body,
      actor: { id: string; isPlatformAdmin: boolean }
    ) => Promise<object>
  ) {
    route(
      "post",
      `/v1/platform/plugins/${name}`,
      "platform-admin",
      {
        body,
        errors: [400, 403, 404, 409],
        ok: ["Local plugin result", `LocalPlugin_${name}`],
        operationId,
        summary: `Review or install a local plugin draft: ${name}`,
      },
      async ({ auth, c, plugins }) =>
        json(
          await run(plugins, await readJson(c.req.raw, body), {
            id: auth.user.id,
            isPlatformAdmin: auth.isPlatformAdmin,
          })
        )
    );
  }

  localRoute(
    "preview-local",
    "previewLocal",
    localDraftSchema,
    (plugins, input, actor) => plugins.previewLocalPlugin(input, actor)
  );
  localRoute(
    "local-file",
    "localFile",
    localFileSchema,
    (plugins, input, actor) => plugins.readLocalPluginFile(input, actor)
  );
  localRoute(
    "install-local",
    "installLocal",
    localApprovalSchema,
    async (plugins, input, actor) => ({
      install: await plugins.installLocalPlugin(input, actor),
    })
  );

  route(
    "get",
    "/v1/plugins",
    "member",
    {
      ok: ["Organization plugin catalog", "ListOrgPluginsResponse"],
      operationId: "listOrgPlugins",
      summary: "List plugins available to the active organization",
    },
    async ({ c, plugins }) =>
      json<ListOrgPluginsResponse>({
        plugins: await plugins.listOrgPluginDetails(
          requireActiveOrgIdFromContext(c)
        ),
      })
  );
  route(
    "get",
    "/v1/plugins/{pluginId}",
    "member",
    {
      errors: [404],
      ok: ["Organization plugin detail", "OrgPluginDetail"],
      operationId: "getOrgPlugin",
      summary: "Get one organization plugin",
    },
    async ({ c, param, plugins }) => {
      const detail = await plugins.getOrgPluginDetail(
        requireActiveOrgIdFromContext(c),
        param("pluginId")
      );

      if (!detail) {
        throw new NakamaApiError("Not found", 404);
      }

      return json<OrgPluginDetail>(detail);
    }
  );
  installRoute(
    "install",
    installOrgRequestSchema,
    {
      ok: "Organization plugin added",
      operationId: "installOrgPlugin",
      summary: "Add an approved release to the active organization",
    },
    (plugins, target, body) => plugins.addOrgPlugin(...target, body.version)
  );
  installRoute(
    "enable",
    revisionRequestSchema,
    {
      ok: "Plugin enabled",
      operationId: "enableOrgPlugin",
      summary: "Enable an organization plugin",
    },
    (plugins, target, body) =>
      plugins.enableOrgPlugin(...target, body.expectedRevision)
  );
  installRoute(
    "disable",
    revisionRequestSchema,
    {
      ok: "Plugin disabled",
      operationId: "disableOrgPlugin",
      summary: "Disable an organization plugin",
    },
    (plugins, target, body) =>
      plugins.disableOrgPlugin(...target, body.expectedRevision)
  );
  installRoute(
    "update",
    updateRequestSchema,
    {
      ok: "Plugin updated",
      operationId: "updateOrgPlugin",
      summary: "Update a disabled organization plugin to another release",
    },
    (plugins, target, body) =>
      plugins.updateOrgPlugin(
        ...target,
        body.targetVersion,
        body.expectedRevision
      )
  );
  installRoute(
    "uninstall",
    revisionRequestSchema,
    {
      ok: "Plugin uninstalled",
      operationId: "uninstallOrgPlugin",
      summary: "Uninstall an organization plugin and retain its data",
    },
    (plugins, target, body) =>
      plugins.uninstallOrgPlugin(...target, body.expectedRevision)
  );
  route(
    "get",
    "/v1/plugins/{pluginId}/update/preview",
    "integrations",
    {
      errors: [403],
      ok: ["Update contribution preview", "PluginContributionChangePreview"],
      operationId: "previewOrgPluginUpdate",
      query: z.object({ targetVersion: z.string() }),
      summary: "Preview contribution removals for an update",
    },
    async ({ c, param, plugins }) => {
      const orgId = requireActiveOrgIdFromContext(c);
      const pluginId = param("pluginId");
      const targetVersion = c.req.query("targetVersion")?.trim();

      if (!targetVersion) {
        throw new NakamaApiError("targetVersion is required", 400);
      }

      const install = await plugins.getOrgPluginDetail(orgId, pluginId);

      const preview = await plugins.previewPluginContributionChanges(
        orgId,
        pluginId,
        targetVersion
      );

      return json<PluginContributionChangePreview>({
        ...preview,
        lastLifecycleError: install?.lastLifecycleError ?? null,
      });
    }
  );
  route(
    "post",
    "/v1/plugins/{pluginId}/retained-data/delete",
    "org-admin",
    {
      body: deleteRetainedSchema,
      errors: [403],
      ok: ["Retained data deleted"],
      okStatus: 204,
      operationId: "deleteRetainedPluginData",
      summary: "Delete retained plugin data after confirmation",
    },
    async ({ c, param, plugins }) => {
      const orgId = requireActiveOrgIdFromContext(c);
      const pluginId = param("pluginId");
      const body = await readJson(c.req.raw, deleteRetainedSchema);

      if (
        body.confirm !== true ||
        body.orgId !== orgId ||
        body.pluginId !== pluginId
      ) {
        throw new NakamaApiError("Confirmation does not match", 400);
      }

      await plugins.deleteRetainedPluginData(
        orgId,
        pluginId,
        body.expectedRevision
      );

      return new Response(null, { status: 204 });
    }
  );
  route(
    "post",
    "/v1/plugins/{pluginId}/actions/{actionKey}",
    "member",
    {
      body: invokeRequestSchema,
      errors: [403, 404],
      ok: ["Action result", "InvokePluginActionResponse"],
      operationId: "invokePluginAction",
      summary: "Invoke a declared plugin UI action",
    },
    async ({ auth, c, param, plugins }) => {
      const orgId = requireActiveOrgIdFromContext(c);
      const body = await readJson(c.req.raw, invokeRequestSchema);

      return json<InvokePluginActionResponse>(
        await plugins.invokePluginAction({
          access: "ui",
          actionKey: param("actionKey"),
          actor: pluginActor(auth),
          input: body.input ?? {},
          orgId,
          pluginId: param("pluginId"),
          signal: c.req.raw.signal,
        })
      );
    }
  );

  route(
    "get",
    "/v1/plugins/{pluginId}/icon",
    "member",
    {
      errors: [403, 404],
      ok: ["Plugin icon image"],
      operationId: "getPluginIcon",
      query: z.object({ version: z.string() }),
      summary: "Serve the icon file of a plugin release",
    },
    async ({ c, param, plugins }) => {
      const icon = await plugins.readReleaseIcon(
        param("pluginId"),
        c.req.query("version") ?? ""
      );

      if (!icon) {
        throw new NakamaApiError("Not found", 404);
      }

      return iconResponse(icon);
    }
  );

  documentPluginRoute(app, "get", "/v1/plugins/ui/{orgId}/{pluginId}/{path}", {
    errors: [404],
    ok: ["Plugin UI document or asset"],
    operationId: "getPluginUiAsset",
    summary: "Serve a file from the enabled plugin UI directory",
  });
  app.get("/v1/plugins/ui/:orgId/:pluginId/*", (c) =>
    servePluginUi(c, options)
  );
  app.get("/v1/plugins/ui/:orgId/:pluginId", (c) => servePluginUi(c, options));
}

export function iconResponse(icon: {
  bytes: Uint8Array<ArrayBuffer>;
  mediaType: string;
}): Response {
  return new Response(icon.bytes, {
    headers: {
      "Cache-Control": "private, max-age=86400",
      // An image tag ignores this. An SVG opened as a page would run scripts,
      // so the browser downloads it instead.
      "Content-Disposition": "attachment",
      "Content-Type": icon.mediaType,
      "X-Content-Type-Options": "nosniff",
    },
  });
}

async function servePluginUi(
  c: Context<
    AppEnv,
    "/v1/plugins/ui/:orgId/:pluginId" | "/v1/plugins/ui/:orgId/:pluginId/*"
  >,
  options: ServerOptions
) {
  requireOrgMemberFromContext(c);
  const orgId = requireActiveOrgIdFromContext(c);
  const pathOrgId = decodeURIComponent(c.req.param("orgId"));

  if (pathOrgId !== orgId) {
    throw new NakamaApiError("Organization context conflict", 400);
  }

  const plugins = requirePluginService(options);
  const pluginId = decodeURIComponent(c.req.param("pluginId"));
  const assetPath = pluginUiAssetPath(c.req.path, orgId, pluginId);
  const asset = await plugins.resolveEnabledUiAsset(orgId, pluginId, assetPath);

  if (!asset) {
    throw new NakamaApiError("Not found", 404);
  }

  if (assetPath === "" && !c.req.path.endsWith("/")) {
    const url = new URL(c.req.url);

    return c.redirect(`${url.pathname}/${url.search}`, 302);
  }

  const file = Bun.file(asset.path);

  return new Response(file, {
    headers: { "Content-Type": contentTypeFor(asset.path, asset.isDocument) },
  });
}

function requirePluginService(options: ServerOptions): PluginService {
  if (!options.pluginService) {
    throw new NakamaApiError("Plugin service not configured", 500);
  }

  return options.pluginService;
}

function pluginActor(
  auth: ReturnType<typeof getRequestAuth>
): PluginExecutionActor {
  const role = auth.orgRole;

  if (role !== "admin" && role !== "member") {
    throw new NakamaApiError("Forbidden", 403);
  }

  return { id: auth.user.id, role };
}

function pluginUiAssetPath(
  requestPath: string,
  orgId: string,
  pluginId: string
): string {
  const prefix = `/v1/plugins/ui/${orgId}/${pluginId}`;

  if (requestPath === prefix || requestPath === `${prefix}/`) {
    return "";
  }

  if (!requestPath.startsWith(`${prefix}/`)) {
    return "";
  }

  try {
    return decodeURIComponent(requestPath.slice(prefix.length + 1));
  } catch {
    return requestPath.slice(prefix.length + 1);
  }
}

function contentTypeFor(filePath: string, isDocument: boolean): string {
  if (isDocument) {
    return "text/html; charset=utf-8";
  }

  const extension = filePath.split(".").pop()?.toLowerCase() ?? "";

  return UI_MIME_TYPES.get(extension) ?? "application/octet-stream";
}

const PLUGIN_ERROR_STATUS = new Map(
  Object.entries({
    action_failed: 422,
    archive_too_large: 413,
    busy: 429,
    digest_mismatch: 400,
    manifest_mismatch: 400,
    duplicate_entry: 400,
    expansion_limit: 413,
    forbidden: 403,
    insufficient_memory: 422,
    interrupted: 503,
    invalid_archive: 400,
    invalid_package: 400,
    invalid_entry: 400,
    invalid_input: 400,
    invalid_manifest: 400,
    missing_manifest: 400,
    missing_referenced_file: 400,
    not_found: 404,
    package_unavailable: 404,
    unknown_action: 404,
    unknown_hook: 404,
    unsafe_path: 400,
    unsupported_entry: 400,
  })
);

export function throwPluginHttpError<T>(error: T): never {
  if (error instanceof PluginHostError) {
    throw new NakamaApiError(
      // These carry a message written for the person who acted.
      error.code === "action_failed" || error.code === "insufficient_memory"
        ? error.message
        : error.code,
      PLUGIN_ERROR_STATUS.get(error.code) ?? 409
    );
  }

  throw error;
}
