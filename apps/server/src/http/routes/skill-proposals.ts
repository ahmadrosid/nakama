import { createRoute, z } from "@hono/zod-openapi";
import { NakamaApiError } from "@nakama/core";
import type {
  ListSkillProposalsResponse,
  SkillProposalResponse,
} from "@nakama/core/contract";
import {
  type SkillProposalService,
  toSkillProposal,
} from "../../services/skill-proposal-service";
import type { ServerOptions } from "../context";
import { errorResponses } from "../openapi";
import {
  hasOrgPermission,
  requireOrgMemberFromContext,
  requireOrgPermissionFromContext,
  resolvePathOrgId,
} from "../org-guards";
import { json, parseOptionalQueryEnum } from "../shared";
import type { HonoApp } from "../types";

export function registerSkillProposalRoutes(
  app: HonoApp,
  options: ServerOptions
): void {
  const skillProposalService = options.skillProposalService;

  const orgIdParam = z.object({
    orgId: z.string().openapi({ param: { in: "path", name: "orgId" } }),
  });

  const listSkillProposalsResponseSchema = z
    .object({})
    .passthrough()
    .openapi("ListSkillProposalsResponse");

  const skillProposalResponseSchema = z
    .object({})
    .passthrough()
    .openapi("SkillProposalResponse");

  function requireService(): SkillProposalService {
    if (!skillProposalService) {
      throw new NakamaApiError("Skill proposal service not configured", 500);
    }

    return skillProposalService;
  }

  app.openAPIRegistry.registerPath(
    createRoute({
      method: "get",
      operationId: "listSkillProposals",
      path: "/v1/orgs/{orgId}/skill-proposals",
      request: {
        params: orgIdParam,
        query: z.object({
          profileId: z.string().optional(),
          sessionId: z.string().optional(),
          status: z.enum(["pending", "approved", "rejected"]).optional(),
        }),
      },
      responses: {
        200: {
          content: {
            "application/json": { schema: listSkillProposalsResponseSchema },
          },
          description: "Skill proposals",
        },
        ...errorResponses(403, 404, 500),
      },
      summary: "List skill proposals",
      tags: ["Organizations"],
    })
  );

  app.get("/v1/orgs/:orgId/skill-proposals", async (c) => {
    const auth = requireOrgMemberFromContext(c);
    const orgId = resolvePathOrgId(c, auth.activeOrgId ?? "");
    const service = requireService();

    const status = parseOptionalQueryEnum(c.req.query("status"), [
      "pending",
      "approved",
      "rejected",
    ]);

    const profileId = c.req.query("profileId");
    const sessionId = c.req.query("sessionId");

    const canReview =
      hasOrgPermission(auth, "skills.review") || auth.isPlatformAdmin;

    if (!(canReview || sessionId)) {
      throw new NakamaApiError("Forbidden", 403);
    }

    const result = await service.listProposals(orgId, {
      profileId: profileId || undefined,
      sessionId: sessionId || undefined,
      status,
    });

    return json<ListSkillProposalsResponse>({
      pendingCount: result.pendingCount,
      proposals: result.proposals.map(toSkillProposal),
    });
  });

  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      operationId: "approveSkillProposal",
      path: "/v1/orgs/{orgId}/skill-proposals/{proposalId}/approve",
      request: {
        params: orgIdParam.extend({
          proposalId: z
            .string()
            .openapi({ param: { in: "path", name: "proposalId" } }),
        }),
      },
      responses: {
        200: {
          content: {
            "application/json": { schema: skillProposalResponseSchema },
          },
          description: "Approved",
        },
        ...errorResponses(400, 403, 404, 500),
      },
      summary: "Approve a skill proposal",
      tags: ["Organizations"],
    })
  );

  app.post("/v1/orgs/:orgId/skill-proposals/:proposalId/approve", async (c) => {
    const auth = requireOrgPermissionFromContext(c, "skills.review");
    const orgId = resolvePathOrgId(c, auth.activeOrgId ?? "");
    const proposalId = decodeURIComponent(c.req.param("proposalId"));
    const service = requireService();

    const proposal = await service.approveProposal(
      orgId,
      proposalId,
      auth.user.id
    );

    return json<SkillProposalResponse>({ proposal: toSkillProposal(proposal) });
  });

  app.openAPIRegistry.registerPath(
    createRoute({
      method: "post",
      operationId: "rejectSkillProposal",
      path: "/v1/orgs/{orgId}/skill-proposals/{proposalId}/reject",
      request: {
        params: orgIdParam.extend({
          proposalId: z
            .string()
            .openapi({ param: { in: "path", name: "proposalId" } }),
        }),
      },
      responses: {
        200: {
          content: {
            "application/json": { schema: skillProposalResponseSchema },
          },
          description: "Rejected",
        },
        ...errorResponses(400, 403, 404, 500),
      },
      summary: "Reject a skill proposal",
      tags: ["Organizations"],
    })
  );

  app.post("/v1/orgs/:orgId/skill-proposals/:proposalId/reject", async (c) => {
    const auth = requireOrgPermissionFromContext(c, "skills.review");
    const orgId = resolvePathOrgId(c, auth.activeOrgId ?? "");
    const proposalId = decodeURIComponent(c.req.param("proposalId"));
    const service = requireService();

    const proposal = await service.rejectProposal(
      orgId,
      proposalId,
      auth.user.id
    );

    return json<SkillProposalResponse>({ proposal: toSkillProposal(proposal) });
  });
}
