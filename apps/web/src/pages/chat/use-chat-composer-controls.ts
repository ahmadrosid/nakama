import {
  CODING_AGENT_LABELS,
  type CodeAgentSelection,
  type ProviderModelOption,
  type ThinkingEffort,
} from "@nakama/core/contract";
import { clampThinkingEffort } from "@nakama/core/thinking-effort";
import { useMemo } from "react";
import { useAcpChatControls } from "@/hooks/use-acp-settings";
import {
  CODING_AGENT_PROVIDER_PREFIX,
  effectiveProfileModelSelection,
  encodeModelSelection,
  findSelectedModel,
  groupModelsByProvider,
  resolveModelThinkingSupport,
} from "@/lib/models";
import {
  DEFAULT_THINKING_EFFORT,
  shouldShowThinkingEffort,
  thinkingEffortOptionsFor,
} from "@/lib/thinking-settings";

interface ChatComposerControlsInput {
  /** The profile uses an ACP agent, so the agent's settings replace the workspace lists. */
  acpAgentKey: string;
  busy: boolean;
  codingAgent: CodeAgentSelection | null;
  currentProviderId: string | null | undefined;
  models: ProviderModelOption[] | undefined;
  profileId: string | null;
  profileModel: string | null | undefined;
  /** The agent's effort. Null follows the install effort. */
  profileThinkingEffort: ThinkingEffort | null | undefined;
  readOnlySession: boolean;
  saveThinkingPending: boolean;
  sessionId: string | null;
  sessionModel: string | null;
  /** This chat's own effort. Null follows the install effort. */
  sessionThinkingEffort: ThinkingEffort | null;
  thinkingSettingsEffort: ThinkingEffort | undefined;
  thinkingSettingsLoading: boolean;
}

/**
 * The composer's model and thinking controls. An ACP profile gets the agent's
 * lists and levels. Other profiles get the workspace's, as before.
 */
export function useChatComposerControls({
  acpAgentKey,
  busy,
  codingAgent,
  currentProviderId,
  models,
  profileId,
  profileModel,
  profileThinkingEffort,
  readOnlySession,
  saveThinkingPending,
  sessionId,
  sessionModel,
  sessionThinkingEffort,
  thinkingSettingsEffort,
  thinkingSettingsLoading,
}: ChatComposerControlsInput) {
  const acpEnabled = Boolean(acpAgentKey);

  const acp = useAcpChatControls({
    agentKey: acpAgentKey,
    enabled: acpEnabled,
    profileId,
    sessionId,
  });

  const workspaceGroups = useMemo(
    () => groupModelsByProvider(models ?? []),
    [models]
  );

  const agentControls = useMemo(() => {
    if (!codingAgent) {
      return null;
    }

    const providerId = `${CODING_AGENT_PROVIDER_PREFIX}${codingAgent.agent}`;
    const providerLabel = CODING_AGENT_LABELS[codingAgent.agent];

    return {
      selection: encodeModelSelection(providerId, codingAgent.modelId),
      effort: {
        disabled: true,
        options: codingAgent.effort
          ? [{ label: codingAgent.effort, value: codingAgent.effort }]
          : [],
        value: codingAgent.effort ?? "",
        visible: codingAgent.effort !== undefined,
      },
      groups: [
        {
          models: [
            {
              id: codingAgent.modelId,
              name: codingAgent.modelId,
              provider: "acp" as const,
              providerId,
              providerLabel,
            },
          ],
          providerId,
          providerLabel,
        },
      ],
    };
  }, [codingAgent]);

  const providerModelGroups =
    agentControls?.groups ??
    (acpEnabled ? acp.providerModelGroups : workspaceGroups);

  const workspaceSelection = useMemo(
    () =>
      effectiveProfileModelSelection(
        sessionModel ?? profileModel,
        workspaceGroups,
        currentProviderId
      ),
    [currentProviderId, profileModel, sessionModel, workspaceGroups]
  );

  const currentModelSelection =
    agentControls?.selection ??
    (acpEnabled ? acp.currentModelSelection : workspaceSelection);

  const activeModel = useMemo(
    () => findSelectedModel(currentModelSelection, providerModelGroups),
    [currentModelSelection, providerModelGroups]
  );

  const activeModelSupportsThinking = resolveModelThinkingSupport(activeModel);

  // This chat's own effort, else the agent's, else the install effort. The
  // picker shows it lowered to what the active model takes, and saves compare
  // against it.
  const savedThinkingEffort =
    sessionThinkingEffort ??
    profileThinkingEffort ??
    thinkingSettingsEffort ??
    DEFAULT_THINKING_EFFORT;

  const workspaceEffortOptions = useMemo(
    () => thinkingEffortOptionsFor(activeModel),
    [activeModel]
  );

  const effortLocked = busy || readOnlySession;

  const effort =
    agentControls?.effort ??
    (acpEnabled
      ? {
          disabled: effortLocked || acp.isSaving,
          options: acp.effortOptions,
          value: acp.effortValue,
          visible: acp.hasEffort,
        }
      : {
          disabled:
            effortLocked || thinkingSettingsLoading || saveThinkingPending,
          options: workspaceEffortOptions,
          // Show what the server will send: Max saved on DeepSeek reads as High on Gemini.
          value: activeModel
            ? clampThinkingEffort(
                savedThinkingEffort,
                activeModel.id,
                activeModel.provider
              )
            : savedThinkingEffort,
          visible: shouldShowThinkingEffort(activeModelSupportsThinking),
        });

  return {
    acpEnabled,
    activeModelSupportsThinking,
    currentModelSelection,
    providerModelGroups,
    savedThinkingEffort,
    setAcpEffort: acp.setEffort,
    setAcpModel: acp.setModel,
    thinkingEffort: effort.value,
    thinkingEffortDisabled: effort.disabled,
    thinkingEffortOptions: effort.options,
    thinkingEffortVisible: effort.visible,
  };
}
