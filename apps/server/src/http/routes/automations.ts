import { createRoute, z } from "@hono/zod-openapi";
import type {
  AutomationResponse,
  DraftAutomationResponse,
  GetAutomationRunResponse,
  ListAutomationRunsResponse,
  ListAutomationsResponse,
  MarkAutomationRunsReadResponse,
  RunAutomationResponse,
} from "@nakama/core";
import { AGENT_CHANNELS, type StoredAutomation } from "@nakama/core";
import type { ServerOptions } from "../context";
import {
  requireActiveOrgIdFromContext,
  requireOrgMemberFromContext,
} from "../org-guards";
import {
  errorResponse,
  getRequestAuth,
  json,
  parseChannel,
  readJson,
} from "../shared";
import type { HonoApp } from "../types";
import { registerAutomationWebhookRoutes } from "./automation-webhooks";

export function registerAutomationRoutes(
  app: HonoApp,
  options: ServerOptions
): void {
  const { agent, automationService, databaseAdapter } = options;

  async function maskDepartedRunAs(
    automation: StoredAutomation,
    orgId: string
  ): Promise<StoredAutomation> {
    if (!automation.runAsUserId) {
      return automation;
    }

    const member = databaseAdapter
      ? await databaseAdapter.getOrgMember(orgId, automation.runAsUserId)
      : null;

    return member ? automation : { ...automation, runAsUserId: null };
  }

  const errorSchema = z
    .object({ error: z.string() })
    .openapi("ApiErrorResponse");

  const automationIdParam = z.object({
    automationId: z
      .string()
      .openapi({ param: { in: "path", name: "automationId" } }),
  });

  const draftAutomationSchema = z
    .object({ channel: z.enum(AGENT_CHANNELS), prompt: z.string() })
    .passthrough()
    .openapi("DraftAutomationRequest");

  const draftAutomationResponseSchema = z
    .object({})
    .passthrough()
    .openapi("DraftAutomationResponse");

  const listAutomationsSchema = z
    .object({})
    .passthrough()
    .openapi("ListAutomationsResponse");

  const toolLimitSchema = z.object({
    composioToolkits: z.array(z.string()),
    mcpServerIds: z.array(z.string()),
    toolIds: z.array(z.string()),
  });

  const createAutomationSchema = z
    .object({
      delivery: z
        .object({
          channel: z.enum(["telegram", "whatsapp", "email", "discord"]),
          channelId: z.string().optional(),
          chatId: z.number().optional(),
          notifyOn: z.enum(["success", "failure", "both"]).optional(),
          to: z.string().optional(),
        })
        .optional(),
      description: z.string(),
      enabled: z.boolean().optional(),
      name: z.string(),
      profileId: z.string().optional(),
      prompt: z.string(),
      toolLimit: toolLimitSchema.optional(),
      trigger: z.discriminatedUnion("type", [
        z.object({ type: z.literal("manual") }),
        z.object({
          cron: z.string(),
          timezone: z.string().optional(),
          type: z.literal("schedule"),
        }),
        z.object({
          at: z.string(),
          timezone: z.string().optional(),
          type: z.literal("runAt"),
        }),
        z.object({ type: z.literal("webhook") }),
      ]),
    })
    .passthrough()
    .openapi("CreateAutomationRequest");

  const automationSchema = z
    .object({})
    .passthrough()
    .openapi("AutomationResponse");

  const updateAutomationSchema = z
    .object({
      delivery: z
        .object({
          channel: z.enum(["telegram", "whatsapp", "email", "discord"]),
          channelId: z.string().optional(),
          chatId: z.number().optional(),
          notifyOn: z.enum(["success", "failure", "both"]).optional(),
          to: z.string().optional(),
        })
        .nullable()
        .optional(),
      description: z.string().optional(),
      enabled: z.boolean().optional(),
      name: z.string().optional(),
      profileId: z.string().optional(),
      prompt: z.string().optional(),
      runAsMe: z.boolean().optional(),
      toolLimit: toolLimitSchema.nullable().optional(),
      trigger: z
        .discriminatedUnion("type", [
          z.object({ type: z.literal("manual") }),
          z.object({
            cron: z.string(),
            timezone: z.string().optional(),
            type: z.literal("schedule"),
          }),
          z.object({
            at: z.string(),
            timezone: z.string().optional(),
            type: z.literal("runAt"),
          }),
          z.object({ type: z.literal("webhook") }),
        ])
        .optional(),
      version: z.number().optional(),
    })
    .passthrough()
    .openapi("UpdateAutomationRequest");

  const runAutomationSchema = z
    .object({})
    .passthrough()
    .openapi("RunAutomationResponse");

  const listAutomationRunsSchema = z
    .object({})
    .passthrough()
    .openapi("ListAutomationRunsResponse");

  const getAutomationRunSchema = z
    .object({})
    .passthrough()
    .openapi("GetAutomationRunResponse");

  const markAutomationRunsReadSchema = z
    .object({})
    .passthrough()
    .openapi("MarkAutomationRunsReadResponse");

  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      operationId: "draftAutomation",
      path: "/v1/automations/draft",
      request: {
        body: {
          content: { "application/json": { schema: draftAutomationSchema } },
          required: true,
        },
      },
      responses: {
        200: {
          content: {
            "application/json": { schema: draftAutomationResponseSchema },
          },
          description: "Automation draft",
        },
        500: {
          content: { "application/json": { schema: errorSchema } },
          description: "Error",
        },
      },
      summary: "Draft an automation from a prompt",
      tags: ["Automations"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      operationId: "listAutomations",
      path: "/v1/automations",
      responses: {
        200: {
          content: { "application/json": { schema: listAutomationsSchema } },
          description: "Saved automations",
        },
        500: {
          content: { "application/json": { schema: errorSchema } },
          description: "Error",
        },
      },
      summary: "List saved automations",
      tags: ["Automations"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      operationId: "createAutomation",
      path: "/v1/automations",
      request: {
        body: {
          content: { "application/json": { schema: createAutomationSchema } },
          required: true,
        },
      },
      responses: {
        201: {
          content: { "application/json": { schema: automationSchema } },
          description: "Automation created",
        },
        500: {
          content: { "application/json": { schema: errorSchema } },
          description: "Error",
        },
      },
      summary: "Create a saved automation",
      tags: ["Automations"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      operationId: "getAutomation",
      path: "/v1/automations/{automationId}",
      request: { params: automationIdParam },
      responses: {
        200: {
          content: { "application/json": { schema: automationSchema } },
          description: "Automation",
        },
        404: {
          content: { "application/json": { schema: errorSchema } },
          description: "Error",
        },
        500: {
          content: { "application/json": { schema: errorSchema } },
          description: "Error",
        },
      },
      summary: "Get a saved automation",
      tags: ["Automations"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "put",
      operationId: "updateAutomation",
      path: "/v1/automations/{automationId}",
      request: {
        body: {
          content: { "application/json": { schema: updateAutomationSchema } },
          required: true,
        },
        params: automationIdParam,
      },
      responses: {
        200: {
          content: { "application/json": { schema: automationSchema } },
          description: "Automation updated",
        },
        404: {
          content: { "application/json": { schema: errorSchema } },
          description: "Error",
        },
        500: {
          content: { "application/json": { schema: errorSchema } },
          description: "Error",
        },
      },
      summary: "Update a saved automation",
      tags: ["Automations"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "delete",
      operationId: "deleteAutomation",
      path: "/v1/automations/{automationId}",
      request: { params: automationIdParam },
      responses: {
        204: { description: "Automation deleted" },
        404: {
          content: { "application/json": { schema: errorSchema } },
          description: "Error",
        },
        500: {
          content: { "application/json": { schema: errorSchema } },
          description: "Error",
        },
      },
      summary: "Delete a saved automation",
      tags: ["Automations"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      operationId: "runAutomation",
      path: "/v1/automations/{automationId}/run",
      request: { params: automationIdParam },
      responses: {
        200: {
          content: { "application/json": { schema: runAutomationSchema } },
          description: "Automation run",
        },
        404: {
          content: { "application/json": { schema: errorSchema } },
          description: "Error",
        },
        409: {
          content: { "application/json": { schema: errorSchema } },
          description: "Error",
        },
        500: {
          content: { "application/json": { schema: errorSchema } },
          description: "Error",
        },
      },
      summary: "Run an automation now",
      tags: ["Automations"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      operationId: "listAutomationRuns",
      path: "/v1/automations/{automationId}/runs",
      request: { params: automationIdParam },
      responses: {
        200: {
          content: { "application/json": { schema: listAutomationRunsSchema } },
          description: "Automation runs",
        },
        404: {
          content: { "application/json": { schema: errorSchema } },
          description: "Error",
        },
        500: {
          content: { "application/json": { schema: errorSchema } },
          description: "Error",
        },
      },
      summary: "List automation run history",
      tags: ["Automations"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      operationId: "getAutomationRun",
      path: "/v1/automations/{automationId}/runs/{runId}",
      request: {
        params: automationIdParam.extend({
          runId: z.string().openapi({ param: { in: "path", name: "runId" } }),
        }),
      },
      responses: {
        200: {
          content: { "application/json": { schema: getAutomationRunSchema } },
          description: "Automation run with its transcript",
        },
        404: {
          content: { "application/json": { schema: errorSchema } },
          description: "Error",
        },
        500: {
          content: { "application/json": { schema: errorSchema } },
          description: "Error",
        },
      },
      summary: "Get one automation run",
      tags: ["Automations"],
    })
  );
  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      operationId: "markAutomationRunsRead",
      path: "/v1/automations/{automationId}/runs/mark-read",
      request: { params: automationIdParam },
      responses: {
        200: {
          content: {
            "application/json": { schema: markAutomationRunsReadSchema },
          },
          description: "Automation runs marked read",
        },
        404: {
          content: { "application/json": { schema: errorSchema } },
          description: "Error",
        },
        500: {
          content: { "application/json": { schema: errorSchema } },
          description: "Error",
        },
      },
      summary: "Mark automation runs as read for the current user",
      tags: ["Automations"],
    })
  );

  app.post("/v1/automations/draft", async (c) => {
    requireOrgMemberFromContext(c);
    const body = await readJson(c.req.raw, draftAutomationSchema);

    const automation = await agent.draftAutomation(
      body.prompt,
      parseChannel(body.channel),
      getRequestAuth(c).activeOrgId ?? null
    );

    return json<DraftAutomationResponse>({ automation });
  });

  app.get("/v1/automations", async (c) => {
    const orgId = requireActiveOrgIdFromContext(c);
    const auth = getRequestAuth(c);
    const result = await automationService.listForOrg(orgId, auth.user.id);

    return json<ListAutomationsResponse>(result);
  });

  app.post("/v1/automations", async (c) => {
    const auth = requireOrgMemberFromContext(c);
    const orgId = requireActiveOrgIdFromContext(c);
    const body = await readJson(c.req.raw, createAutomationSchema);

    const automation = await automationService.create(
      orgId,
      body,
      body.profileId,
      {
        isPlatformAdmin: auth.isPlatformAdmin,
        orgRole: auth.orgRole,
        userId: auth.user.id,
      }
    );

    return json<AutomationResponse>({ automation }, 201);
  });

  app.get("/v1/automations/:automationId", async (c) => {
    const orgId = requireActiveOrgIdFromContext(c);

    const automation = await automationService.get(
      decodeURIComponent(c.req.param("automationId")),
      orgId
    );

    if (!automation) {
      return errorResponse("Automation not found", 404);
    }

    return json<AutomationResponse>({
      automation: await maskDepartedRunAs(automation, orgId),
    });
  });

  app.put("/v1/automations/:automationId", async (c) => {
    const auth = requireOrgMemberFromContext(c);
    const orgId = requireActiveOrgIdFromContext(c);
    const automationId = decodeURIComponent(c.req.param("automationId"));
    const body = await readJson(c.req.raw, updateAutomationSchema);

    try {
      const automation = await automationService.update(
        automationId,
        orgId,
        body,
        {
          isPlatformAdmin: auth.isPlatformAdmin,
          orgRole: auth.orgRole,
          userId: auth.user.id,
        }
      );

      return json<AutomationResponse>({
        automation: await maskDepartedRunAs(automation, orgId),
      });
    } catch (error) {
      if (error instanceof Error) {
        if (error.message === "Automation not found.") {
          return errorResponse(error.message, 404);
        }

        const badRequestMessages = new Set([
          "Profile not found.",
          "Profile id is required.",
          "No default profile exists for this organization.",
        ]);

        if (
          badRequestMessages.has(error.message) ||
          /^(Telegram|WhatsApp|Discord|Email) is not/.test(error.message) ||
          error.message.includes("delivery")
        ) {
          return errorResponse(error.message, 400);
        }
      }

      throw error;
    }
  });

  app.delete("/v1/automations/:automationId", async (c) => {
    requireOrgMemberFromContext(c);
    const orgId = requireActiveOrgIdFromContext(c);

    const deleted = await automationService.delete(
      decodeURIComponent(c.req.param("automationId")),
      orgId
    );

    if (!deleted) {
      return errorResponse("Automation not found", 404);
    }

    return new Response(null, { status: 204 });
  });

  app.post("/v1/automations/:automationId/run", async (c) => {
    requireOrgMemberFromContext(c);
    const orgId = requireActiveOrgIdFromContext(c);
    const auth = getRequestAuth(c);
    const automationId = decodeURIComponent(c.req.param("automationId"));
    const automation = await automationService.get(automationId, orgId);

    if (!automation) {
      return errorResponse("Automation not found", 404);
    }

    await automationService.assertCanAutomateMailbox(automation.profileId, {
      isPlatformAdmin: auth.isPlatformAdmin,
      orgRole: auth.orgRole,
    });

    const result = await agent.runAutomation(automationId);

    if (result.skipped) {
      return errorResponse(result.error ?? "Automation run skipped.", 409);
    }

    const runs = await automationService.listRuns(
      automationId,
      orgId,
      1,
      auth.user.id
    );

    const run = runs[0];

    if (!run) {
      return errorResponse("Automation run record not found.", 500);
    }

    // The list leaves out a finished transcript. This reply keeps it.
    const saved = await automationService.getRun(automationId, orgId, run.id);

    return json<RunAutomationResponse>({
      run: { ...run, progress: saved?.progress },
    });
  });

  app.get("/v1/automations/:automationId/runs", async (c) => {
    const orgId = requireActiveOrgIdFromContext(c);
    const auth = getRequestAuth(c);
    const automationId = decodeURIComponent(c.req.param("automationId"));
    const automation = await automationService.get(automationId, orgId);

    if (!automation) {
      return errorResponse("Automation not found.", 404);
    }

    await automationService.assertCanAutomateMailbox(automation.profileId, {
      isPlatformAdmin: auth.isPlatformAdmin,
      orgRole: auth.orgRole,
    });

    try {
      const runs = await automationService.listRuns(
        automationId,
        orgId,
        20,
        auth.user.id
      );

      return json<ListAutomationRunsResponse>({ runs });
    } catch (error) {
      if (error instanceof Error && error.message === "Automation not found.") {
        return errorResponse(error.message, 404);
      }

      throw error;
    }
  });

  app.get("/v1/automations/:automationId/runs/:runId", async (c) => {
    const orgId = requireActiveOrgIdFromContext(c);
    const auth = getRequestAuth(c);
    const automationId = decodeURIComponent(c.req.param("automationId"));
    const runId = decodeURIComponent(c.req.param("runId"));
    const automation = await automationService.get(automationId, orgId);

    if (!automation) {
      return errorResponse("Automation not found.", 404);
    }

    await automationService.assertCanAutomateMailbox(automation.profileId, {
      isPlatformAdmin: auth.isPlatformAdmin,
      orgRole: auth.orgRole,
    });

    const run = await automationService.getRun(automationId, orgId, runId);

    if (!run) {
      return errorResponse("Automation run not found.", 404);
    }

    return json<GetAutomationRunResponse>({ run });
  });

  app.post("/v1/automations/:automationId/runs/mark-read", async (c) => {
    const orgId = requireActiveOrgIdFromContext(c);
    const auth = getRequestAuth(c);
    const automationId = decodeURIComponent(c.req.param("automationId"));

    try {
      const result = await automationService.markRunsRead(
        automationId,
        orgId,
        auth.user.id
      );

      return json<MarkAutomationRunsReadResponse>(result);
    } catch (error) {
      if (error instanceof Error && error.message === "Automation not found.") {
        return errorResponse(error.message, 404);
      }

      throw error;
    }
  });

  registerAutomationWebhookRoutes(app, options, {
    automationIdParam,
    errorSchema,
  });
}
