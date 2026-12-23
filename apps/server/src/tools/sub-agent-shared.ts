import type { OrgRole, ToolContext } from "@nakama/core";
import type { AgentGroupMemoryChange } from "@nakama/core/agent-groups";

export const DEFAULT_SUB_AGENT_TIMEOUT_MS = 300_000;

export const MAX_SUB_AGENT_TIMEOUT_MS = 600_000;

const MAX_SUB_AGENT_OUTPUT_CHARS = 32_000;

const MAX_SUB_AGENT_SUMMARY_CHARS = 2000;

const TRUNCATION_MARKER = "\n...[truncated]";

export interface SubAgentRunInput {
  agentDepth: number;
  callerPlugin?: ToolContext["callerPlugin"];
  canReadOrganizationKnowledge?: ToolContext["canReadOrganizationKnowledge"];
  clientOrigin?: string;
  context?: string;
  onActivity?: (label: string) => void;
  /** Answer text as the model writes it. */
  onText?: (chunk: string) => void;
  orgId: string;
  orgRole?: OrgRole;
  profileId: string;
  sessionId?: string;
  task: string;
  timeoutMs?: number;
  userId?: string;
}

export interface GroupTurnRunInput extends Omit<
  SubAgentRunInput,
  "clientOrigin" | "sessionId"
> {
  /** A group memory write the turn saved, in order. */
  onGroupMemoryChange?: (change: AgentGroupMemoryChange) => void;
  /** The group's shared folder, which the member's file tools may also use. */
  sharedDir: string;
  /** Aborts the turn, as when the user presses Stop. */
  signal?: AbortSignal;
}

export interface SubAgentRunResult {
  error?: string;
  output: string;
  status: "success" | "fail" | "timeout";
  summary: string;
}

export function buildSubAgentResult(
  status: SubAgentRunResult["status"],
  text: string,
  error?: string
): SubAgentRunResult {
  const output = truncateField(text, MAX_SUB_AGENT_OUTPUT_CHARS);
  const summary = truncateField(text, MAX_SUB_AGENT_SUMMARY_CHARS);

  const result: SubAgentRunResult = {
    output,
    status,
    summary,
  };

  if (error) {
    result.error = error;
  }

  return result;
}

export function failSubAgentResult(error: string): SubAgentRunResult {
  return {
    error,
    output: "",
    status: "fail",
    summary: error,
  };
}

export function buildSubAgentPrompt(task: string, context?: string): string {
  const parts = [`# Task\n${task.trim()}`];

  if (context?.trim()) {
    parts.push(`# Context\n${context.trim()}`);
  }

  return parts.join("\n\n");
}

function truncateField(value: string, maxChars: number): string {
  if (value.length <= maxChars) {
    return value;
  }

  const keep = Math.max(0, maxChars - TRUNCATION_MARKER.length);

  return `${value.slice(0, keep)}${TRUNCATION_MARKER}`;
}
