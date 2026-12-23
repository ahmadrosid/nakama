import { z } from "@hono/zod-openapi";
import { NotificationWebhookService } from "../../services/notification-webhook-service";
import type { ServerOptions } from "../context";
import { readJson } from "../shared";
import type { HonoApp } from "../types";

const NOTIFY_WEBHOOK_MAX_BODY_BYTES = 256 * 1024;

export function registerNotificationWebhookRoutes(
  app: HonoApp,
  options: ServerOptions
): void {
  const databaseAdapter = options.databaseAdapter;

  const authService = options.authService;

  if (!(databaseAdapter && authService)) {
    return;
  }

  const notificationWebhookSchema = z.object({
    body: z.string(),
    level: z.enum(["info", "success", "warning", "error"]).optional(),
    title: z.string().optional(),
  });

  const service = new NotificationWebhookService(databaseAdapter, authService);

  // Public webhook: clients must send a unique Idempotency-Key per event.
  // Replays with the same key are rejected (409) after the first successful claim.
  app.post("/v1/notify/:destinationId", async (c) => {
    const body = await readJson(
      c.req.raw,
      notificationWebhookSchema,
      NOTIFY_WEBHOOK_MAX_BODY_BYTES
    );

    const apiKey = c.req.header("x-api-key")?.trim() ?? null;
    const idempotencyKey = c.req.header("idempotency-key")?.trim() ?? null;
    await service.deliver(
      c.req.param("destinationId"),
      apiKey,
      body,
      idempotencyKey
    );

    return new Response(null, { status: 204 });
  });
}
