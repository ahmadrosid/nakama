import { MAX_SESSION_PLAN_LENGTH, type ToolDefinition } from "@nakama/core";
import type { DatabaseAdapter } from "@nakama/db";
import { z } from "zod";

export const WRITE_PLAN_TOOL_NAME = "write_plan";

const WritePlanInputSchema = z.object({ plan: z.string() });

/** A Code chat's plan.md. A cognito chat has no row, so only the cache holds it. */
export class AgentPlanState {
  private readonly cache = new Map<string, string | null>();

  constructor(private readonly db: DatabaseAdapter) {}

  async get(sessionId: string): Promise<string | null> {
    if (this.cache.has(sessionId)) {
      return this.cache.get(sessionId) ?? null;
    }

    const plan = await this.db.getSessionPlan(sessionId);
    this.cache.set(sessionId, plan);

    return plan;
  }

  async write(sessionId: string, plan: string): Promise<string> {
    const trimmed = plan.trim();

    if (!trimmed) {
      throw new Error("The plan is empty.");
    }

    if (trimmed.length > MAX_SESSION_PLAN_LENGTH) {
      throw new Error(
        `A plan can have at most ${MAX_SESSION_PLAN_LENGTH} characters.`
      );
    }

    this.cache.set(sessionId, trimmed);
    await this.db.updateSessionPlan(sessionId, trimmed);

    return trimmed;
  }

  clearSession(sessionId: string): void {
    this.cache.delete(sessionId);
  }
}

export function createWritePlanTool(planState: AgentPlanState): ToolDefinition {
  return {
    description:
      "Write the plan for this chat as Markdown: a short goal, then numbered steps, each with the files it changes. It replaces the plan the user sees, so send the whole plan every time.",
    name: WRITE_PLAN_TOOL_NAME,
    parameters: {
      additionalProperties: false,
      properties: {
        plan: { description: "The whole plan as Markdown.", type: "string" },
      },
      required: ["plan"],
      type: "object",
    },
    async run(input, context) {
      if (!context.sessionId) {
        throw new Error("write_plan requires an active chat session.");
      }

      const parsed = WritePlanInputSchema.safeParse(input);

      if (!parsed.success) {
        throw new Error("plan is required.");
      }

      return {
        plan: await planState.write(context.sessionId, parsed.data.plan),
      };
    },
  };
}
