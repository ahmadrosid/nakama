import { z } from "@hono/zod-openapi";
import {
  type CodeTerminal,
  type CodeTerminalsResponse,
  NakamaApiError,
} from "@nakama/core";
import type { ServerOptions } from "../context";
import {
  type requireActiveOrgIdFromContext,
  requireOrgAdminFromContext,
} from "../org-guards";
import { errorResponse, json, readJson } from "../shared";
import type { HonoApp } from "../types";
import { requireCodeSessionRoot } from "./code-sessions";

// The service clamps the size; out-of-range numbers are not an error.
const createCodeTerminalSchema = z.object({
  cols: z.number().int().optional(),
  /** One command to run in place of a plain shell. */
  command: z.string().trim().min(1).max(16_000).optional(),
  rows: z.number().int().optional(),
});

export function registerCodeTerminalRoutes(
  app: HonoApp,
  options: ServerOptions
): void {
  const { agent } = options;

  // A shell can do anything this computer's user can, so only admins get one.
  const requireTerminals = async (
    c: Parameters<typeof requireActiveOrgIdFromContext>[0]
  ) => {
    requireOrgAdminFromContext(c);

    const { root } = await requireCodeSessionRoot(agent, c);

    if (!options.codeTerminals) {
      throw new NakamaApiError("Not found", 404);
    }

    return {
      root,
      sessionId: c.req.param("sessionId") ?? "",
      terminals: options.codeTerminals,
    };
  };

  app.get("/v1/code/sessions/:sessionId/terminals", async (c) => {
    const { sessionId, terminals } = await requireTerminals(c);

    return json<CodeTerminalsResponse>({
      terminals: terminals.list(sessionId),
    });
  });

  app.post("/v1/code/sessions/:sessionId/terminals", async (c) => {
    const { root, sessionId, terminals } = await requireTerminals(c);
    const body = await readJson(c.req.raw, createCodeTerminalSchema);

    const terminal = terminals.create(sessionId, root, {
      cols: body.cols,
      rows: body.rows,
      run: body.command,
    });

    if (!terminal) {
      return errorResponse(
        "Close a terminal first. Up to 8 can run at once.",
        429
      );
    }

    return json<CodeTerminal>(terminal, 201);
  });

  app.delete(
    "/v1/code/sessions/:sessionId/terminals/:terminalId",
    async (c) => {
      const { sessionId, terminals } = await requireTerminals(c);

      if (!terminals.close(sessionId, c.req.param("terminalId"))) {
        return errorResponse("Terminal not found", 404);
      }

      return new Response(null, { status: 204 });
    }
  );

  app.get(
    "/v1/code/sessions/:sessionId/terminals/:terminalId/connect",
    async (c) => {
      const { sessionId, terminals } = await requireTerminals(c);

      return terminals.upgrade(
        c.req.raw,
        c.env?.server,
        sessionId,
        c.req.param("terminalId")
      );
    }
  );
}
