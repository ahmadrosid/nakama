import { z } from "@hono/zod-openapi";
import type { TimezoneSettingsResponse } from "@nakama/core/contract";
import { mergeWorkspaceSettings } from "@nakama/db";
import type { ServerOptions } from "../context";
import { requirePlatformAdminFromContext } from "../org-guards";
import { getRequestAuth, json, readJson } from "../shared";
import type { HonoApp } from "../types";

const DEFAULT_POLL_INTERVAL_MINUTES = 5;

const MAX_POLL_INTERVAL_MINUTES = 24 * 60;

const MINUTE_MS = 60 * 1000;

/**
 * Settings that the automation worker reads for the whole install. It calls
 * with the local token and no org, so these go before the org middleware.
 */
export function registerWorkerSettingsReadRoutes(
  app: HonoApp,
  { agent, databaseAdapter }: ServerOptions
): void {
  app.get("/v1/settings/timezone", async (c) => {
    getRequestAuth(c);

    return json<TimezoneSettingsResponse>({
      timezone: await agent.getUserTimezone(),
    });
  });

  if (!databaseAdapter) {
    return;
  }

  app.get("/v1/settings/automation-worker", async (c) => {
    getRequestAuth(c);
    const settings = await databaseAdapter.getWorkspaceSettings();

    return json({
      pollIntervalMinutes: toPollIntervalMinutes(
        settings?.automationWorkerPollIntervalMs
      ),
    });
  });
}

export function registerAutomationWorkerSettingsRoutes(
  app: HonoApp,
  options: ServerOptions
): void {
  const databaseAdapter = options.databaseAdapter;

  if (!databaseAdapter) {
    return;
  }

  app.put("/v1/settings/automation-worker", async (c) => {
    requirePlatformAdminFromContext(c);

    const body = await readJson(
      c.req.raw,
      z
        .object({
          pollIntervalMinutes: z
            .number()
            .int()
            .min(1)
            .max(MAX_POLL_INTERVAL_MINUTES),
        })
        .strict()
    );

    const existing = await databaseAdapter.getWorkspaceSettings();
    const pollIntervalMinutes = body.pollIntervalMinutes;
    await databaseAdapter.upsertWorkspaceSettings(
      mergeWorkspaceSettings(existing, {
        automationWorkerPollIntervalMs: pollIntervalMinutes * MINUTE_MS,
        updatedAt: new Date().toISOString(),
      })
    );

    return json({ pollIntervalMinutes });
  });
}

function toPollIntervalMinutes(intervalMs: number | undefined): number {
  const minutes =
    (intervalMs ?? DEFAULT_POLL_INTERVAL_MINUTES * MINUTE_MS) / MINUTE_MS;

  return Number.isInteger(minutes) && minutes > 0
    ? minutes
    : DEFAULT_POLL_INTERVAL_MINUTES;
}
