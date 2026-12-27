// SPDX-License-Identifier: Elastic-2.0
import { createRoute, z } from "@hono/zod-openapi";
import type { LicenseResponse } from "@nakama/core/contract";
import { errorResponses } from "../http/openapi";
import { requirePlatformAdminFromContext } from "../http/org-guards";
import { json, readJson } from "../http/shared";
import type { HonoApp } from "../http/types";
import { saveLicenseKey } from "./license-key";

const saveLicenseSchema = z
  .object({ key: z.string().trim().min(1).max(4096) })
  .openapi("SaveLicenseRequest");

const licenseResponseSchema = z
  .object({ customer: z.string(), expiresAt: z.string() })
  .openapi("LicenseResponse");

export function registerLicenseRoutes(app: HonoApp): void {
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "put",
      operationId: "saveLicense",
      path: "/v1/settings/license",
      request: {
        body: {
          content: { "application/json": { schema: saveLicenseSchema } },
          required: true,
        },
      },
      responses: {
        200: {
          content: { "application/json": { schema: licenseResponseSchema } },
          description: "License key saved",
        },
        ...errorResponses(400, 403, 500),
      },
      summary: "Save the enterprise license key",
      tags: ["Organizations"],
    })
  );

  app.put("/v1/settings/license", async (c) => {
    // One key covers the whole install, not one organization.
    requirePlatformAdminFromContext(c);
    const { key } = await readJson(c.req.raw, saveLicenseSchema);

    return json<LicenseResponse>(await saveLicenseKey(key));
  });
}
