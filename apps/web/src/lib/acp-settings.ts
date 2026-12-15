import type {
  AcpAgentConfig,
  AcpAgentPresetSummary,
  AcpSessionSetting,
  ProviderModelOption,
} from "@nakama/core/contract";

/** A stable empty list, so hooks that depend on the presets do not re-run every render. */
export const NO_ACP_AGENT_PRESETS: AcpAgentPresetSummary[] = [];

/**
 * The preset a saved agent came from. Null for the built-in chat, and for a
 * custom command that is not one of the presets.
 */
export function presetIdForAgent(
  agent: AcpAgentConfig | null | undefined,
  presets: AcpAgentPresetSummary[]
): string | null {
  if (!agent) {
    return null;
  }

  const match = presets.find(
    (preset) =>
      preset.agent.command === agent.command &&
      preset.agent.args.join("\u0000") === agent.args.join("\u0000")
  );

  return match?.id ?? null;
}

export function acpAgentSettingsKey(
  agent: AcpAgentConfig | null | undefined
): string {
  return agent ? `${agent.command}\u0000${agent.args.join("\u0000")}` : "";
}

/** Provider id for models an ACP agent reports. Never a real provider instance. */
export const ACP_PROVIDER_ID = "acp";

/** Group headings for the ACP agents Nakama ships; the model logo reads them too. */
export const ACP_AGENT_LABELS = {
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
} as const;

// Matches the agent's command and args, as `acpAgentSettingsKey` joins them.
const ACP_AGENT_PATTERNS: Array<[RegExp, string]> = [
  [/claude-(agent|code)-acp/, ACP_AGENT_LABELS.claude],
  [/codex-acp/, ACP_AGENT_LABELS.codex],
  [/(^|[\\/])opencode(\u0000|$)/, ACP_AGENT_LABELS.opencode],
];

function acpProviderLabel(agentKey: string): string {
  return (
    ACP_AGENT_PATTERNS.find(([pattern]) => pattern.test(agentKey))?.[1] ??
    "ACP agent"
  );
}

/**
 * Shows the agent's model list as one provider group, so the composer's model
 * picker works the same for ACP chats as for other chats.
 */
export function acpModelGroups(
  model: AcpSessionSetting | undefined,
  agentKey: string
): Array<{
  providerId: string;
  providerLabel: string;
  models: ProviderModelOption[];
}> {
  if (!model) {
    return [];
  }

  const providerLabel = acpProviderLabel(agentKey);

  return [
    {
      models: model.options.map((option) => ({
        id: option.value,
        name: option.name,
        provider: ACP_PROVIDER_ID,
        providerId: ACP_PROVIDER_ID,
        providerLabel,
      })),
      providerId: ACP_PROVIDER_ID,
      providerLabel,
    },
  ];
}
