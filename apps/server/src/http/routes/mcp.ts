import { createRoute, z } from "@hono/zod-openapi";
import type {
  ListMcpServersResponse,
  McpServerResponse,
  ProfileResponse,
  TestMcpServerResponse,
} from "@nakama/core";
import { NakamaApiError } from "@nakama/core";
import type { McpRegistrySearchResponse } from "@nakama/core/contract";
import {
  resolveCallbackBaseUrlFromRedirect,
  resolveComposioCallbackBaseUrl,
} from "../../services/composio-callback-url";
import {
  MCP_OAUTH_CLIENT_METADATA_PATH,
  MCP_OAUTH_SHARED_CALLBACK_PATH,
  mcpOAuthClientMetadataDocument,
  serverIdFromOAuthState,
} from "../../services/mcp-oauth";
import { searchMcpRegistry } from "../../services/mcp-registry";
import type { ServerOptions } from "../context";
import { errorResponses, errorSchema } from "../openapi";
import {
  requireActiveOrgIdFromContext,
  requirePlatformAdminFromContext,
} from "../org-guards";
import { errorResponse, json, oauthResultPage, readJson } from "../shared";
import type { HonoApp } from "../types";

/**
 * The OAuth provider redirects the operator's browser here, so this route is
 * public (see `isPublicRouteRequest`) and guarded by the single-use state it
 * carries. It has to be registered before the org-context middleware, which is
 * why it is not part of `registerMcpRoutes`.
 */
export function registerMcpOAuthRoutes(
  app: HonoApp,
  options: ServerOptions
): void {
  const { mcpService } = options;

  app.get(MCP_OAUTH_CLIENT_METADATA_PATH, (c) => {
    const document = mcpOAuthClientMetadataDocument(
      resolveCallbackBaseUrlFromRedirect(c.req.raw)
    );

    return document ? json(document) : errorResponse("Not found.", 404);
  });

  app.get(MCP_OAUTH_SHARED_CALLBACK_PATH, (c) =>
    finishMcpOAuth(
      mcpService,
      c.req.raw,
      serverIdFromOAuthState(c.req.query("state") ?? "")
    )
  );

  app.get("/v1/mcp/oauth/callback/:serverId", (c) =>
    finishMcpOAuth(
      mcpService,
      c.req.raw,
      decodeURIComponent(c.req.param("serverId"))
    )
  );
}

async function finishMcpOAuth(
  mcpService: ServerOptions["mcpService"],
  request: Request,
  serverId: string | undefined
): Promise<Response> {
  const query = new URL(request.url).searchParams;
  const state = query.get("state");
  const providerError = query.get("error_description") || query.get("error");

  if (providerError) {
    if (serverId && state) {
      await mcpService.abandonOAuth(serverId, state);
    }

    return mcpOAuthPage("Authorization failed", providerError, 400);
  }

  const code = query.get("code");

  if (!(serverId && code && state)) {
    return errorResponse("Missing OAuth code or state.", 400);
  }

  try {
    const { server } = await mcpService.completeOAuth(serverId, {
      callbackBaseUrl: resolveCallbackBaseUrlFromRedirect(request),
      code,
      state,
    });

    return mcpOAuthPage(
      `${server.name} connected`,
      `${server.toolCount} tool${server.toolCount === 1 ? "" : "s"} cached. You can close this tab.`
    );
  } catch (error) {
    return mcpOAuthPage(
      "Authorization failed",
      error instanceof Error ? error.message : String(error),
      error instanceof NakamaApiError ? error.status : 400
    );
  }
}

function mcpOAuthPage(title: string, detail: string, status = 200): Response {
  return oauthResultPage(
    title,
    detail,
    { href: "/system?tab=mcp", label: "Open MCP servers" },
    status
  );
}

