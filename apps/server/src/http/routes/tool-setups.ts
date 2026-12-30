import { createRoute, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import {
  approveToolSetup,
  loadToolSetup,
  rejectToolSetup,
} from "../../services/custom-tool-shared";
import type { ServerOptions } from "../context";
import {
  requireActiveOrgIdFromContext,
  requireOrgPermissionFromContext,
} from "../org-guards";
import { json, readJson } from "../shared";
import type { AppEnv, HonoApp } from "../types";

export const requireIntegrations = (c: Context<AppEnv>) =>
  requireOrgPermissionFromContext(c, "integrations.manage", {
    allowPlatformAdmin: true,
  });

export function registerToolSetupRoutes(
  app: HonoApp,
  options: ServerOptions
): void {
  const { agent } = options;

  const setupInputSchema = z
    .object({
      profileId: z.string().trim().min(1).max(256).optional(),
      apiKey: z
        .string()
        .trim()
        .min(1)
        .max(8192)
        .regex(/^[^\r\n\0]+$/)
        .optional(),
    })
    .strict();

  const setupParams = z.object({ setupId: z.string().uuid() });

  for (const method of ["get", "post", "delete"] as const) {
    app.openAPIRegistry.registerPath(
      createRoute({
        method,
        path: "/v1/tool-setups/{setupId}",
        request: {
          params: setupParams,
          body:
            method === "post"
              ? {
                  required: true,
                  content: {
                    "application/json": { schema: setupInputSchema },
                  },
                }
              : undefined,
        },
        responses: {
          200: {
            description:
              "Tool setup plan and status; never includes credentials",
            content: {
              "application/json": { schema: z.object({}).passthrough() },
            },
          },
        },
        tags: ["Tools"],
      })
    );
  }

  app.get("/v1/tool-setups/:setupId", async (c) => {
    requireIntegrations(c);

    return json(
      await loadToolSetup(
        requireActiveOrgIdFromContext(c),
        c.req.param("setupId")
      )
    );
  });
  app.post("/v1/tool-setups/:setupId", async (c) => {
    requireIntegrations(c);
    const orgId = requireActiveOrgIdFromContext(c);

    const body = setupInputSchema.safeParse(
      await readJson(c.req.raw, z.unknown())
    );

    if (!body.success) {
      return json({ error: "Invalid setup input" }, 400);
    }

    // Validate the target within this organization before saving any credential.
    if (body.data.profileId) {
      await agent.profiles.getProfile(orgId, body.data.profileId);
    }

    return json(
      await approveToolSetup(orgId, c.req.param("setupId"), body.data)
    );
  });
  app.delete("/v1/tool-setups/:setupId", async (c) => {
    requireIntegrations(c);

    return json(
      await rejectToolSetup(
        requireActiveOrgIdFromContext(c),
        c.req.param("setupId")
      )
    );
  });
}
