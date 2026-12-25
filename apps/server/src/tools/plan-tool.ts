import { MAX_SESSION_PLAN_LENGTH, type ToolDefinition } from "@nakama/core";
import type { DatabaseAdapter } from "@nakama/db";
import { z } from "zod";

export const WRITE_PLAN_TOOL_NAME = "write_plan";

const WritePlanInputSchema = z.object({ plan: z.string() });

/** Plans kept in memory; at up to 32,000 characters each, about 6 MB at most. */
const MAX_CACHED_PLANS = 200;

/** A Code chat's plan.md. Code chats are never cognito, so an evicted plan reads back from its row. */
export class AgentPlanState {
  // Insertion order is use order, so the first key is the oldest.
  private readonly cache = new Map<string, string | null>();

  constructor(
    private readonly db: Pick<
      DatabaseAdapter,
      "getSessionPlan" | "updateSessionPlan"
    >
  ) {}

  async get(sessionId: string): Promise<string | null> {
    if (this.cache.has(sessionId)) {
      const plan = this.cache.get(sessionId) ?? null;
      this.remember(sessionId, plan);

      return plan;
    }

    const plan = await this.db.getSessionPlan(sessionId);
    this.remember(sessionId, plan);

    return plan;
  }

  /** Null when the chat has no row, so nothing was saved. */
  async write(sessionId: string, plan: string): Promise<string | null> {
    const trimmed = plan.trim();

    if (!trimmed) {
      throw new Error("The plan is empty.");
    }

    if (trimmed.length > MAX_SESSION_PLAN_LENGTH) {
      throw new Error(
        `A plan can have at most ${MAX_SESSION_PLAN_LENGTH} characters.`
      );
    }

    // Cache only what the row holds, so a failed write never reads as saved.
    if (!(await this.db.updateSessionPlan(sessionId, trimmed))) {
      return null;
    }

    this.remember(sessionId, trimmed);

    return trimmed;
  }

  clearSession(sessionId: string): void {
    this.cache.delete(sessionId);
  }

  private remember(sessionId: string, plan: string | null): void {
    this.cache.delete(sessionId);
    this.cache.set(sessionId, plan);

    for (const oldest of this.cache.keys()) {
      if (this.cache.size <= MAX_CACHED_PLANS) {
        break;
      }

      this.cache.delete(oldest);
    }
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

      if (!context.planMode) {
        throw new Error("Plan mode is required to write a plan.");
      }

      context.signal?.throwIfAborted();
      const parsed = WritePlanInputSchema.safeParse(input);

      if (!parsed.success) {
        throw new Error("plan is required.");
      }

      const plan = await planState.write(context.sessionId, parsed.data.plan);

      if (plan === null) {
        throw new Error("The plan was not saved: this chat no longer exists.");
      }

      return { plan };
    },
  };
}