export function registerMcpRoutes(app: HonoApp, options: ServerOptions): void {
  const { agent, mcpService } = options;

  const serverIdParam = z.object({
    serverId: z.string().openapi({ param: { in: "path", name: "serverId" } }),
  });

  const profileServerParams = z.object({
    profileId: z.string().openapi({ param: { in: "path", name: "profileId" } }),
    serverId: z.string().openapi({ param: { in: "path", name: "serverId" } }),
  });

  const profileIdParam = z.object({
    profileId: z.string().openapi({ param: { in: "path", name: "profileId" } }),
  });

  const listServersSchema = z
    .object({})
    .passthrough()
    .openapi("ListMcpServersResponse");

  const serverSchema = z.object({}).passthrough().openapi("McpServerResponse");

  const testServerSchema = z
    .object({})
    .passthrough()
    .openapi("TestMcpServerResponse");

  const transportSchema = z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.enum(["http", "stdio", "command"]))
    .transform((transport) =>
      transport === "command" ? ("stdio" as const) : transport
    );

  const configSchema = z.union([
    z
      .object({
        url: z.string(),
        headers: z.record(z.string(), z.string()).optional(),
      })
      .passthrough(),
    z
      .object({
        command: z.string(),
        args: z.array(z.string()).optional(),
        env: z.record(z.string(), z.string()).optional(),
      })
      .passthrough(),
  ]);

  const createServerSchema = z
    .object({
      config: configSchema,
      connect: z.boolean().optional(),
      enabled: z.boolean().optional(),
      name: z.string(),
      serverId: z.string().optional(),
      shareCaller: z.boolean().optional(),
      signIn: z.boolean().optional(),
      transport: transportSchema,
    })
    .passthrough()
    .openapi("CreateMcpServerRequest");

  const testServerRequestSchema = createServerSchema
    .omit({ name: true })
    .openapi("TestMcpServerRequest");

  const updateServerSchema = z
    .object({
      config: configSchema.optional(),
      enabled: z.boolean().optional(),
      name: z.string().optional(),
      shareCaller: z.boolean().optional(),
      transport: transportSchema.optional(),
    })
    .passthrough()
    .openapi("UpdateMcpServerRequest");

  const assignServerSchema = z
    .object({ serverId: z.string() })
    .passthrough()
    .openapi("AssignMcpServerRequest");

  const profileSchema = z.object({}).passthrough().openapi("ProfileResponse");

  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      operationId: "listMcpServers",
      path: "/v1/mcp/servers",
      responses: {
        200: {
          content: { "application/json": { schema: listServersSchema } },
          description: "MCP server list",
        },
      },
      summary: "List MCP servers",
      tags: ["MCP"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      operationId: "createMcpServer",
      path: "/v1/mcp/servers",
      request: {
        body: {
          content: { "application/json": { schema: createServerSchema } },
          required: true,
        },
      },
      responses: {
        201: {
          content: { "application/json": { schema: serverSchema } },
          description: "MCP server created",
        },
        ...errorResponses(500),
      },
      summary: "Create an MCP server",
      tags: ["MCP"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      operationId: "testMcpServer",
      path: "/v1/mcp/servers/test",
      request: {
        body: {
          content: { "application/json": { schema: testServerRequestSchema } },
          required: true,
        },
      },
      responses: {
        200: {
          content: { "application/json": { schema: testServerSchema } },
          description: "MCP test result",
        },
        ...errorResponses(500),
      },
      summary: "Test an MCP server connection",
      tags: ["MCP"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      operationId: "getMcpServer",
      path: "/v1/mcp/servers/{serverId}",
      request: { params: serverIdParam },
      responses: {
        200: {
          content: { "application/json": { schema: serverSchema } },
          description: "MCP server detail",
        },
        ...errorResponses(404, 500),
      },
      summary: "Get an MCP server",
      tags: ["MCP"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "patch",
      operationId: "updateMcpServer",
      path: "/v1/mcp/servers/{serverId}",
      request: {
        body: {
          content: { "application/json": { schema: updateServerSchema } },
          required: true,
        },
        params: serverIdParam,
      },
      responses: {
        200: {
          content: { "application/json": { schema: serverSchema } },
          description: "MCP server updated",
        },
        ...errorResponses(500),
      },
      summary: "Update an MCP server",
      tags: ["MCP"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "delete",
      operationId: "deleteMcpServer",
      path: "/v1/mcp/servers/{serverId}",
      request: {
        params: serverIdParam,
        query: z.object({ force: z.enum(["true", "false"]).optional() }),
      },
      responses: {
        204: { description: "MCP server deleted" },
        409: {
          content: { "application/json": { schema: errorSchema } },
          description: "MCP server in use by profiles",
        },
        ...errorResponses(500),
      },
      summary: "Delete an MCP server",
      tags: ["MCP"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      operationId: "connectMcpServer",
      path: "/v1/mcp/servers/{serverId}/connect",
      request: { params: serverIdParam },
      responses: {
        200: {
          content: { "application/json": { schema: serverSchema } },
          description: "MCP server connected",
        },
        ...errorResponses(500),
      },
      summary: "Connect an MCP server",
      tags: ["MCP"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      operationId: "syncMcpServer",
      path: "/v1/mcp/servers/{serverId}/sync",
      request: { params: serverIdParam },
      responses: {
        200: {
          content: { "application/json": { schema: serverSchema } },
          description: "MCP server synced",
        },
        ...errorResponses(500),
      },
      summary: "Sync tools from an MCP server",
      tags: ["MCP"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      operationId: "assignMcpServerToProfile",
      path: "/v1/profiles/{profileId}/mcp-servers",
      request: {
        body: {
          content: { "application/json": { schema: assignServerSchema } },
          required: true,
        },
        params: profileIdParam,
      },
      responses: {
        200: {
          content: { "application/json": { schema: profileSchema } },
          description: "MCP server assigned",
        },
        ...errorResponses(500),
      },
      summary: "Assign an MCP server to a profile",
      tags: ["Profiles", "MCP"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "delete",
      operationId: "unassignMcpServerFromProfile",
      path: "/v1/profiles/{profileId}/mcp-servers/{serverId}",
      request: { params: profileServerParams },
      responses: {
        200: {
          content: { "application/json": { schema: profileSchema } },
          description: "MCP server unassigned",
        },
        ...errorResponses(500),
      },
      summary: "Unassign an MCP server from a profile",
      tags: ["Profiles", "MCP"],
    })
  );

  const registrySearchSchema = z
    .object({})
    .passthrough()
    .openapi("McpRegistrySearchResponse");

  const registrySearchQuery = z.object({
    search: z
      .string()
      .optional()
      .openapi({
        description: "Search query for MCP servers",
        example: "github",
        param: { in: "query", name: "search" },
      }),
  });

  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      operationId: "searchMcpRegistry",
      path: "/v1/mcp/registry",
      request: {
        query: registrySearchQuery,
      },
      responses: {
        200: {
          content: { "application/json": { schema: registrySearchSchema } },
          description: "Matching MCP servers from official registry",
        },
        502: {
          content: { "application/json": { schema: errorSchema } },
          description: "Registry unavailable",
        },
      },
      summary: "Search official MCP registry",
      tags: ["MCP"],
    })
  );

  app.get("/v1/mcp/registry", async (c) => {
    requirePlatformAdminFromContext(c);

    return json<McpRegistrySearchResponse>(
      await searchMcpRegistry(c.req.query("search") ?? "")
    );
  });

  app.get("/v1/mcp/servers", async (c) => {
    requirePlatformAdminFromContext(c);

    return json<ListMcpServersResponse>(await mcpService.listServers());
  });

  app.post("/v1/mcp/servers", async (c) => {
    requirePlatformAdminFromContext(c);
    const body = await readJson(c.req.raw, createServerSchema);

    return json<McpServerResponse>(
      await mcpService.createServer(body, {
        callbackBaseUrl: resolveComposioCallbackBaseUrl({ request: c.req.raw }),
      }),
      201
    );
  });

  app.post("/v1/mcp/servers/test", async (c) => {
    requirePlatformAdminFromContext(c);
    const body = await readJson(c.req.raw, testServerRequestSchema);

    return json<TestMcpServerResponse>(
      await mcpService.testServer(body.transport, body.config, body.serverId)
    );
  });

  app.post("/v1/mcp/servers/:serverId/connect", async (c) => {
    requirePlatformAdminFromContext(c);

    return json<McpServerResponse>(
      await mcpService.connectServer(
        decodeURIComponent(c.req.param("serverId")),
        {
          callbackBaseUrl: resolveComposioCallbackBaseUrl({
            request: c.req.raw,
          }),
        }
      )
    );
  });

  app.post("/v1/mcp/servers/:serverId/sync", async (c) => {
    requirePlatformAdminFromContext(c);

    return json<McpServerResponse>(
      await mcpService.syncServer(decodeURIComponent(c.req.param("serverId")), {
        callbackBaseUrl: resolveComposioCallbackBaseUrl({ request: c.req.raw }),
      })
    );
  });

  app.get("/v1/mcp/servers/:serverId", async (c) => {
    requirePlatformAdminFromContext(c);

    return json<McpServerResponse>(
      await mcpService.getServer(decodeURIComponent(c.req.param("serverId")))
    );
  });

  app.patch("/v1/mcp/servers/:serverId", async (c) => {
    requirePlatformAdminFromContext(c);
    const body = await readJson(c.req.raw, updateServerSchema);

    return json<McpServerResponse>(
      await mcpService.updateServer(
        decodeURIComponent(c.req.param("serverId")),
        body
      )
    );
  });

  app.delete("/v1/mcp/servers/:serverId", async (c) => {
    requirePlatformAdminFromContext(c);
    await mcpService.deleteServer(
      decodeURIComponent(c.req.param("serverId")),
      c.req.query("force") === "true"
    );

    return new Response(null, { status: 204 });
  });

  app.post("/v1/profiles/:profileId/mcp-servers", async (c) => {
    const auth = requirePlatformAdminFromContext(c);
    const orgId = requireActiveOrgIdFromContext(c);
    const body = await readJson(c.req.raw, assignServerSchema);

    return json<ProfileResponse>(
      await agent.profiles.assignMcpServer(
        orgId,
        decodeURIComponent(c.req.param("profileId")),
        body,
        { actorUserId: auth.user.id, source: "dashboard" }
      )
    );
  });

  app.delete("/v1/profiles/:profileId/mcp-servers/:serverId", async (c) => {
    const auth = requirePlatformAdminFromContext(c);
    const orgId = requireActiveOrgIdFromContext(c);

    return json<ProfileResponse>(
      await agent.profiles.unassignMcpServer(
        orgId,
        decodeURIComponent(c.req.param("profileId")),
        decodeURIComponent(c.req.param("serverId")),
        { actorUserId: auth.user.id, source: "dashboard" }
      )
    );
  });
}
