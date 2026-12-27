import {
  type GenerateChatInput,
  getSessionPlanSteps,
  NakamaApiError,
} from "@nakama/core";
import { z } from "zod";
import type { LiveSession, UpdateMapper } from "./acp-provider";
import { changeOption, optionAccepts } from "./acp-session-settings";

/** For an agent that submits its plan without a word: an empty reply runs the turn again. */
export const PLAN_READY_REPLY = "The plan is ready for your review.";

/** The heading that tells an agent's plan from a list of questions or notes. */
const PLAN_HEADING = /^# Plan\b/m;

/** A Code chat's plan mode, on the agent's own plan mode. */
export interface AcpPlanMode {
  /** The agent has no approval request, so its reply is the plan. */
  planIsReply: boolean;
  /** Read at the start of each turn. */
  read(): Promise<{
    approvedPromptId: string | null;
    plan: string | null;
    planMode: boolean;
  }>;
  save(plan: string): Promise<void>;
  /** The agent's settings in a plan turn, by option ID. */
  settings: Record<string, string>;
}

/** The plan turn that runs. */
export interface PlanTurn {
  failure?: Error;
  save(plan: string): Promise<void>;
  saved: boolean;
}

/**
 * Puts the agent in its own plan mode. Fails when the agent does not take a
 * setting, so a plan prompt never goes to an agent that can still edit.
 */
export async function enterPlanMode(
  live: LiveSession,
  settings: Record<string, string>
): Promise<void> {
  const before = Object.entries(settings).map(([id, value]) => {
    const option = live.configOptions.find((item) => item.id === id);

    if (
      option?.type !== "select" ||
      !option.options.some(optionAccepts(value))
    ) {
      throw new NakamaApiError("This agent does not have a plan mode.", 409);
    }

    return [id, option.currentValue] as const;
  });

  // All of them before the first change, so each one is locked from here on.
  for (const [id, value] of before) {
    if (!live.beforePlan.has(id)) {
      live.beforePlan.set(id, value);
    }
  }

  for (const [id, value] of Object.entries(settings)) {
    await changeOption(live, id, value);

    if (
      live.configOptions.find((item) => item.id === id)?.currentValue !== value
    ) {
      throw new NakamaApiError("The agent did not turn on plan mode.", 409);
    }
  }
}

export async function leavePlanMode(live: LiveSession): Promise<void> {
  for (const [id, value] of live.beforePlan) {
    await changeOption(live, id, value);
    live.beforePlan.delete(id);
  }
}

/** The saved plan, for an agent that restarted or whose plan the user edited. */
export function planContext(
  input: GenerateChatInput,
  state: Awaited<ReturnType<AcpPlanMode["read"]>> | undefined,
  planning: AcpPlanMode | undefined
): string {
  if (!state) {
    return "";
  }

  if (!planning) {
    const promptId = input.messages.findLast(
      (message) => message.role === "user"
    )?.promptId;

    return state.plan && promptId && promptId === state.approvedPromptId
      ? `The approved plan:\n\n${state.plan}`
      : "";
  }

  return [
    state.plan &&
      `The current plan. The user can edit it, so use this copy:\n\n${state.plan}`,
    planning.planIsReply &&
      "When the plan is ready, reply with the whole plan only: the heading `# Plan`, a short goal, then numbered steps. Use that heading in no other reply.",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export const planRequestSchema = z.object({
  kind: z.literal("switch_mode"),
  rawInput: z.object({ plan: z.string().trim().min(1) }),
});

export async function savePlan(
  turn: PlanTurn,
  mapper: UpdateMapper,
  toolCallId: string,
  plan: string
): Promise<void> {
  try {
    await turn.save(plan);
    turn.saved = true;
    turn.failure = undefined;
    mapper.addPlan(toolCallId, plan);
  } catch (error) {
    turn.failure = error instanceof Error ? error : new Error(String(error));
  }
}

/** Saves the reply from its plan heading on. A reply without one is a question or a note. */
export async function saveReplyPlan(
  turn: PlanTurn,
  mapper: UpdateMapper
): Promise<void> {
  const reply = mapper.finalText();
  const plan = reply.slice(PLAN_HEADING.exec(reply)?.index ?? reply.length);

  if (getSessionPlanSteps(plan).length > 0) {
    await savePlan(turn, mapper, `plan-${crypto.randomUUID()}`, plan.trim());
  }
}
