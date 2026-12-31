import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import {
  type AgentChatSession,
  type AgentDependencies,
  buildSetupChecklist,
  type CompactionConfig,
  createAgentChatSession,
  createAutomationFromPrompt,
  executeToolCall,
  expandLearnInLastUserMessage,
  listSetupChecklistCandidates,
  suggestToolParamsFromPrompt,
} from "@nakama/agent";
import type {
  AcpSessionCommandsResponse,
  AcpSessionSetting,
  AcpSessionSettingsResponse,
  AgentBrowserStatusResponse,
  AgentChannel,
  AgentQuestionnaire,
  AgentTodo,
  ApplyTelegramPairingRequest,
  AssignSkillRequest,
  AutomationDeliveryChannel,
  AutomationToolLimit,
  BranchSessionResponse,
  ChatContextUsage,
  ChatgptOAuthCredentials,
  ChatMessage,
  CheckProviderResponse,
  CodePermissionMode,
  CodeSessionTurnChanges,
  CodeSessionTurnFile,
  CodingAgentId,
  CodingAgentProviderSummary,
  CompactionResponse,
  ComposioSettingsResponse,
  ConfigureProviderRequest,
  ConfigureProviderResponse,
  CreateProfileWithSuperNakamaRequest,
  CreateProviderRequest,
  CreateProviderResponse,
  CreateToolRequest,
  CustomModelEntry,
  DeleteArtifactResponse,
  DeleteProviderResponse,
  DiscordSettingsResponse,
  DiscoverModelsRequest,
  EmailSettingsResponse,
  ErrorTrackingSettingsResponse,
  GenerateImageRequest,
  GenerateImageResponse,
  ImageGenerationSettingsResponse,
  InitSoulResponse,
  InitUserContextResponse,
  ListArtifactsOptions,
  ListArtifactsResponse,
  ListCodingAgentProvidersResponse,
  ListProvidersResponse,
  ListSessionsResponse,
  ListWhatsAppConversationsResponse,
  LoadedAttachmentBytes,
  ModelsResponse,
  MoveProfileRequest,
  NakamaCloudStatus,
  ProfileResponse,
  ProviderChatOptions,
  ProviderClient,
  ProviderInstance,
  RunToolResponse,
  SaveInlineAttachment,
  SendEmailTestResponse,
  SendErrorTrackingTestResponse,
  SessionContextUsageResponse,
  SessionSummary,
  SetupChecklistResponse,
  SoulStackResponse,
  SoulStatusResponse,
  StoredAutomation,
  SuggestToolParamsResponse,
  TelegramAccessRequestsResponse,
  TelegramPairingStatusResponse,
  TelegramSettingsResponse,
  ThinkingEffort,
  ThinkingSettings,
  ThinkingSettingsResponse,
  ToolContext,
  ToolDefinition,
  TranscribeAudioRequest,
  TranscribeAudioResponse,
  TranscriptionSettingsResponse,
  UpdateAgentBrowserSettingsRequest,
  UpdateArtifactResponse,
  UpdateComposioSettingsRequest,
  UpdateDiscordSettingsRequest,
  UpdateEmailSettingsRequest,
  UpdateErrorTrackingSettingsRequest,
  UpdateImageGenerationRequest,
  UpdateProfileRequest,
  UpdateProviderRequest,
  UpdateProviderResponse,
  UpdateSoulFileRequest,
  UpdateTelegramSettingsRequest,
  UpdateThinkingRequest,
  UpdateTranscriptionRequest,
  UpdateUserContextRequest,
  UpdateVideoGenerationRequest,
  UpdateVisionRequest,
  UpdateWebSearchSettingsRequest,
  UpdateWhatsAppSettingsRequest,
  UserConfig,
  UserContextStatusResponse,
  VideoGenerationSettingsResponse,
  VisionSettingsResponse,
  WebSearchProvider,
  WebSearchSettingsResponse,
  WhatsAppConversation,
  WhatsAppSettingsResponse,
  XaiOAuthCredentials,
} from "@nakama/core";
import {
  appendOrgMemorySection,
  applyChatgptOAuthToInstance,
  applyXaiOAuthToInstance,
  buildErrorReport,
  buildThinkingProviderOptions,
  buildToolExecutionContext,
  buildUserContextStatus,
  CODING_AGENT_IDS,
  CODING_AGENT_LABELS,
  canReadOrgSharedSet,
  chatgptOAuthNeedsRefresh,
  cloudflareBaseUrlFromAccountId,
  composeKnowledgeBaseCatalog,
  composeLoadedSkillPrompt,
  composeSoulSystemPrompt,
  createErrorTrackingSink,
  createId,
  createSmtpSender,
  DEFAULT_THINKING_EFFORT,
  DEFAULT_THINKING_ENABLED,
  defaultCodingAgentModelEfforts,
  defaultCodingAgentModelIds,
  defaultOllamaBaseUrl,
  deleteArtifactFile,
  deleteAttachmentBytes,
  extractExplicitSkillName,
  extractImageParts,
  findCustomModel,
  findProviderInstance,
  getActiveProviderInstance,
  getProfileSoulDir,
  getSessionPlanSteps,
  getSoulStatus,
  initSoulDirectory,
  isEmailConfigComplete,
  isProviderConfigured,
  isWebSearchProvider,
  isWritableSoulFileKey,
  listArtifacts,
  listTelegramAccessRequests,
  loadCodingAgentProviders,
  loadComposioSettingsPublic,
  loadDiscordSettingsPublic,
  loadEmailConfig,
  loadEmailSettingsPublic,
  loadErrorTrackingSettingsPublic,
  loadSoulStack,
  loadTelegramAgentGroup,
  loadTelegramConfigFile,
  loadTelegramSettingsPublic,
  loadUserConfig,
  loadUserThinkingSettings,
  loadUserTimezone,
  loadUserTranscriptionSettings,
  loadUserVisionSettings,
  loadWebSearchSettingsPublic,
  loadWhatsAppSettingsPublic,
  log,
  MODEL_CONNECTION_CLOSED_MESSAGE,
  messageContentHasImages,
  NakamaApiError,
  nanoid,
  normalizeBaseUrl,
  normalizeUserContextContent,
  type OrgRole,
  ollamaRequiresApiKey,
  ProviderStreamInterruptedError,
  parseAgentChannel,
  parseSentryDsn,
  partitionTools,
  persistInlineAttachmentsInContent,
  readArtifactFile,
  readChatgptOAuthFromInstance,
  readEnvValue,
  readXaiOAuthFromInstance,
  refreshErrorTrackingEnabled,
  regenerateDiscordHandshake,
  regenerateTelegramHandshake,
  rehydrateMessagesForProvider as rehydrateAttachmentMessages,
  rehydrateAttachmentRefsInContent,
  removeDir,
  removeTelegramAccessRequest,
  replaceImagePartsWithDescriptions,
  requireToolOrgMember,
  resetErrorTrackingConfig,
  resolveArtifactName,
  resolveCloudflareAccountInput,
  resolveDiscordApplicationId,
  resolveOllamaHostMode,
  type SessionPlanAction,
  sanitizeCodingAgentModelEfforts,
  saveCodingAgentProvider,
  saveDiscordConfig,
  saveEmailConfig,
  saveErrorTrackingDsn,
  saveErrorTrackingTestResult,
  saveTelegramAgentGroup,
  saveTelegramConfig,
  saveUserConfig,
  saveUserThinkingSettings,
  saveUserTimezone,
  saveWebSearchConfig,
  saveWhatsAppConfig,
  type TelegramAgentGroupTarget,
  toMailboxConfig,
  transcribeAudio,
  USER_CONTEXT_TEMPLATE,
  WEB_SEARCH_PROVIDER_ENV_NAMES,
  WRITABLE_SOUL_FILES,
  writeArtifactFile,
  writeSoulFile,
} from "@nakama/core";
import {
  findAgentQuestionnaireAnswers,
  formatAgentQuestionnaireAnswersMessage,
} from "@nakama/core/agent-questionnaire";
import { isDocxFile, isLegacyDocFile } from "@nakama/core/artifact-mime";
import {
  type ChannelConfigScope,
  type ChannelOwner,
  isChannelOwner,
} from "@nakama/core/channel-config-shared";
import { ChannelSessionStore } from "@nakama/core/channel-session-store";
import {
  commandCodeModelSupportsVision,
  defaultDiscoveryBaseUrl,
  isDiscoveryModelProvider,
  NAKAMA_CLOUD_BASE_URL,
  NETRA_AGENT_MODEL_ID,
  nakamaCloudKeyError,
  netraBaseUrl,
} from "@nakama/core/discovery-providers";
import { convertDocxToMarkdown } from "@nakama/core/docx-text";
import { readTextIfExists } from "@nakama/core/fs";
import { canAccessSuperNakamaProfile } from "@nakama/core/profiles";
import {
  getWhatsAppConfigDir,
  whatsAppUserDigits,
} from "@nakama/core/whatsapp-config";
import {
  type DatabaseAdapter,
  mergeWorkspaceSettings,
  type StoredAttachmentRecord,
  type StoredAutomationRunStepRecord,
  type StoredProfileRecord,
  type StoredSessionRecord,
  type StoredSessionSummaryRecord,
  type StoredToolRecord,
  SUPER_NAKAMA_TEAM_RULES,
  SUPER_NAKAMA_TOOL_AUTHORING_RULES,
} from "@nakama/db";
import { z } from "zod";
import {
  AVAILABLE_MODELS,
  apiKeyCheckRequest,
  catalogCustomModelsToCatalog,
  createProviderForInstance,
  createProviderFromActiveConfig,
  fetchCloudflareWorkersAiModels,
  fetchFireworksGatewayModels,
  fetchNetraModelLimits,
  fetchNetraModels,
  fetchOllamaModels,
  fetchOpenCodeGoModels,
  fetchRemoteOpenAIModels,
  getModelsForProviderInstance,
  isCostEstimated,
  netraMaxOutputTokens,
  readApiKeyForInstance,
  resolveCompactAtPercent,
  resolveModelLimits,
} from "../providers";
import {
  isAcpAgentInstalled,
  listAcpAgentPresets,
} from "../providers/acp/acp-agent-presets";
import {
  type AcpAgentModelList,
  readAcpAgentCommands,
  readAcpAgentModels,
  readCodexModels,
} from "../providers/acp/acp-agent-reads";
import {
  acpMcpServerFor,
  clearAcpToolAccess,
  hasAcpToolAccess,
  opencodeMcpEnv,
  setAcpToolAccess,
} from "../providers/acp/acp-mcp-tools";
import type { AcpPlanMode } from "../providers/acp/acp-plan-mode";
import {
  type AcpProviderOptions,
  adoptAcpDraftSession,
  createAcpProvider,
  getAcpCommands,
  getAcpConfigOptions,
  setAcpConfigOption,
  stopAcpSession,
} from "../providers/acp/acp-provider";
import { toAcpSessionSettings } from "../providers/acp/acp-session-settings";
import {
  fetchChatgptCodexModels,
  refreshChatgptOAuthToken,
} from "../providers/chatgpt/oauth";
import {
  NAKAMA_CLOUD_PROVIDER_ID,
  NAKAMA_TOKENS_PROVIDER_ID,
  type NakamaCloudConnection,
  NakamaCloudSignIn,
  type NakamaTokensConnection,
  useNakamaCloudSignIn,
} from "../providers/nakama-cloud";
import { wrapProviderForNonVision } from "../providers/non-vision-wrap";
import { wrapProviderWithUsageTracking } from "../providers/usage-tracking";
import {
  fetchXaiOAuthModels,
  resolveXaiOAuthCredentials,
} from "../providers/xai-oauth/oauth";
import { createAskUserQuestionTools } from "../tools/ask-user-question-tool";
import { bashTool, isDesktopCodeMode, runsLocally } from "../tools/bash";
import { endCodeSimulatorTurn } from "../tools/code-simulator-tool";
import { formatImageMentionContext } from "../tools/generate-image-tool";
import { resolveVideoGenerationSelection } from "../tools/generate-video-tool";
import { groupMemoryTool } from "../tools/group-memory-tool";
import { jobTool } from "../tools/job-tool";
import {
  createOrgMemoryTools,
  PROPOSE_ORG_MEMORY_TOOL_NAME,
} from "../tools/org-memory-tools";
import { AgentPlanState, createWritePlanTool } from "../tools/plan-tool";
import { SAVE_ARTIFACT_TOOL_NAME } from "../tools/save-artifact-tool";
import {
  createSendDiscordArtifactTools,
  sendWhatsAppArtifactTool,
} from "../tools/send-discord-artifact-tool";
import {
  createLoadSkillTool,
  createSkillManageTools,
  SKILL_MANAGE_CHANNELS,
} from "../tools/skill-manage-tool";
import { formatToolActivityLabel } from "../tools/sub-agent-activity";
import {
  buildSubAgentPrompt,
  buildSubAgentResult,
  DEFAULT_SUB_AGENT_TIMEOUT_MS,
  failSubAgentResult,
  type GroupTurnRunInput,
  MAX_SUB_AGENT_TIMEOUT_MS,
  type SubAgentRunInput,
  type SubAgentRunResult,
} from "../tools/sub-agent-shared";
import { SUB_AGENT_TOOL_NAME } from "../tools/sub-agent-tool";
import { createSuperNakamaTools } from "../tools/super-nakama-tools";
import { createTodoTools } from "../tools/todo-tools";
import {
  getAgentBrowserStatus,
  saveAgentBrowserConfig,
} from "./agent-browser-service";
import { AgentGroupService } from "./agent-group-service";
import { getAgentGroup } from "./agent-group-store";
import { AgentQuestionnaireState } from "./agent-questionnaire-state";
import { AgentTodoState } from "./agent-todo-state";
import {
  createAttachmentLoader,
  createAttachmentSaver,
} from "./attachment-service";
import {
  resolveTranscriptionProviderSelection,
  TRANSCRIPTION_MODEL_REQUIRED_MESSAGE,
} from "./audio-transcription";
import { automationRefusal } from "./automation-profile-access";
import type { AutomationRunner } from "./automation-runner";
import { BackgroundJobs, withJobsNote } from "./background-jobs";
import { assertFolderFree, gitRoot, worktreeName } from "./code-folders";
import { CodeTurnChanges } from "./code-git";
import { CodePermissions } from "./code-permissions";
import type { CodeTerminalService } from "./code-terminals";
import type { ComposioService } from "./composio-service";
import {
  buildComposioConnectTools,
  buildComposioToolDefinitions,
} from "./composio-tool-bridge";
import {
  customToolTypesLabel,
  getCustomToolHandler,
} from "./custom-tool-handlers";
import type { EphemeralSession } from "./ephemeral-session-store";
import {
  generateImageWithOpenAI,
  imageGenerationUnavailableMessage,
  resolveImageGenerationSelection,
} from "./image-generation";
import { chatgptImageInput } from "./image-generation-chatgpt";
import {
  describeImagesWithVisionModel,
  resolvePrimaryModelVisionSupport,
  resolveVisionProviderSelection,
  VISION_MODEL_REQUIRED_MESSAGE,
} from "./image-vision-fallback";
import type { LlmUsageTracker } from "./llm-usage-tracker";
import { meetsMemoryRequirement, readMachineMemoryMib } from "./machine-memory";
import { type ManagedSecrets, providerSecretEnvNames } from "./managed-secrets";
import type { McpClientManager } from "./mcp-client-manager";
import { fetchNotLinkLocal } from "./mcp-fetch";
import type { McpService } from "./mcp-service";
import { buildMcpToolDefinitions } from "./mcp-tool-bridge";
import { MemoryBackendService } from "./memory-backend-service";
import { OrgMemoryService } from "./org-memory-service";
import type { OrgService } from "./org-service";
import { OrgUsageQuotaService } from "./org-usage-quota-service";
import type { PluginService } from "./plugin-service";
import type { ProfileChangeMeta } from "./profile-change-history";
import {
  recordProfileChangeEvent,
  soulFieldFromKey,
} from "./profile-change-history";
import { ProfileService } from "./profile-service";
import {
  applyProviderInstanceUpdate,
  buildProviderInstanceFromCreateRequest,
  countModelsForInstance,
  decodeStoredModelSelection,
  mergeModelsForConfig,
  modelExistsOnInstance,
  providerPublicationLock,
  resolveConfiguredModelInstance,
  resolveDefaultModelForInstance,
  resolveInitialModel,
  resolveProfileProviderSelection,
  toProviderInstanceSummary,
} from "./provider-instance-helpers";
import {
  archiveSessionHistory,
  copySessionHistoryArchive,
  createReadSessionHistoryTool,
  deleteSessionHistoryArchive,
  discardInFlightSessionWrites,
  getSessionEpoch,
  loadSessionHistory,
  wrapPersistedSession,
} from "./session-persistence";
import {
  type ChatBuildContext,
  inheritFrom,
  SessionRuntime,
  sessionKind,
} from "./session-runtime";
import { SessionTitleService } from "./session-title-service";
import { sessionTurnRegistry } from "./session-turn-registry";
import { SkillPostTurnReviewService } from "./skill-post-turn-review-service";
import type { SkillProposalService } from "./skill-proposal-service";
import type { SkillSuggestionService } from "./skill-suggestion-service";
import type { SkillsService } from "./skills-service";
import { SuperNakamaSessionState } from "./super-nakama-session-state";
import { telegramManagedBotPairing } from "./telegram-managed-bot-pairing";
import {
  resolveCodeSessionTools,
  resolveCodingAgentTools,
  resolveProfileStoredTools,
  type ServerToolOverrides,
} from "./tool-resolver";
import {
  type OneShotKind,
  READ_ONLY_TOOL_NAMES,
  REPLAYABLE_TOOL_NAMES,
  refuseToolsOutside,
  type TurnKind,
  turnPolicy,
  withTurnInstructions,
} from "./turn-kinds";
import { TurnRunner } from "./turn-runner";
import type { WorkerManagerService } from "./worker-manager-service";

export type { SubAgentRunInput, SubAgentRunResult };

export interface CreateSessionOptions {
  /** A Code chat runs on this coding agent and model, not on a Nakama model. */
  codingAgent?: { agent: CodingAgentId; effort?: string; modelId: string };
  /** The project of a chat whose `codingWorkspaceRoot` is a Git worktree. */
  codingProjectRoot?: string;
  codingWorkspaceRoot?: string;
  cognito?: boolean;
  excludeSuperNakama?: boolean;
  isPlatformAdmin?: boolean;
  model?: string | null;
  orgRole?: OrgRole | null;
  parentSessionId?: string;
  /** Native Code chats only. Null is full access. */
  permissionMode?: CodePermissionMode | null;
  thinkingEffort?: ThinkingEffort | null;
  title?: string;
}

/** Per-session settings a chat is built with. Branches copy them. */
type SessionRunSettings = Pick<StoredSessionRecord, "model" | "thinkingEffort">;

export const WORKTREE_GONE = "This session's worktree is gone.";

const QUESTIONNAIRE_ANSWERS_CONTEXT =
  "The user answered questions from ask_user_question. Continue using those answers. A skipped blocking question still needs an answer.";

const PLAN_MODE_CONTEXT =
  "Plan mode is on. Read the project instructions and relevant code with read_file and search_files. Use ask_user_question for decisions that change the work. Set blocking to false only for optional questions, and state assumptions for skipped optional questions. When ready, use write_plan for the full plan with a goal, numbered steps, affected files, and checks. Stop after presenting it.";

/** Plan review fields of a plan nobody approved yet. */
const NOT_APPROVED = {
  approvedBy: null,
  approvedPromptId: null,
  buildDispatched: false,
};

/** Why the caller may not use this profile in chat, or null when they may. */
function chatProfileRefusal(
  profile: StoredProfileRecord,
  access: ChatProfileAccess
): string | null {
  if (
    profile.isSuper &&
    (access.excludeSuperNakama || !canAccessSuperNakamaProfile(access))
  ) {
    return "Super Nakama is only available to org admins.";
  }

  return profile.sharedWithTeam === false &&
    !access.isPlatformAdmin &&
    profile.ownerUserId !== access.user?.id
    ? "This agent is private."
    : null;
}

/** sub_agent chats one parent may have open (Code mode: running); the cap proposed on #2036. */
const MAX_CHILD_SESSIONS = 5;

/** Longest one sub_agent start holds its parent's lock. */
const CHILD_SESSION_LOCK_MS = 10_000;

/** How often the desktop reloads the team's model list from Nakama Cloud. */
const NAKAMA_CLOUD_MODELS_TTL_MS = 5 * 60 * 1000;

/** Most WhatsApp sessions one conversations request reads. */
const MAX_WHATSAPP_CONVERSATION_SESSIONS = 500;

type ChatProfileAccess = Pick<
  CreateSessionOptions,
  "excludeSuperNakama" | "isPlatformAdmin" | "orgRole"
> & { user?: { id: string } };

/**
 * Messaging-app chats are started by the channel worker's service user, not by
 * a person in the org, so they stay visible to everyone who can use the agent.
 */
const SHARED_HISTORY_CHANNELS: readonly AgentChannel[] = [
  "discord",
  "slack",
  "teams",
  "telegram",
  "whatsapp",
];

/**
 * The profile turned platform tools off and this kind of turn obeys it.
 * Super Nakama works through its own tools, so it has no switch.
 */
function platformToolsOff(
  profile: StoredProfileRecord,
  policy: ReturnType<typeof turnPolicy>["tools"]
): boolean {
  return Boolean(
    policy?.profileOptOut &&
    !profile.isSuper &&
    profile.platformToolsEnabled === false
  );
}

/**
 * A stored CLI folder can be moved or deleted after the chat started. Then the
 * chat goes back to the profile workspace.
 */
function existingCodingRoot({
  codingWorkspaceRoot,
}: StoredSessionRecord): string | undefined {
  return codingWorkspaceRoot && existsSync(codingWorkspaceRoot)
    ? codingWorkspaceRoot
    : undefined;
}

function isSharedHistory(record: StoredSessionRecord): boolean {
  return SHARED_HISTORY_CHANNELS.some((channel) => channel === record.channel);
}

/** The bot token to save, or undefined to keep the saved one. */
function newBotToken(
  input: { botToken?: string },
  existing: { configured: boolean }
): string | undefined {
  const botToken = input.botToken?.trim() || undefined;

  if (!(botToken || existing.configured)) {
    throw new Error("Bot token is required.");
  }

  return botToken;
}

const API_KEY_CHECK_TIMEOUT_MS = 8000;

// Stops a key the provider refuses before it is saved. Only 401/403 blocks:
// a slow or unreachable provider must not stop an admin from saving a key.
async function checkApiKey(
  instance: ProviderInstance
): Promise<CheckProviderResponse["status"]> {
  const localBaseUrl = instance.baseUrl && normalizeBaseUrl(instance.baseUrl);

  // A local or custom endpoint without a key still answers /models when up.
  const check = instance.apiKey
    ? apiKeyCheckRequest(instance)
    : localBaseUrl &&
        (instance.type === "ollama" || instance.type === "openai_compatible")
      ? { headers: {}, url: `${localBaseUrl}/models` }
      : null;

  if (!check) {
    return "unchecked";
  }

  let response: Response;

  try {
    response = await fetchNotLinkLocal(check.url, {
      headers: check.headers,
      signal: AbortSignal.timeout(API_KEY_CHECK_TIMEOUT_MS),
    });
  } catch (error) {
    console.warn(`Could not check the ${instance.label} API key:`, error);

    return "unreachable";
  }

  await response.body?.cancel();

  if (response.status === 401 || response.status === 403) {
    // With no key sent, the endpoint is asking for one, not refusing it.
    return instance.apiKey ? "rejected" : "needs-key";
  }

  return "ok";
}

// Only a key the provider refuses stops a save; an outage does not.
async function rejectRefusedApiKey(instance: ProviderInstance): Promise<void> {
  if ((await checkApiKey(instance)) === "rejected") {
    throw new NakamaApiError(
      `${instance.label} rejected this API key. Check the key and try again.`,
      400
    );
  }
}

export class AgentService {
  private userConfig: UserConfig | null;
  private readonly db: DatabaseAdapter;
  /** The one group service; its in-memory run state lives as long as this. */
  readonly groups: AgentGroupService;
  private readonly profileService: ProfileService;
  /** sub_agent chats are counted and started one at a time per parent. */
  private readonly childSessionLocks = new Map<string, Promise<unknown>>();

  /** The last model read of each coding agent: still running, or done at `doneAt`. */
  private readonly codingAgentReads = new Map<
    CodingAgentId,
    RecentCodingAgentRead
  >();
  /** Added agents whose read still runs: their older models have no efforts yet. */
  private readonly agentsLoadingModels = new Set<CodingAgentId>();
  /** Why that read failed, until a refresh, a remove or a new add. */
  private readonly agentModelErrors = new Map<CodingAgentId, string>();
  private readonly superNakamaSessionState = new SuperNakamaSessionState();
  private readonly agentTodoState: AgentTodoState;
  private readonly agentQuestionnaireState: AgentQuestionnaireState;
  private readonly agentPlanState: AgentPlanState;
  private readonly writePlanTool: ToolDefinition;
  private readonly superNakamaTools: ToolDefinition[];
  private readonly orgMemoryTools: ToolDefinition[];
  private automationTools: ToolDefinition[] = [];
  private automationRunHistoryTools: ToolDefinition[] = [];
  private questionTools: ToolDefinition[] = [];
  private readonly planQuestionTools: ToolDefinition[];
  private readonly codeQuestionTools: ToolDefinition[];
  private todoTools: ToolDefinition[] = [];
  channelWorkers?: WorkerManagerService;

  setChannelOwnerCleanup(
    cleanup: (orgId: string, profileId: string) => Promise<void>
  ) {
    this.profileService.beforeChannelOwnerDelete = cleanup;
  }

  private automationRunner: AutomationRunner | null = null;

  private mcpClientManager: McpClientManager | null = null;
  private mcpService: McpService | null = null;
  private composioService: ComposioService | null = null;
  private pluginService: PluginService | null = null;
  private skillsService: SkillsService | null = null;
  private skillProposalService: SkillProposalService | null = null;
  private skillSuggestionService: SkillSuggestionService | null = null;
  private readonly orgMemoryService: OrgMemoryService;
  private orgService: OrgService | null = null;
  private readonly memoryBackend: MemoryBackendService;
  readonly sessions = new SessionRuntime({
    accessFor: (orgId, userId) => this.resolveSessionAccess(orgId, userId),
    build: (record, context) => this.buildChatSession(record, context),
    loadRecord: (sessionId, orgId) =>
      this.getSessionRecordForOrg(sessionId, orgId),
    onCognitoEnd: (entry) => this.purgeEphemeralAttachments(entry),
    revisionFor: async (orgId, profileId) =>
      JSON.stringify([
        await this.capabilityRevisionForProfile(orgId, profileId),
        await this.pluginCapabilityRevision(orgId),
        this.composioService?.revisionFor(orgId) ?? "",
      ]),
  });
  readonly codePermissions = new CodePermissions(async (sessionId) => {
    const owner = await this.codePermissionOwner(sessionId);

    if (!owner) {
      throw new NakamaApiError("Session not found", 404);
    }

    return { id: owner.id, mode: owner.permissionMode ?? "full" };
  });
  private readonly codeTurnChanges = new CodeTurnChanges(
    (sessionId, changes, files) =>
      this.db.updateSessionTurnChanges(sessionId, changes, files)
  );

  readonly turns = new TurnRunner({
    claimApprovedBuild: async (sessionId, promptId) => {
      const state = await this.db.getSessionPlanReview(sessionId);

      if (
        !state ||
        state.mode !== "build" ||
        state.buildDispatched ||
        state.approvedPromptId !== promptId ||
        !(await this.db.updateSessionPlanReview(sessionId, state, {
          ...state,
          buildDispatched: true,
        }))
      ) {
        throw new NakamaApiError(
          "The approved Build already started or changed.",
          409
        );
      }
    },
    completePlanTurn: async (record) => {
      const state = await this.db.getSessionPlanReview(record.id);

      if (
        state?.mode === "plan" &&
        !(await this.agentQuestionnaireState.get(record.id)) &&
        planIsComplete(record, await this.db.getSessionPlan(record.id))
      ) {
        await this.db.updateSessionPlanReview(record.id, state, {
          ...state,
          ready: true,
        });
      }
    },
    onTurnEnd: endCodeSimulatorTurn,
    watchPermissions: (sessionId, watcher) =>
      this.codePermissions.watch(sessionId, watcher),
    preparePlanTurn: async (record, input, approval) => {
      const state =
        record.channel === "code"
          ? await this.db.getSessionPlanReview(record.id)
          : null;

      if (record.channel !== "code" || !record.codingWorkspaceRoot) {
        if (state?.mode === "plan" || input.planMode || approval) {
          throw new NakamaApiError("Plan mode requires a Code chat.", 400);
        }

        return input;
      }

      if (!state) {
        throw new NakamaApiError("Session not found.", 404);
      }

      const startBuild = (promptId: string) => ({
        message: "Implement the approved plan, then verify the result.",
        promptId,
      });

      if (approval) {
        if (
          state.mode === "build" &&
          !state.buildDispatched &&
          state.approvedPromptId &&
          state.revision === approval.revision
        ) {
          return startBuild(state.approvedPromptId);
        }

        if (
          state.mode !== "plan" ||
          !state.ready ||
          state.revision !== approval.revision ||
          (await this.agentQuestionnaireState.get(record.id))
        ) {
          throw new NakamaApiError(
            "The plan is no longer ready for approval.",
            409
          );
        }

        const plan = await this.db.getSessionPlan(record.id);
        const promptId = nanoid();

        if (
          !(
            plan &&
            (await this.db.updateSessionPlanReview(record.id, state, {
              ...state,
              approvedBy: approval.userId,
              approvedPromptId: promptId,
              buildDispatched: false,
              mode: "build",
              ready: false,
            }))
          )
        ) {
          throw new NakamaApiError("The plan changed. Review it again.", 409);
        }

        return startBuild(promptId);
      }

      if (state.approvedPromptId && !state.buildDispatched) {
        throw new NakamaApiError(
          "Resume the reserved Build before sending another message.",
          409
        );
      }

      if (input.planMode || state.mode === "plan") {
        if (
          !(await this.db.updateSessionPlanReview(record.id, state, {
            ...state,
            ...NOT_APPROVED,
            mode: "plan",
            ready: false,
          }))
        ) {
          throw new NakamaApiError("The plan changed. Try again.", 409);
        }

        const question = await this.agentQuestionnaireState.get(record.id);
        const reply = input.planQuestionnaireReply;

        if (reply && (!question || reply.id !== question.id)) {
          throw new NakamaApiError(
            "These questions changed. Reload them before answering.",
            409
          );
        }

        if (!(question && reply)) {
          if (question) {
            await this.agentQuestionnaireState.clear(record.id);
          }

          return { ...input, planMode: true };
        }

        const submitted = reply.answers;

        if (!submitted) {
          if (
            question.questions.length === 1 &&
            input.message.trim() &&
            (question.questions[0]?.allowCustomAnswer ||
              question.questions[0]?.choices.some(
                (choice) => choice.label === input.message.trim()
              ))
          ) {
            await this.agentQuestionnaireState.clear(record.id);
          }

          return { ...input, planMode: true };
        }

        const byId = new Map(
          submitted.map((answer) => [answer.questionId, answer])
        );

        if (
          byId.size !== submitted.length ||
          submitted.some(
            (answer) =>
              !question.questions.some((item) => item.id === answer.questionId)
          )
        ) {
          throw new NakamaApiError(
            "These answers do not match the saved questions.",
            400
          );
        }

        const unanswered = [];
        const answers = [];

        for (const item of question.questions) {
          const answer = byId.get(item.id);

          const choice = item.choices.find((entry) =>
            answer?.choiceId
              ? entry.id === answer.choiceId
              : entry.label === answer?.answer
          );

          if (
            (answer?.choiceId && !choice) ||
            (answer?.answer && !choice && !item.allowCustomAnswer)
          ) {
            throw new NakamaApiError("Choose an available answer.", 400);
          }

          const text = choice?.label ?? answer?.answer;

          if (!text && item.blocking !== false) {
            unanswered.push(item);
          }

          answers.push({
            answer: text?.replace(/\s*[\r\n]+\s*/g, " ") || "Skipped",
            prompt: item.prompt.replace(/\s*[\r\n]+\s*/g, " "),
            questionId: item.id,
          });
        }

        if (unanswered.length > 0) {
          await this.agentQuestionnaireState.write(record.id, {
            ...question,
            questions: unanswered,
          });
        } else {
          await this.agentQuestionnaireState.clear(record.id);
        }

        return {
          ...input,
          message: formatAgentQuestionnaireAnswersMessage(answers),
          planMode: true,
        };
      }

      await this.agentQuestionnaireState.clear(record.id);

      return input;
    },
    loadRecord: (sessionId, orgId) =>
      this.getSessionRecordForOrg(sessionId, orgId),
    prepare: (record, orgId) => this.prepareTurn(record, orgId),
    scheduleSkillReview: (sessionId) =>
      this.schedulePostTurnSkillReview(sessionId),
    scheduleTitle: (sessionId) =>
      this.scheduleSessionTitleGeneration(sessionId),
    sessions: this.sessions,
    titleFirstMessage: async (record, message) => {
      if (
        record.channel === "code" &&
        record.title === null &&
        !this.sessions.isCognito(record.id)
      ) {
        await this.sessionTitleService.saveFirstTitle(record.id, message);
      }
    },
    trackChanges: async (record) =>
      record.channel === "code" && record.codingWorkspaceRoot
        ? this.codeTurnChanges.start(record.id, record.codingWorkspaceRoot)
        : async () => undefined,
  });
  private readonly nakamaCloud: NakamaCloudSignIn | null;
  private nakamaCloudModelsCheckedAt = 0;
  private readonly sessionTitleService: SessionTitleService;
  private readonly orgUsageQuotaService: OrgUsageQuotaService;
  private skillPostTurnReviewService: SkillPostTurnReviewService;
  private serverTools: ServerToolOverrides = {};
  backgroundJobs: BackgroundJobs | null = null;
  private _providerConfigured: boolean;
  private modelSettingsPromise: Promise<void> | null = null;
  private secretFingerprint: string | null = null;

  constructor(
    userConfig: UserConfig | null,
    provider: ProviderClient | null,
    db: DatabaseAdapter,
    private readonly llmUsageTracker?: LlmUsageTracker,
    private readonly managedSecrets?: ManagedSecrets
  ) {
    this.userConfig = userConfig;
    this.db = db;
    this.groups = new AgentGroupService(db, this);
    this.memoryBackend = new MemoryBackendService(db);
    this.orgMemoryService = new OrgMemoryService(db);
    this.profileService = new ProfileService(db);
    this.orgUsageQuotaService = new OrgUsageQuotaService(db);
    this.nakamaCloud = managedSecrets
      ? new NakamaCloudSignIn(
          managedSecrets,
          (connection) => this.saveNakamaCloudAccount(connection),
          (connection) => this.saveNakamaTokens(connection)
        )
      : null;
    useNakamaCloudSignIn(this.nakamaCloud);
    this.sessionTitleService = new SessionTitleService(
      db,
      () => this.userConfig
    );
    this.skillPostTurnReviewService = new SkillPostTurnReviewService(
      db,
      () => this.userConfig
    );
    this.agentTodoState = new AgentTodoState(db);
    this.agentQuestionnaireState = new AgentQuestionnaireState(db);
    this.questionTools = createAskUserQuestionTools(
      this.agentQuestionnaireState
    );
    this.todoTools = createTodoTools(this.agentTodoState);
    this.agentPlanState = new AgentPlanState(db);
    this.writePlanTool = createWritePlanTool(this.agentPlanState);
    this.planQuestionTools = createAskUserQuestionTools(
      this.agentQuestionnaireState,
      true
    );
    this.codeQuestionTools = createAskUserQuestionTools(
      this.agentQuestionnaireState,
      true,
      true
    );
    this.superNakamaTools = createSuperNakamaTools(
      this.profileService,
      this.superNakamaSessionState,
      async (profileModel, context) => {
        const session =
          context.sessionId && context.orgId
            ? await this.getSessionRecordForOrg(
                context.sessionId,
                context.orgId
              )
            : null;

        const selection = this.selectProvider(
          (session?.profileId === context.profileId ? session?.model : null) ??
            profileModel
        );

        return selection
          ? `${selection.instance.id}::${selection.model}`
          : profileModel;
      },
      () => this.pluginService,
      {
        assignSkill: (orgId, profileId, request, meta) =>
          this.assignSkill(orgId, profileId, request, meta),
        cognitoAttachmentIds: (sessionId) =>
          this.sessions.cognitoAttachmentIds(sessionId),
        createGroup: (orgId, userId, name, memberIds, brief) =>
          this.groups.create(orgId, userId, name, memberIds, brief),
        getModels: () => this.getModels(),
        listSkills: (orgId) => this.skills.listSkills(orgId),
      }
    );
    this.orgMemoryTools = createOrgMemoryTools(this.orgMemoryService);
    this._providerConfigured =
      isProviderConfigured(userConfig) &&
      (provider !== null ||
        (this.nakamaCloud !== null &&
          getActiveProviderInstance(userConfig)?.type === "nakama_cloud"));
  }

  private llmTurnQuotaCheckerFor(orgId: string | undefined) {
    const scopedOrgId = orgId?.trim();

    if (!scopedOrgId) {
      return;
    }

    return (reservedTokens: number) =>
      this.orgUsageQuotaService.assertCanStartLlmTurn(
        scopedOrgId,
        reservedTokens
      );
  }

  /**
   * Fire and forget on purpose: a usage counter must never fail a turn, so the
   * write is not awaited and a rejection is swallowed.
   */
  private turnUsageRecorderFor(orgId: string | undefined) {
    const scopedOrgId = orgId?.trim();

    if (!scopedOrgId) {
      return;
    }

    return (turn: {
      estimated: boolean;
      inputTokens: number;
      outputTokens: number;
      turns?: number;
    }): void => {
      void this.db
        .incrementLlmTurnUsage(scopedOrgId, turn)
        .catch(() => undefined);
    };
  }

  private async resolveSessionAccess(
    orgId: string | null | undefined,
    userId: string | null | undefined
  ): Promise<{ isPlatformAdmin: boolean; orgRole: OrgRole | null }> {
    const orgRole =
      orgId && userId
        ? ((await this.db.getOrgMember(orgId, userId))?.role ?? null)
        : null;

    const isPlatformAdmin = userId
      ? Boolean((await this.db.getUserById(userId))?.isPlatformAdmin)
      : false;

    return { isPlatformAdmin, orgRole };
  }

  setAutomationTools(tools: ToolDefinition[]): void {
    this.automationTools = tools;
    this.sessions.invalidateAll();
  }

  setServerTools(tools: ServerToolOverrides): void {
    this.serverTools = tools;
  }

  /** Lets chats on this computer leave commands running. */
  enableBackgroundJobs(
    terminals: CodeTerminalService,
    codeProjectSaved: (root: string) => Promise<boolean>
  ): void {
    this.backgroundJobs = new BackgroundJobs(terminals, {
      canWake: async (sessionId, orgId) => {
        const record = await this.getSessionRecordForOrg(sessionId, orgId);

        if (!record) {
          return false;
        }

        // The same checks as a message from the user who owns the chat.
        try {
          await this.assertSessionProfileAccess(
            sessionId,
            orgId,
            {
              ...(await this.resolveSessionAccess(orgId, record.userId)),
              user: record.userId ? { id: record.userId } : undefined,
            },
            { codeProjectSaved, localClient: record.channel === "cli" }
          );
        } catch (error) {
          if (error instanceof NakamaApiError && error.status < 500) {
            return false;
          }

          throw error;
        }

        // A new message clears an open question and un-readies a plan.
        const plan = await this.getSessionPlanReview(sessionId, orgId);

        return !(
          plan?.mode === "plan" ||
          (await this.agentQuestionnaireState.get(sessionId))
        );
      },
      startTurn: (sessionId, orgId, message) =>
        this.turns.start(sessionId, orgId, { message }),
    });
  }

  setAutomationRunHistoryTools(tools: ToolDefinition[]): void {
    this.automationRunHistoryTools = tools;
  }

  setAutomationRunner(runner: AutomationRunner): void {
    this.automationRunner = runner;
  }

  setMcpClientManager(manager: McpClientManager): void {
    this.mcpClientManager = manager;
    this.sessions.invalidateAll();
  }

  setMcpService(service: McpService): void {
    this.mcpService = service;
  }

  setComposioService(service: ComposioService): void {
    this.composioService = service;
  }

  setPluginService(service: PluginService | null): void {
    this.pluginService = service;
    this.sessions.invalidateAll();
  }

  setSkillsService(service: SkillsService): void {
    this.skillsService = service;
    this.sessions.invalidateAll();
  }

  setOrgService(service: OrgService): void {
    this.orgService = service;
    this.profileService.setOrgService(service);
  }

  setSkillProposalService(service: SkillProposalService): void {
    this.skillProposalService = service;
    this.wireSkillPostTurnReviewOutcomeHandling();
  }

  setSkillSuggestionService(service: SkillSuggestionService): void {
    this.skillSuggestionService = service;
    this.wireSkillPostTurnReviewOutcomeHandling();
  }

  /**
   * U4: once both services are injected, review outcomes from the LLM runner
   * are turned into a staged proposal (write-approval gate on) or a pending
   * suggestion (gate off) instead of being discarded.
   */
  private wireSkillPostTurnReviewOutcomeHandling(): void {
    const proposals = this.skillProposalService;
    const suggestions = this.skillSuggestionService;

    if (!(proposals && suggestions)) {
      return;
    }

    this.skillPostTurnReviewService.setRunner(async (context) => {
      const target = {
        orgId: context.orgId,
        profileId: context.profileId,
        proposedByUserId: context.userId,
        sessionId: context.sessionId,
      };

      const outcome =
        await this.skillPostTurnReviewService.reviewTurnWithLlm(context);

      if (outcome.action === "noop") {
        return outcome;
      }

      try {
        const writeApprovalRequired = await proposals.isWriteApprovalRequired(
          context.orgId,
          context.profileId
        );

        if (writeApprovalRequired) {
          await proposals.stageProposal({
            action: outcome.action,
            ...(outcome.action === "create"
              ? { content: outcome.content }
              : { newString: outcome.newString, oldString: outcome.oldString }),
            ...target,
            skillName: outcome.name,
          });
        } else {
          await suggestions.createSuggestion({ ...target, outcome });
        }
      } catch (error) {
        // A 4xx means the outcome was refused (e.g. old_string no longer matches), not a failure.
        if (!(error instanceof NakamaApiError && error.status < 500)) {
          console.error(
            "Failed to record post-turn skill review outcome:",
            error
          );
        }
      }

      return outcome;
    });
  }

  async getUserTimezone(): Promise<string> {
    return this.userConfig?.timezone ?? loadUserTimezone();
  }

  getUserConfig(): UserConfig | null {
    return this.userConfig;
  }

  // Widened to match saveUserTimezone: the route hands this straight from an
  // unvalidated request body.
  async setUserTimezone(timezone: string | undefined): Promise<string> {
    const saved = await saveUserTimezone(timezone);

    this.patchUserConfig({ timezone: saved });

    return saved;
  }

  async getThinkingSettings(): Promise<ThinkingSettingsResponse> {
    const thinking = await this.resolveThinkingSettings();

    return { thinking };
  }

  async setThinkingSettings(
    input: UpdateThinkingRequest
  ): Promise<ThinkingSettingsResponse> {
    const effort =
      input.effort ?? (await this.resolveThinkingSettings()).effort;

    const thinking: ThinkingSettings = {
      effort,
      enabled: input.enabled,
    };

    await saveUserThinkingSettings(thinking);

    this.patchUserConfig({
      thinkingEffort: thinking.effort,
      thinkingEnabled: thinking.enabled,
    });

    this.sessions.invalidateAll();

    return { thinking };
  }

  async getVisionSettings(): Promise<VisionSettingsResponse> {
    await this.ensureModelSettingsLoaded();

    return { vision: { model: this.userConfig?.visionModel ?? null } };
  }

  async setVisionSettings(
    input: UpdateVisionRequest
  ): Promise<VisionSettingsResponse> {
    await this.ensureModelSettingsLoaded();
    const model = input.model?.trim() || null;

    if (
      model &&
      !resolveVisionProviderSelection({
        ...this.providerConfig,
        visionModel: model,
      })
    ) {
      throw new NakamaApiError(
        "Selected image parsing model is unavailable. Choose a vision-capable model.",
        400
      );
    }

    await this.saveWorkspaceModel("visionModel", model);
    this.sessions.invalidateAll();

    return { vision: { model } };
  }

  async getTranscriptionSettings(): Promise<TranscriptionSettingsResponse> {
    await this.ensureModelSettingsLoaded();

    return {
      transcription: { model: this.userConfig?.transcriptionModel ?? null },
    };
  }

  async setTranscriptionSettings(
    input: UpdateTranscriptionRequest
  ): Promise<TranscriptionSettingsResponse> {
    await this.ensureModelSettingsLoaded();
    const model = input.model?.trim() || null;

    if (
      model &&
      !resolveTranscriptionProviderSelection({
        ...this.providerConfig,
        transcriptionModel: model,
      })
    ) {
      throw new NakamaApiError(
        "Selected audio transcription model is unavailable. Choose an OpenAI Whisper model.",
        400
      );
    }

    await this.saveWorkspaceModel("transcriptionModel", model);

    return { transcription: { model } };
  }

  async transcribeAudio(
    input: TranscribeAudioRequest,
    signal?: AbortSignal
  ): Promise<TranscribeAudioResponse> {
    await this.refreshManagedProviderKeys();
    await this.ensureModelSettingsLoaded();

    const data = input.data?.trim();
    const mediaType = input.mediaType?.trim();

    if (!(data && mediaType)) {
      throw new NakamaApiError("Audio data and media type are required.", 400);
    }

    let bytes: Buffer;

    try {
      bytes = Buffer.from(data, "base64");
    } catch {
      throw new NakamaApiError("Audio data must be valid base64.", 400);
    }

    if (bytes.length === 0) {
      throw new NakamaApiError("Audio data is empty.", 400);
    }

    const selection = resolveTranscriptionProviderSelection(this.userConfig);

    if (!selection) {
      throw new NakamaApiError(TRANSCRIPTION_MODEL_REQUIRED_MESSAGE, 400);
    }

    const text = await transcribeAudio({
      audio: {
        bytes,
        filename: input.filename?.trim() || "audio.ogg",
        mediaType,
      },
      model: selection.model,
      provider: selection.instance,
      signal,
    });

    return { text };
  }

  async getImageGenerationSettings(): Promise<ImageGenerationSettingsResponse> {
    await this.ensureModelSettingsLoaded();

    return { imageGeneration: { model: this.userConfig?.imageModel ?? null } };
  }

  async setImageGenerationSettings(
    input: UpdateImageGenerationRequest
  ): Promise<ImageGenerationSettingsResponse> {
    await this.ensureModelSettingsLoaded();
    const model = input.model?.trim() || null;

    if (model) {
      // Same check a generate call runs, so a bad pick fails here, unsaved.
      resolveImageGenerationSelection({
        ...this.providerConfig,
        imageModel: model,
      });
    }

    await this.saveWorkspaceModel("imageModel", model);

    return { imageGeneration: { model } };
  }

  async getVideoGenerationSettings(): Promise<VideoGenerationSettingsResponse> {
    const stored = await this.db.getWorkspaceSettings();

    return { videoGeneration: { model: stored?.videoModel ?? null } };
  }

  async setVideoGenerationSettings(
    input: UpdateVideoGenerationRequest
  ): Promise<VideoGenerationSettingsResponse> {
    const model = input.model?.trim() || null;

    // Same check a generate call runs, so a bad pick fails here, unsaved.
    resolveVideoGenerationSelection(this.userConfig, model);

    const existing = await this.db.getWorkspaceSettings();
    await this.db.upsertWorkspaceSettings(
      mergeWorkspaceSettings(existing, {
        updatedAt: new Date().toISOString(),
        videoModel: model,
      })
    );

    return { videoGeneration: { model } };
  }

  async generateImage(
    input: GenerateImageRequest,
    orgId: string | null,
    userId?: string | null
  ): Promise<GenerateImageResponse> {
    await this.refreshManagedProviderKeys();
    await this.ensureModelSettingsLoaded();

    const prompt = input.prompt?.trim();

    if (!prompt) {
      throw new NakamaApiError("Image prompt is required.", 400);
    }

    const selection = resolveImageGenerationSelection(this.userConfig);

    if (!selection) {
      throw new NakamaApiError(
        imageGenerationUnavailableMessage(this.userConfig),
        400
      );
    }

    const result = await generateImageWithOpenAI({
      apiKey: selection.apiKey,
      baseUrl: selection.baseUrl,
      ...chatgptImageInput(
        selection,
        () => this.userConfig,
        (instanceId, oauth) => this.persistChatgptOAuth(instanceId, oauth)
      ),
      model: selection.model,
      prompt,
      size: input.size,
    });

    const usage = result.usage ?? {
      inputTokens: 0,
      outputTokens: 0,
    };

    if (orgId) {
      this.llmUsageTracker?.record(
        result.model,
        usage.inputTokens,
        usage.outputTokens,
        {
          orgId,
          pricingContext: { providerInstance: selection.instance },
          userId,
        }
      );
    }

    return {
      data: Buffer.from(result.data).toString("base64"),
      mediaType: result.mediaType,
      model: result.model,
      size: result.size,
      sizeBytes: result.data.byteLength,
      ...(result.revisedPrompt && { revisedPrompt: result.revisedPrompt }),
    };
  }

  async ensureModelSettingsLoaded(): Promise<void> {
    this.modelSettingsPromise ??= this.loadModelSettingsFromDatabase().catch(
      (error) => {
        // The next caller tries again.
        this.modelSettingsPromise = null;
        throw error;
      }
    );
    await this.modelSettingsPromise;
  }

  private patchUserConfig(patch: Partial<UserConfig>): void {
    if (this.userConfig) {
      this.userConfig = { ...this.userConfig, ...patch };
    }
  }

  private async saveWorkspaceModel(
    key: "imageModel" | "transcriptionModel" | "visionModel",
    model: string | null
  ): Promise<void> {
    const existing = await this.db.getWorkspaceSettings();

    const saved = (name: typeof key) =>
      existing?.[name] ?? this.userConfig?.[name] ?? null;

    await this.db.upsertWorkspaceSettings(
      mergeWorkspaceSettings(existing, {
        imageModel: saved("imageModel"),
        transcriptionModel: saved("transcriptionModel"),
        updatedAt: new Date().toISOString(),
        visionModel: saved("visionModel"),
        [key]: model,
      })
    );
    this.patchUserConfig({ [key]: model });
  }

  private async loadModelSettingsFromDatabase(): Promise<void> {
    const stored = await this.db.getWorkspaceSettings();

    const models = {
      imageModel: (stored ?? this.userConfig)?.imageModel ?? null,
      transcriptionModel: stored
        ? stored.transcriptionModel
        : (this.userConfig?.transcriptionModel ??
          (await loadUserTranscriptionSettings()).model ??
          null),
      visionModel: stored
        ? stored.visionModel
        : (this.userConfig?.visionModel ??
          (await loadUserVisionSettings()).model ??
          null),
    };

    if (!stored) {
      await this.db.upsertWorkspaceSettings(
        mergeWorkspaceSettings(null, {
          ...models,
          updatedAt: new Date().toISOString(),
        })
      );
    }

    this.patchUserConfig(models);
  }

  private async resolveThinkingSettings(): Promise<ThinkingSettings> {
    if (
      this.userConfig?.thinkingEnabled !== undefined ||
      this.userConfig?.thinkingEffort !== undefined
    ) {
      return {
        effort: this.userConfig.thinkingEffort ?? "medium",
        enabled: this.userConfig.thinkingEnabled ?? true,
      };
    }

    return loadUserThinkingSettings();
  }

  private resolveChatProviderOptions(
    providerInstance: ReturnType<typeof getActiveProviderInstance>,
    thinkingSettings: ThinkingSettings,
    overrides?: Partial<ProviderChatOptions>
  ): ProviderChatOptions | undefined {
    const thinking = buildThinkingProviderOptions({
      thinkingEffort: thinkingSettings.effort,
      thinkingEnabled: thinkingSettings.enabled,
    });

    const webSearch = overrides?.webSearch;
    const mergedThinking = overrides?.thinking ?? thinking;

    if (!(webSearch || mergedThinking)) {
      return;
    }

    return {
      ...(webSearch && { webSearch }),
      ...(mergedThinking && { thinking: mergedThinking }),
    };
  }

  /** An agent's own channel is saved through its worker, which restarts. */
  private saveChannel<T>(
    platform: "discord" | "telegram" | "whatsapp",
    scope: ChannelConfigScope,
    save: () => Promise<T>
  ): Promise<T> {
    return isChannelOwner(scope) && this.channelWorkers
      ? this.channelWorkers.saveChannelConfig(platform, scope, save)
      : save();
  }

  async setTelegramSettings(
    orgId: ChannelConfigScope,
    input: UpdateTelegramSettingsRequest
  ): Promise<TelegramSettingsResponse> {
    const existing = await loadTelegramSettingsPublic(orgId);

    const botToken = newBotToken(input, existing);

    if (botToken) {
      try {
        const path = [`bot${botToken}`, "getMe"]
          .map(encodeURIComponent)
          .join("/");

        const response = await fetch(`https://api.telegram.org/${path}`, {
          signal: AbortSignal.timeout(5000),
        });

        const payload = response.ok
          ? z
              .object({
                ok: z.boolean().optional(),
                result: z.object({ is_bot: z.boolean().optional() }).optional(),
              })
              .parse(await response.json())
          : null;

        if (!(payload?.ok === true && payload.result?.is_bot === true)) {
          throw new Error("Telegram rejected the bot token.");
        }
      } catch {
        throw new Error("Telegram bot token could not be validated.");
      }
    }

    const save = () =>
      saveTelegramConfig(orgId, {
        ...(botToken && { botToken }),
        ...(input.allowedUserIds === undefined
          ? existing.allowedUserIds.length > 0 && {
              allowedUserIds: existing.allowedUserIds.join(","),
            }
          : { allowedUserIds: input.allowedUserIds }),
        ...(input.pairedUserIds === undefined
          ? existing.pairedUserIds.length > 0 && {
              pairedUserIds: existing.pairedUserIds.join(","),
            }
          : { pairedUserIds: input.pairedUserIds }),
        ...(input.profileId !== undefined && { profileId: input.profileId }),
      });

    return this.saveChannel("telegram", orgId, save);
  }
  /**
   * The bot's Agent Group while it still works. A target whose group is gone,
   * or whose owner left the org, is removed: the bot then answers as its
   * agent again, and the settings show that.
   */
  async telegramAgentGroupTarget(
    owner: ChannelOwner
  ): Promise<TelegramAgentGroupTarget | null> {
    const target = await loadTelegramAgentGroup(owner);

    if (!target) {
      return null;
    }

    const { groupId, ownerUserId } = target;

    const [member, user] = await Promise.all([
      this.db.getOrgMember(owner.orgId, ownerUserId),
      this.db.getUserById(ownerUserId),
    ]);

    if (
      member &&
      user &&
      !user.disabledAt &&
      getAgentGroup(owner.orgId, ownerUserId, groupId)
    ) {
      return target;
    }

    await saveTelegramAgentGroup(owner, null);

    return null;
  }

  /**
   * Points the bot at one of the caller's Agent Groups, or back at its agent
   * with `null`. The group's turns run as the caller, who owns it.
   */
  async setTelegramAgentGroup(
    owner: ChannelOwner,
    userId: string,
    groupId: string | null
  ): Promise<{ groupId: string | null }> {
    if (groupId) {
      this.groups.get(owner.orgId, userId, groupId);
    }

    const save = () =>
      saveTelegramAgentGroup(
        owner,
        groupId ? { groupId, ownerUserId: userId } : null
      );

    await this.saveChannel("telegram", owner, save);

    return { groupId };
  }

  async applyTelegramPairing(
    orgId: string,
    userId: string,
    pairingId: string,
    input: ApplyTelegramPairingRequest
  ): Promise<TelegramPairingStatusResponse> {
    return telegramManagedBotPairing.apply(
      pairingId,
      orgId,
      userId,
      input.profileId,
      async (saveInput) => {
        await this.setTelegramSettings(
          { orgId, profileId: input.profileId },
          saveInput
        );
      }
    );
  }

  async getTelegramAccessRequests(
    orgId: ChannelConfigScope
  ): Promise<TelegramAccessRequestsResponse> {
    return {
      ...(await this.resolveTelegramUsernames(orgId)),
      requests: await listTelegramAccessRequests(orgId),
    };
  }

  private readonly telegramUsernames = new Map<
    string,
    { at: number; username: string | null }
  >();

  private async fetchTelegramUsername(
    token: string,
    method: "getChat" | "getMe",
    chatId?: number
  ): Promise<string | null> {
    try {
      const path = [`bot${token}`, method].map(encodeURIComponent).join("/");
      const query = chatId === undefined ? "" : `?chat_id=${chatId}`;

      const response = await fetch(`https://api.telegram.org/${path}${query}`, {
        signal: AbortSignal.timeout(5000),
      });

      const payload = z
        .object({ result: z.object({ username: z.string().optional() }) })
        .parse(await response.json());

      return payload.result.username ?? null;
    } catch {
      return null;
    }
  }

  /** Telegram only reveals a username to a bot once that user has messaged it. */
  private async resolveTelegramUsername(
    token: string,
    userId?: number
  ): Promise<string | null> {
    const key = `${token}:${userId ?? "bot"}`;
    const cached = this.telegramUsernames.get(key);

    if (cached && (cached.username || Date.now() - cached.at < 600_000)) {
      return cached.username;
    }

    const username = await this.fetchTelegramUsername(
      token,
      userId === undefined ? "getMe" : "getChat",
      userId
    );

    this.telegramUsernames.set(key, { at: Date.now(), username });

    return username;
  }

  private async resolveTelegramUsernames(orgId: ChannelConfigScope): Promise<{
    allowedUsernames: Record<string, string>;
    botUsername: string | null;
  }> {
    const config = await loadTelegramConfigFile(orgId);
    const token = config?.botToken.trim();

    if (!(config && token)) {
      return { allowedUsernames: {}, botUsername: null };
    }

    const ids = [
      ...new Set([...config.allowedUserIds, ...config.pairedUserIds]),
    ];

    const entries = await Promise.all(
      ids.map(async (id) => [
        String(id),
        await this.resolveTelegramUsername(token, id),
      ])
    );

    return {
      allowedUsernames: Object.fromEntries(
        entries.filter((entry): entry is [string, string] => entry[1] !== null)
      ),
      botUsername: await this.resolveTelegramUsername(token),
    };
  }

  async approveTelegramAccessRequest(
    orgId: ChannelConfigScope,
    userId: number
  ): Promise<TelegramSettingsResponse> {
    const existing = await loadTelegramSettingsPublic(orgId);

    const settings = await this.setTelegramSettings(orgId, {
      allowedUserIds: [...new Set([...existing.allowedUserIds, userId])].join(
        ","
      ),
    });

    await removeTelegramAccessRequest(orgId, userId);

    return settings;
  }

  async denyTelegramAccessRequest(
    orgId: ChannelConfigScope,
    userId: number
  ): Promise<TelegramAccessRequestsResponse> {
    await removeTelegramAccessRequest(orgId, userId);

    return this.getTelegramAccessRequests(orgId);
  }

  async regenerateTelegramHandshake(
    orgId: ChannelConfigScope
  ): Promise<TelegramSettingsResponse> {
    return this.saveChannel("telegram", orgId, () =>
      regenerateTelegramHandshake(orgId)
    );
  }

  async setDiscordSettings(
    input: UpdateDiscordSettingsRequest,
    scope: ChannelConfigScope = null
  ): Promise<DiscordSettingsResponse> {
    const existing = await loadDiscordSettingsPublic(scope);

    const botToken = newBotToken(input, existing);

    if (
      botToken &&
      !(await resolveDiscordApplicationId(botToken, { forceRefresh: true }))
    ) {
      throw new Error("Discord bot token could not be validated.");
    }

    const save = () =>
      saveDiscordConfig(
        {
          ...(botToken && { botToken }),
          ...(input.allowedUserIds === undefined
            ? existing.allowedUserIds.length > 0 && {
                allowedUserIds: existing.allowedUserIds.join(","),
              }
            : { allowedUserIds: input.allowedUserIds }),
          ...(input.profileId !== undefined && { profileId: input.profileId }),
        },
        scope
      );

    return this.saveChannel("discord", scope, save);
  }

  async regenerateDiscordHandshake(
    scope: ChannelConfigScope = null
  ): Promise<DiscordSettingsResponse> {
    return this.saveChannel("discord", scope, () =>
      regenerateDiscordHandshake(scope)
    );
  }

  private requireManagedSecrets(): ManagedSecrets {
    if (!this.managedSecrets) {
      throw new Error("Secret store is not ready.");
    }

    return this.managedSecrets;
  }

  /** The part of a settings response that tells where its secret comes from. */
  private async secretSource(name: string, envName: string) {
    const status = await this.managedSecrets?.status("global", name, [envName]);

    return {
      savedAvailable: status?.savedAvailable ?? false,
      source: status?.source ?? ("missing" as const),
    };
  }

  /** The secret store, unless the environment sets this secret. */
  private async writableSecrets(
    name: string,
    envNames: string[],
    refusal = "This key is managed by the environment."
  ): Promise<ManagedSecrets> {
    const secrets = this.requireManagedSecrets();

    if (
      (await secrets.resolve("global", name, envNames)).source === "environment"
    ) {
      throw new NakamaApiError(refusal, 409);
    }

    return secrets;
  }

  async getComposioSettings(): Promise<ComposioSettingsResponse> {
    const settings = await loadComposioSettingsPublic();

    return {
      ...settings,
      ...(await this.secretSource("composio", "COMPOSIO_API_KEY")),
      apiKeyMasked: null,
      composioReachable: settings.configured
        ? await (this.composioService?.isReachable() ?? false)
        : false,
    };
  }

  async setComposioSettings(
    input: UpdateComposioSettingsRequest
  ): Promise<ComposioSettingsResponse> {
    if (input.apiKey?.trim()) {
      throw new NakamaApiError(
        "Save the Composio key through the secret settings API.",
        400
      );
    }

    return this.getComposioSettings();
  }

  async setComposioSecret(apiKey: string): Promise<ComposioSettingsResponse> {
    const secrets = await this.writableSecrets("composio", [
      "COMPOSIO_API_KEY",
    ]);

    await this.composioService?.validateConfiguration(apiKey);
    await secrets.save("global", "composio", apiKey);
    this.composioService?.reloadConfiguration();

    return this.getComposioSettings();
  }

  async getErrorTrackingSettings(): Promise<ErrorTrackingSettingsResponse> {
    return loadErrorTrackingSettingsPublic();
  }

  async setErrorTrackingSettings(
    input: UpdateErrorTrackingSettingsRequest
  ): Promise<ErrorTrackingSettingsResponse> {
    if (input.nakamaReports) {
      const { nakamaReports } = await loadErrorTrackingSettingsPublic();

      if (nakamaReports === null) {
        throw new NakamaApiError(
          "Reports to Nakama are only in the desktop app.",
          400
        );
      }

      await resetErrorTrackingConfig();
      await refreshErrorTrackingEnabled();

      return this.getErrorTrackingSettings();
    }

    const dsn = input.dsn?.trim() ?? "";

    if (dsn && !parseSentryDsn(dsn)) {
      throw new NakamaApiError(
        "That does not look like a Sentry-compatible DSN.",
        400
      );
    }

    await saveErrorTrackingDsn(dsn || null);
    // The flag gates whether anything is recorded at all, so it has to move with the
    // DSN or saving one would need a restart to take effect.
    await refreshErrorTrackingEnabled();

    return this.getErrorTrackingSettings();
  }

  /**
   * Sends one event immediately rather than through reportError, so a failed test does
   * not leave a fake crash sitting in the delivery queue.
   */
  async sendErrorTrackingTest(): Promise<SendErrorTrackingTestResponse> {
    const { configured } = await loadErrorTrackingSettingsPublic();

    if (!configured) {
      throw new NakamaApiError("Save a DSN first.", 400);
    }

    const delivered = await createErrorTrackingSink()(
      buildErrorReport(new Error("Test event from nakama"), {
        kind: "test",
        source: "settings",
      })
    );

    await saveErrorTrackingTestResult(delivered);

    return { delivered };
  }

  async getEmailSettings(): Promise<EmailSettingsResponse> {
    return {
      ...(await loadEmailSettingsPublic()),
      ...(await this.secretSource("email", "NAKAMA_EMAIL_PASSWORD")),
      passwordMasked: null,
    };
  }

  async setEmailSettings(
    input: UpdateEmailSettingsRequest
  ): Promise<EmailSettingsResponse> {
    await saveEmailConfig(input);

    return this.getEmailSettings();
  }

  async setEmailSecret(password: string): Promise<EmailSettingsResponse> {
    const secrets = await this.writableSecrets(
      "email",
      ["NAKAMA_EMAIL_PASSWORD"],
      "This password is managed by the environment."
    );

    await secrets.save("global", "email", password);

    return this.getEmailSettings();
  }

  async getWebSearchSettings(): Promise<WebSearchSettingsResponse> {
    const settings = await loadWebSearchSettingsPublic();

    return {
      ...settings,
      ...(settings.provider
        ? await this.secretSource(
            `web-search:${settings.provider}`,
            WEB_SEARCH_PROVIDER_ENV_NAMES[settings.provider]
          )
        : { savedAvailable: false, source: "missing" as const }),
      apiKeyMasked: null,
    };
  }

  async setWebSearchSettings(
    input: UpdateWebSearchSettingsRequest
  ): Promise<WebSearchSettingsResponse> {
    const previous = await loadWebSearchSettingsPublic();
    await saveWebSearchConfig(input);

    if (
      previous.provider &&
      input.provider !== undefined &&
      input.provider !== previous.provider
    ) {
      await this.managedSecrets?.delete(
        "global",
        `web-search:${previous.provider}`
      );
    }

    // Sessions cache their resolved tool list, so the swap between hosted and
    // custom search only takes effect once they are rebuilt.
    this.sessions.invalidateAll();

    return this.getWebSearchSettings();
  }

  async setWebSearchSecret(
    provider: WebSearchProvider,
    apiKey: string
  ): Promise<WebSearchSettingsResponse> {
    if (!(this.managedSecrets && isWebSearchProvider(provider))) {
      throw new NakamaApiError("Invalid web search provider.", 400);
    }

    const name = `web-search:${provider}`;

    const secrets = await this.writableSecrets(name, [
      WEB_SEARCH_PROVIDER_ENV_NAMES[provider],
    ]);

    await secrets.save("global", name, apiKey);
    this.sessions.invalidateAll();

    return this.getWebSearchSettings();
  }

  async manageSettingSecret(
    kind: "email" | "web-search" | "composio",
    action: "clear" | "use-stored"
  ): Promise<
    EmailSettingsResponse | WebSearchSettingsResponse | ComposioSettingsResponse
  > {
    const secrets = this.requireManagedSecrets();

    const provider =
      kind === "web-search"
        ? (await loadWebSearchSettingsPublic()).provider
        : null;

    if (kind === "web-search" && !provider) {
      throw new NakamaApiError("Select a web search provider.", 400);
    }

    const name = kind === "web-search" ? `web-search:${provider}` : kind;

    const envNames =
      kind === "email"
        ? ["NAKAMA_EMAIL_PASSWORD"]
        : kind === "composio"
          ? ["COMPOSIO_API_KEY"]
          : provider
            ? [WEB_SEARCH_PROVIDER_ENV_NAMES[provider]]
            : [];

    if (action === "clear") {
      await secrets.delete("global", name);
    } else {
      await secrets.useStored("global", name, envNames);
    }

    if (kind === "composio") {
      this.composioService?.reloadConfiguration();

      return this.getComposioSettings();
    }

    if (kind === "web-search") {
      this.sessions.invalidateAll();

      return this.getWebSearchSettings();
    }

    return this.getEmailSettings();
  }

  async sendEmailTest(recipient: string): Promise<SendEmailTestResponse> {
    const config = await loadEmailConfig();

    if (!isEmailConfigComplete(config)) {
      throw new Error("Complete email settings before sending a test message.");
    }

    const to = recipient.trim();

    if (!to) {
      throw new Error("Recipient email is required.");
    }

    const sender = createSmtpSender(toMailboxConfig(config));

    const result = await sender.send({
      subject: "Nakama test email",
      text: "This is a test email from your Nakama deployment.",
      to,
    });

    return {
      messageId: result.messageId,
      ok: true,
      to,
    };
  }

  async saveAgentBrowserSettings(
    input: UpdateAgentBrowserSettingsRequest
  ): Promise<AgentBrowserStatusResponse> {
    await saveAgentBrowserConfig(input, this.requireManagedSecrets());

    return getAgentBrowserStatus();
  }

  /**
   * WhatsApp chats grouped by the number that wrote in. Only the worker's
   * chat file knows which number a session belongs to.
   */
  async listWhatsAppConversations(
    owner: ChannelOwner,
    access: ChatProfileAccess
  ): Promise<ListWhatsAppConversationsResponse> {
    this.assertChatProfileAccess(
      await this.requireProfile(owner.orgId, owner.profileId),
      access
    );

    const store = new ChannelSessionStore(
      join(getWhatsAppConfigDir(owner), "chat-sessions.json")
    );

    try {
      await store.load();
    } catch (error) {
      console.error("Could not read the WhatsApp chat file:", error);

      throw new NakamaApiError(
        "The WhatsApp conversation list could not be read.",
        500
      );
    }

    const settings = await loadWhatsAppSettingsPublic(owner);

    // ISO timestamps sort as plain strings.
    const newestFirst = (a: { updatedAt: string }, b: { updatedAt: string }) =>
      Number(a.updatedAt < b.updatedAt) - Number(a.updatedAt > b.updatedAt);

    const lookup = {
      sharedChannels: SHARED_HISTORY_CHANNELS,
      userId: access.user?.id ?? "",
    };

    // One read gets the newest open chats. A read by id scans all the
    // agent's WhatsApp chats, so it is kept for the ids this read misses: a
    // closed chat, or one older than the page.
    const recent = new Map(
      (
        await this.db.listSessionSummaries([owner.profileId], ["whatsapp"], {
          ...lookup,
          limit: MAX_WHATSAPP_CONVERSATION_SESSIONS,
        })
      ).map((session) => [session.id, session])
    );

    const conversations = new Map<string, WhatsAppConversation>();
    const listed = new Set<string>();
    let truncated = false;

    for (const [jid, record] of store
      .entries()
      .sort(([, a], [, b]) => newestFirst(a, b))) {
      const group = jid.endsWith("@g.us");

      const phone = group
        ? null
        : record.phone ||
          (jid.endsWith("@s.whatsapp.net") ? whatsAppUserDigits(jid) : "") ||
          null;

      const id = phone ?? jid;

      const conversation = conversations.get(id) ?? {
        group,
        id,
        name: phone ? settings.allowedPhoneDetails[phone]?.name || null : null,
        phone,
        sessions: [],
      };

      for (const sessionId of [
        record.sessionId,
        ...(record.sessionIds ?? []).toReversed(),
      ]) {
        if (listed.has(sessionId)) {
          continue;
        }

        if (listed.size >= MAX_WHATSAPP_CONVERSATION_SESSIONS) {
          truncated = true;
          break;
        }

        listed.add(sessionId);

        const session =
          recent.get(sessionId) ??
          (
            await this.db.listSessionSummaries(
              [owner.profileId],
              ["whatsapp"],
              {
                ...lookup,
                sessionId,
              }
            )
          )[0];

        if (session) {
          conversation.sessions.push(
            toSessionSummary(session, this.userConfig)
          );
        }
      }

      if (conversation.sessions.length > 0) {
        conversations.set(id, conversation);
      }
    }

    for (const conversation of conversations.values()) {
      conversation.sessions.sort(newestFirst);
    }

    return {
      conversations: [...conversations.values()].sort((a, b) =>
        newestFirst(a.sessions[0]!, b.sessions[0]!)
      ),
      truncated,
    };
  }

  async setWhatsAppSettings(
    orgId: ChannelConfigScope,
    input: UpdateWhatsAppSettingsRequest
  ): Promise<WhatsAppSettingsResponse> {
    const profileId = isChannelOwner(orgId)
      ? orgId.profileId
      : input.profileId?.trim();

    const resolvedProfileId =
      profileId === "default"
        ? await this.resolveSessionProfile(
            isChannelOwner(orgId) ? orgId.orgId : orgId!
          )
        : profileId;

    if (resolvedProfileId) {
      await this.requireProfile(
        isChannelOwner(orgId) ? orgId.orgId : orgId!,
        resolvedProfileId
      );
    }

    const save = () =>
      saveWhatsAppConfig(
        {
          ...(input.allowAnyone !== undefined && {
            // The route passes the body through, so only a real `true` opens the number.
            allowAnyone: input.allowAnyone === true,
          }),
          ...(input.allowedPhones !== undefined && {
            allowedPhones: input.allowedPhones,
          }),
          ...(input.allowedPhoneNames !== undefined && {
            allowedPhoneNames: input.allowedPhoneNames,
          }),
          ...(input.allowUnpairedGroupMembers !== undefined && {
            allowUnpairedGroupMembers: input.allowUnpairedGroupMembers,
          }),
          ...(input.phoneNumber !== undefined && {
            phoneNumber: input.phoneNumber.trim(),
          }),
          ...(resolvedProfileId !== undefined && {
            profileId: resolvedProfileId,
          }),
          ...(input.requireGroupMention !== undefined && {
            requireGroupMention: input.requireGroupMention,
          }),
          ...(input.singleMessageReplies !== undefined && {
            singleMessageReplies: input.singleMessageReplies === true,
          }),
        },
        orgId
      );

    return this.saveChannel("whatsapp", orgId, save);
  }

  // No worker restart: the worker reads config.ini on every message.
  async runAutomationPrompt(
    orgId: string,
    profileId: string,
    prompt: string,
    automationId?: string,
    automationRunId?: string,
    handlers?: Parameters<AgentChatSession["sendStream"]>[1],
    resume = false,
    deliveryChannel?: AutomationDeliveryChannel,
    run: Pick<StoredAutomation, "runAsUserId" | "toolLimit"> = {}
  ): Promise<string> {
    if (!this._providerConfigured) {
      throw new Error("Provider is not configured.");
    }

    // A person who left the org no longer lends their Composio sign-ins.
    const member = run.runAsUserId
      ? await this.db.getOrgMember(orgId, run.runAsUserId)
      : null;

    const userId = member?.userId;

    // Schedules and webhooks run as this person, so check them as a run by hand would.
    if (run.runAsUserId) {
      const user = await this.db.getUserById(run.runAsUserId);

      // A missing or disabled account, or one that left the org, is neither an org admin nor the agent's owner.
      const refusal = await automationRefusal(
        this.db,
        profileId,
        user && !user.disabledAt
          ? {
              isPlatformAdmin: user.isPlatformAdmin,
              orgRole: member?.role,
              userId,
            }
          : {}
      );

      // The reader may be an admin, so name the run-as person, not the reader.
      if (refusal) {
        throw new NakamaApiError(
          "This automation runs as a person who may not automate this agent. A person who may automate it must change its prompt, agent or delivery to take it over.",
          403
        );
      }
    }

    const savedSteps = automationRunId
      ? await this.db.listAutomationRunSteps(automationRunId)
      : [];

    const { chat, close, initialHistory } = await this.openOneShotChat(
      "automation",
      {
        context: { automationId, automationRunId },
        deliveryChannel,
        extraTools: this.automationRunHistoryTools,
        initialHistory: async (tools, toolContext) => {
          if (!resume || savedSteps.length === 0) {
            return;
          }

          const replay = await this.replayAutomationSteps(
            savedSteps,
            tools,
            toolContext
          );

          return replay.length
            ? [{ content: prompt, role: "user" }, ...replay]
            : undefined;
        },
        orgId,
        profileId,
        toolLimit: run.toolLimit,
        userId,
      }
    );

    let stepPosition = savedSteps.length;

    // Each call is saved as it starts and again with its result, so a restart
    // can continue from the last saved step. The insert runs synchronously up
    // to the SQLite write, so it lands before the tool does.
    const stepHandlers: typeof handlers = automationRunId
      ? {
          onChunk() {},
          ...handlers,
          onToolEnd: (event) => {
            this.db
              .completeAutomationRunStep(
                automationRunId,
                event.toolCallId,
                JSON.stringify(event.result) ?? "null",
                new Date().toISOString()
              )
              .catch(warnStepWrite);
            handlers?.onToolEnd?.(event);
          },
          onToolStart: (event) => {
            this.db
              .insertAutomationRunStep({
                args: JSON.stringify(event.input ?? {}),
                completedAt: null,
                position: stepPosition++,
                result: null,
                runId: automationRunId,
                startedAt: new Date().toISOString(),
                status: "running",
                toolCallId: event.toolCallId,
                toolGroupId: event.toolGroupId ?? null,
                toolName: event.tool,
              })
              .catch(warnStepWrite);
            handlers?.onToolStart?.(event);
          },
        }
      : handlers;

    try {
      return await chat.sendStream(
        initialHistory ? RESUME_AUTOMATION_PROMPT : prompt,
        stepHandlers ?? { onChunk() {} }
      );
    } finally {
      close();
    }
  }

  /**
   * Builds a chat for a turn outside any session: the profile's prompt and
   * tools as the kind allows, and a fresh ACP process that `close` ends.
   * `initialHistory` gets the tools and context, as a resumed run replays
   * its saved tool calls with them; the history it built comes back too.
   */
  private async openOneShotChat(
    kind: OneShotKind,
    input: {
      context?: Pick<
        ToolContext,
        | "agentDepth"
        | "automationId"
        | "automationRunId"
        | "callerPlugin"
        | "clientOrigin"
        | "sessionId"
        | "sharedDir"
      >;
      /** A sub-agent keeps the check of the chat that started it. */
      canReadOrganizationKnowledge?: ToolContext["canReadOrganizationKnowledge"];
      deliveryChannel?: AutomationDeliveryChannel;
      extraTools?: ToolDefinition[];
      initialHistory?: (
        tools: ToolDefinition[],
        toolContext: ToolContext
      ) => Promise<ChatMessage[] | undefined>;
      orgId: string;
      orgRole?: OrgRole | null;
      profileId: string;
      toolLimit?: AutomationToolLimit;
      userId?: string | null;
    }
  ): Promise<{
    chat: AgentChatSession;
    close: () => void;
    initialHistory: ChatMessage[] | undefined;
  }> {
    const { orgId, profileId, userId } = input;
    const policy = turnPolicy(kind);
    const orgRole = policy.orgRole ?? input.orgRole;
    const profile = await this.requireExecutionProfile(orgId, profileId);

    // An ACP agent runs its own tools, past the read-only gate.
    if (policy.tools?.readOnly && profile.acpAgent) {
      throw new NakamaApiError(
        "An ACP agent profile cannot be rerun read-only.",
        409
      );
    }

    const tools = policy.tools
      ? [
          ...(await this.resolveProfileTools(profile, kind, {
            toolLimit: input.toolLimit,
            userId,
          })),
          ...(input.extraTools ?? []),
        ]
      : [];

    const { systemPrompt, soulActive } = await this.resolveProfileSystemPrompt(
      orgId,
      profileId,
      profile.systemPrompt,
      orgRole
    );

    const userTimezone = await this.getUserTimezone();
    const userContext = await this.loadUserContextForUser(orgId, userId);

    // Group chats are owner-only, so their turns use the caller's live access.
    const memberOnlyKnowledge = orgRole === "member" && kind !== "group_member";

    const knowledgeContext = this.knowledgeToolContext(
      orgId,
      profileId,
      memberOnlyKnowledge ? null : userId
    );

    const toolContext = buildToolExecutionContext({
      ...input.context,
      ...knowledgeContext,
      assertCanStartLlmTurn: this.llmTurnQuotaCheckerFor(orgId),
      canReadOrganizationKnowledge:
        input.canReadOrganizationKnowledge ??
        knowledgeContext.canReadOrganizationKnowledge,
      orgId,
      orgRole: orgRole ?? undefined,
      profileId,
      recordTurnUsage: this.turnUsageRecorderFor(orgId),
      userId: userId ?? undefined,
    });

    // Before the harness: a replay that throws must not leave ACP tool access.
    const initialHistory = await input.initialHistory?.(tools, toolContext);

    const acpKey = oneShotAcpKey(profile);

    // The harness registers ACP tool access, and the caller gets `close` only
    // on return, so a throw from here on must end the run itself.
    try {
      const harness = this.createHarnessForProfile(
        profile,
        profile.model,
        userId ?? undefined,
        acpKey,
        { context: toolContext, tools }
      );

      const chat = createAgentChatSession(harness, {
        channel: policy.channel,
        deliveryChannel: input.deliveryChannel,
        enableToolLoop: policy.tools !== null,
        initialHistory,
        soul: soulActive,
        systemPrompt: withTurnInstructions(systemPrompt, policy.instructions),
        toolContext,
        tools,
        userContext,
        userTimezone,
      });

      return { chat, close: () => endOneShotAcp(acpKey), initialHistory };
    } catch (error) {
      endOneShotAcp(acpKey);
      throw error;
    }
  }

  /**
   * Rebuilds the tool calls an interrupted run already made. A call cut in the
   * middle runs again only for known read-only tools; any other tool is never
   * repeated, and the model is told it was interrupted.
   */
  private async replayAutomationSteps(
    steps: StoredAutomationRunStepRecord[],
    tools: ToolDefinition[],
    toolContext: ToolContext
  ): Promise<ChatMessage[]> {
    const messages: ChatMessage[] = [];
    const groups = new Map<string, StoredAutomationRunStepRecord[]>();

    for (const step of steps) {
      const key = step.toolGroupId ?? step.toolCallId;
      groups.set(key, [...(groups.get(key) ?? []), step]);
    }

    for (const [toolGroupId, group] of groups) {
      const results: ChatMessage[] = [];

      for (const step of group) {
        let result = step.result;

        if (step.status !== "completed" || result === null) {
          const value =
            REPLAYABLE_TOOL_NAMES.has(step.toolName) &&
            tools.some((item) => item.name === step.toolName)
              ? await executeToolCall(
                  tools,
                  {
                    arguments: parseAutomationToolArguments(step.args),
                    id: step.toolCallId,
                    name: step.toolName,
                  },
                  toolContext
                )
              : {
                  error:
                    "Interrupted: the server restarted while this tool was running. It was not run again; check whether it took effect before repeating it.",
                };

          result = JSON.stringify(value) ?? "null";
          await this.db.completeAutomationRunStep(
            step.runId,
            step.toolCallId,
            result,
            new Date().toISOString()
          );
        }

        results.push({
          content: result,
          name: step.toolName,
          role: "tool",
          toolCallId: step.toolCallId,
          toolGroupId,
        });
      }

      messages.push(
        {
          content: "",
          role: "assistant",
          toolCalls: group.map((step) => ({
            arguments: parseAutomationToolArguments(step.args),
            id: step.toolCallId,
            name: step.toolName,
          })),
        },
        ...results
      );
    }

    return messages;
  }

  async resolvePluginExecutionTools(
    orgId: string,
    profileId: string
  ): Promise<ToolDefinition[]> {
    const profile = await this.requireExecutionProfile(orgId, profileId);

    const tools = await this.resolveProfileTools(profile, "plugin_workflow");

    return partitionTools(tools).localTools;
  }

  /**
   * `userId` is the person the answers go to. Without one, the tools get
   * member access, as a shared chat or a member-level run should.
   */
  private knowledgeToolContext(
    orgId: string,
    profileId: string,
    userId?: string | null
  ): ToolContext {
    return {
      ...this.memoryBackend.toolContext(orgId, profileId),
      // Read on each search, so a role change applies to an open chat.
      canReadOrganizationKnowledge: async () => {
        const [organization, user, member] = await Promise.all([
          this.db.getOrganizationById(orgId),
          userId ? this.db.getUserById(userId) : null,
          userId ? this.db.getOrgMember(orgId, userId) : null,
        ]);

        return canReadOrgSharedSet(
          { isPlatformAdmin: user?.isPlatformAdmin, orgRole: member?.role },
          organization
        );
      },
      listPublishedKnowledgeDocuments: async () => {
        await this.requireProfile(orgId, profileId);

        return this.profileService.listPublishedKnowledgeBaseDocuments(orgId);
      },
      readPublishedSkillFile: async (publicationId, filePath, maxBytes) => {
        await this.requireProfile(orgId, profileId);

        return this.skills.readPublishedSkillFileForProfile(
          orgId,
          profileId,
          publicationId,
          filePath,
          maxBytes
        );
      },
    };
  }

  buildPluginToolContext(
    orgId: string,
    context: {
      profileId: string;
      runId: string;
      workflowId: string;
    }
  ): ToolContext {
    return buildToolExecutionContext({
      ...this.knowledgeToolContext(orgId, context.profileId),
      assertCanStartLlmTurn: this.llmTurnQuotaCheckerFor(orgId),
      orgId,
      orgRole: "member",
      profileId: context.profileId,
      recordTurnUsage: this.turnUsageRecorderFor(orgId),
      workflowId: context.workflowId,
      workflowRunId: context.runId,
    });
  }

  async runPluginSummarize(
    orgId: string,
    profileId: string,
    prompt: string,
    receiptBag: AgentJsonRecord,
    signal?: AbortSignal
  ): Promise<string> {
    if (!this._providerConfigured) {
      throw new Error("Provider is not configured.");
    }

    const { chat, close } = await this.openOneShotChat("plugin_summarize", {
      orgId,
      profileId,
    });

    try {
      const userMessage = [
        "Workflow receipts (only source of truth — do not invent values):",
        "```json",
        JSON.stringify(receiptBag, null, 2),
        "```",
        "",
        prompt.trim(),
      ].join("\n");

      return await chat.sendStream(userMessage, { onChunk() {} }, { signal });
    } finally {
      close();
    }
  }

  /**
   * Sends a saved case's input once to its profile's current config. Tools
   * outside the read-only list refuse instead of running. Throws only when the
   * run is refused; a run that fails, ends early or gives no reply resolves
   * with `error`.
   */
  async runRegressionCase(input: {
    input: string;
    orgId: string;
    profileId: string;
    /** The caller's request; it ends the run when the caller goes away. */
    signal?: AbortSignal;
    userId: string;
  }): Promise<
    { error: string; output: null } | { error: null; output: string }
  > {
    // The deadline and the caller's signal cover setup too, so a hung tool or
    // prompt lookup cannot hold the request and the case lock open.
    const timeout = AbortSignal.timeout(REGRESSION_RERUN_TIMEOUT_MS);
    const signals = { caller: input.signal, timeout };

    const signal = input.signal
      ? AbortSignal.any([input.signal, timeout])
      : timeout;

    // Setup or a harness that ignores the signal is not waited for.
    const aborted = whenAborted(signal);

    // This refuses an ACP agent profile first, which needs no provider.
    const opening = this.openOneShotChat("regression_rerun", {
      orgId: input.orgId,
      profileId: input.profileId,
      userId: input.userId,
    });

    // A chat that opens after the run gave up still ends its ACP access.
    opening.then(
      ({ close }) => {
        if (signal.aborted) {
          close();
        }
      },
      (error) => {
        if (signal.aborted) {
          console.error("Regression rerun setup failed after it ended:", error);
        }
      }
    );

    let opened: Awaited<typeof opening>;

    try {
      opened = await Promise.race([opening, aborted]);
    } catch (error) {
      // Setup refused the run, as for an ACP profile or a missing profile.
      if (!signal.aborted) {
        throw error;
      }

      return { error: regressionRerunError(error, signals), output: null };
    }

    const { chat, close } = opened;

    if (!this._providerConfigured) {
      close();
      throw new NakamaApiError("Provider is not configured.", 409);
    }

    try {
      const sent = chat.sendStream(input.input, { onChunk() {} }, { signal });

      sent.catch(() => undefined);

      const reply = (await Promise.race([sent, aborted])).trim();

      // No reply is no answer to judge, so the run is stored as failed.
      if (!reply) {
        return { error: "The rerun ended with no reply.", output: null };
      }

      return { error: null, output: reply };
    } catch (error) {
      return { error: regressionRerunError(error, signals), output: null };
    } finally {
      close();
    }
  }

  runSubAgentPrompt(input: SubAgentRunInput): Promise<SubAgentRunResult> {
    return this.runOneShotTurn(input, "sub_agent", () => []);
  }

  /** One member's turn in an agent group chat; `signal` stops it mid-reply. */
  runGroupTurn(input: GroupTurnRunInput): Promise<SubAgentRunResult> {
    return this.runOneShotTurn(input, "group_member", (turnActive) => [
      {
        ...groupMemoryTool,
        async run(
          toolInput: Parameters<typeof groupMemoryTool.run>[0],
          context: ToolContext
        ) {
          // The reply is already saved, so a late write would lose its notice.
          if (!turnActive()) {
            throw new Error("This group turn has ended.");
          }

          const result = await groupMemoryTool.run(toolInput, context);

          if (result.change) {
            input.onGroupMemoryChange?.(result.change);
          }

          return result;
        },
      },
    ]);
  }

  /**
   * A single tool-using turn outside a chat session, for a sub-agent or a group
   * member. It ends on a reply, on the timeout, or when `input.signal` aborts,
   * which rejects with the abort reason.
   */
  private async runOneShotTurn(
    input: SubAgentRunInput &
      Partial<Pick<GroupTurnRunInput, "sharedDir" | "signal">>,
    kind: "group_member" | "sub_agent",
    /** Extra tools for this kind of turn, told whether the turn still runs. */
    extraTools: (turnActive: () => boolean) => ToolDefinition[]
  ): Promise<SubAgentRunResult> {
    const startedAt = Date.now();

    if (!this._providerConfigured) {
      return failSubAgentResult("Provider is not configured.");
    }

    const task = input.task.trim();

    if (!task) {
      return failSubAgentResult("task is required.");
    }

    const timeoutMs = clampSubAgentTimeout(input.timeoutMs);

    // Tools may refuse work once the turn has ended, as with a provider that
    // ignores the abort and keeps calling them.
    let turnActive = true;

    const { chat, close } = await this.openOneShotChat(kind, {
      canReadOrganizationKnowledge: input.canReadOrganizationKnowledge,
      context: {
        agentDepth: input.agentDepth,
        callerPlugin: input.callerPlugin,
        clientOrigin: input.clientOrigin,
        sessionId: input.sessionId,
        sharedDir: input.sharedDir,
      },
      extraTools: extraTools(() => turnActive),
      orgId: input.orgId,
      orgRole: input.orgRole,
      profileId: input.profileId,
      userId: input.userId,
    });

    const timeout = AbortSignal.timeout(timeoutMs);
    let reply: string;

    // Everything after the chat exists sits in this try, so a throwing
    // activity callback still ends the ACP run and clears its tool access.
    try {
      const prompt = buildSubAgentPrompt(task, input.context);
      const reported = new Set<string>();

      const emitOnce = (label: string) => {
        if (!reported.has(label)) {
          reported.add(label);
          input.onActivity?.(label);
        }
      };

      input.onActivity?.("Starting…");

      const signal = input.signal
        ? AbortSignal.any([input.signal, timeout])
        : timeout;

      const sent = chat.sendStream(
        prompt,
        {
          onChunk: (chunk) => {
            input.onText?.(chunk);
            emitOnce("Writing answer…");
          },
          onThinking: () => emitOnce("Planning…"),
          onToolStart: (event) => {
            input.onActivity?.(
              formatToolActivityLabel(event.tool, event.input)
            );
          },
        },
        { signal }
      );

      // A harness that ignores the signal is not waited for.
      const aborted = whenAborted(signal);

      // The loser of the race below settles later with no one listening.
      sent.catch(() => undefined);

      // A stopped or timed-out turn's ACP process is stopped here too, not left running.
      reply = (await Promise.race([sent, aborted])).trim();
    } catch (error) {
      if (!timeout.aborted) {
        // A Stop is not a failure.
        if (!input.signal?.aborted) {
          console.error(
            `[${kind}] fail org=${input.orgId} profile=${input.profileId} durationMs=${Date.now() - startedAt} reason=error`,
            error
          );
        }

        throw error;
      }

      console.info(
        `[${kind}] timeout org=${input.orgId} profile=${input.profileId} durationMs=${Date.now() - startedAt}`
      );

      return buildSubAgentResult("timeout", "", "Sub-agent timed out.");
    } finally {
      turnActive = false;
      close();
    }

    const durationMs = Date.now() - startedAt;

    if (!reply) {
      console.info(
        `[${kind}] fail org=${input.orgId} profile=${input.profileId} durationMs=${durationMs} reason=empty_reply`
      );

      return buildSubAgentResult(
        "fail",
        "",
        "Sub-agent returned no final reply."
      );
    }

    console.info(
      `[${kind}] success org=${input.orgId} profile=${input.profileId} durationMs=${durationMs}`
    );

    return buildSubAgentResult("success", reply);
  }

  private requireAutomationRunner(): AutomationRunner {
    if (!this.automationRunner) {
      throw new Error("Automation runner is not configured.");
    }

    return this.automationRunner;
  }

  async runAutomation(...args: Parameters<AutomationRunner["run"]>) {
    return this.requireAutomationRunner().run(...args);
  }

  startAutomationFromWebhook(
    ...args: Parameters<AutomationRunner["startFromWebhook"]>
  ) {
    return this.requireAutomationRunner().startFromWebhook(...args);
  }

  get providerConfigured(): boolean {
    return this._providerConfigured;
  }

  async createSession(
    orgId: string,
    channel: AgentChannel,
    profileId?: string,
    userId?: string | null,
    options?: CreateSessionOptions
  ): Promise<string> {
    const resolvedProfileId = await this.resolveSessionProfile(
      orgId,
      profileId
    );

    const profile = await this.requireExecutionProfile(
      orgId,
      resolvedProfileId
    );

    this.assertChatProfileAccess(profile, {
      ...options,
      user: userId ? { id: userId } : undefined,
    });

    const sessionId = nanoid();
    const modelOverride = this.normalizeSessionModelOverride(options?.model);
    const cognito = options?.cognito;

    const record: StoredSessionRecord = {
      agentQuestionnaire: null,
      agentTodos: [],
      channel,
      codingAgent: await codingAgentForNewChat(channel, options),
      codingProjectRoot: options?.codingProjectRoot ?? null,
      codingWorkspaceRoot: options?.codingWorkspaceRoot ?? null,
      createdAt: new Date().toISOString(),
      id: sessionId,
      model: modelOverride,
      parentSessionId: options?.parentSessionId ?? null,
      permissionMode: options?.permissionMode ?? null,
      profileId: resolvedProfileId,
      thinkingEffort: options?.thinkingEffort ?? null,
      title: options?.title ?? null,
      userId: userId ?? null,
    };

    // A cognito session skips this row on purpose. Without it there is nothing
    // for session_messages to hang off, so the conversation cannot be
    // persisted even by a path that forgets to check.
    if (!cognito) {
      await this.db.upsertSession(record);
    }

    // A Code chat never runs on the profile's agent.
    if (profile.acpAgent && channel !== "code") {
      // Keep the agent the user already configured on this draft.
      adoptAcpDraftSession(
        acpDraftKey(orgId, resolvedProfileId),
        `${orgId}:${sessionId}`
      );
    }

    // A stored chat is built on its first use, from this row.
    if (cognito) {
      await this.sessions.openCognito(record, orgId);
    }

    return sessionId;
  }

  /**
   * A chat a sub_agent run happens in, nested under the chat that started it
   * so the user can open and continue it. One level deep, like sub_agent.
   */
  async createChildSession(
    parentSessionId: string,
    orgId: string,
    title: string,
    access: Pick<CreateSessionOptions, "isPlatformAdmin" | "orgRole">,
    /**
     * Starts the child's turn before another sub-agent may take its place.
     * Resolves false when the turn did not start.
     */
    start?: (sessionId: string) => Promise<boolean>
  ): Promise<string> {
    if (this.sessions.isCognito(parentSessionId)) {
      throw new NakamaApiError("A cognito chat cannot start other chats.", 400);
    }

    const parent = await this.getSessionRecordForOrg(parentSessionId, orgId);

    if (!parent) {
      throw new NakamaApiError("Session not found.", 404);
    }

    if (sessionKind(parent) === "child") {
      throw new NakamaApiError(
        "A chat started from another chat cannot start more chats.",
        400
      );
    }

    const inherited = inheritFrom(parent, "child");

    // Web even under a Telegram or Discord chat: no bot chat is bound to the
    // child, so the user opens it from Recents. A code or CLI chat's child
    // keeps its parent's channel: same tools and access rules, in the same
    // project folder.
    return await this.withChildSessionRoom(parentSessionId, async () => {
      const sessionId = await this.createSession(
        orgId,
        parent.channel === "code" || parent.channel === "cli"
          ? parent.channel
          : "web",
        inherited.profileId,
        inherited.userId,
        {
          ...access,
          codingProjectRoot: inherited.codingProjectRoot ?? undefined,
          codingWorkspaceRoot: inherited.codingWorkspaceRoot ?? undefined,
          model: inherited.model,
          parentSessionId,
          permissionMode: inherited.permissionMode,
          thinkingEffort: inherited.thinkingEffort,
          title,
        }
      );

      // A child that never started would hold a place under the cap.
      const close = () =>
        this.db.updateSessionClosedAt(sessionId, new Date().toISOString());

      try {
        if ((await start?.(sessionId)) === false) {
          await close();
        }
      } catch (error) {
        await close();

        throw error;
      }

      return sessionId;
    });
  }

  /**
   * Checks the cap, then runs `open` before another sub-agent of the same
   * parent may check it. Pass the work that starts the turn, so a parallel
   * call counts it. `ownId` is a chat being continued, so it does not count.
   */
  async withChildSessionRoom<T>(
    parentSessionId: string,
    open: () => Promise<T>,
    ownId?: string
  ): Promise<T> {
    // sub_agent calls in one step run in parallel, and each would count the
    // others before any of them is saved.
    const previous =
      this.childSessionLocks.get(parentSessionId) ?? Promise.resolve();

    const current = previous
      .catch(() => undefined)
      .then(async () => {
        await this.assertChildSessionRoom(parentSessionId, ownId);

        return await open();
      });

    // The turn is marked running before its slow setup, so the next call may
    // check the cap after a deadline even when this start has not settled.
    let timer: ReturnType<typeof setTimeout> | undefined;

    const held = Promise.race([
      current.then(
        () => undefined,
        () => undefined
      ),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, CHILD_SESSION_LOCK_MS);
      }),
    ]).finally(() => clearTimeout(timer));

    this.childSessionLocks.set(parentSessionId, held);

    try {
      return await current;
    } finally {
      clearTimeout(timer);

      if (this.childSessionLocks.get(parentSessionId) === held) {
        this.childSessionLocks.delete(parentSessionId);
      }
    }
  }

  /**
   * Branches never count. In Code mode the cap is on running sub-agents: a
   * finished one uses no model calls and no process, and a code chat has no
   * close_session. Other chats count open ones, so a closed one must also
   * fit before it opens again.
   */
  private async assertChildSessionRoom(
    parentSessionId: string,
    ownId?: string
  ): Promise<void> {
    const parent = await this.db.getSession(parentSessionId);

    if (!parent) {
      throw new NakamaApiError("Session not found.", 404);
    }

    const code = parent.channel === "code";

    const children = await this.db.listChildSessions(parentSessionId);

    // An open chat continued outside Code mode already has its place, as
    // before the cap counted continued chats.
    if (
      !code &&
      children.some((child) => child.id === ownId && !child.closedAt)
    ) {
      return;
    }

    const counted = children.filter(
      (child) =>
        sessionKind(child) === "child" &&
        child.id !== ownId &&
        (code ? sessionTurnRegistry.isActive(child.id) : !child.closedAt)
    );

    if (counted.length >= MAX_CHILD_SESSIONS) {
      throw new NakamaApiError(
        code
          ? `This chat already has ${MAX_CHILD_SESSIONS} sub-agents running. Wait for one to finish.`
          : `This chat already has ${MAX_CHILD_SESSIONS} open chats.`,
        400
      );
    }
  }

  /**
   * Any other chat belongs to the user who started it. A chat that sub_agent
   * started under a shared chat is shared too, though it is a web chat.
   * Platform admins may open any chat for support; everyone else gets the
   * same 404 as a missing session, so holding another user's session id
   * reveals nothing.
   */
  private async assertSessionOwner(
    record: StoredSessionRecord,
    access: ChatProfileAccess
  ): Promise<void> {
    if (
      access.isPlatformAdmin ||
      isSharedHistory(record) ||
      (access.user && record.userId === access.user.id)
    ) {
      return;
    }

    if (await this.isChildOfSharedChat(record)) {
      return;
    }

    throw new NakamaApiError("Session not found", 404);
  }

  /** The caller already scoped `record` to the org; its parent is in it too. */
  private async isChildOfSharedChat(
    record: StoredSessionRecord
  ): Promise<boolean> {
    const parent =
      record.parentSessionId && sessionKind(record) === "child"
        ? await this.db.getSession(record.parentSessionId)
        : null;

    return parent !== null && isSharedHistory(parent);
  }

  async assertSessionProfileAccess(
    sessionId: string,
    orgId: string,
    access: ChatProfileAccess,
    options: {
      localClient?: boolean;
      /** For a code chat: is its project still saved in Code mode? */
      codeProjectSaved?: (root: string) => Promise<boolean>;
    } = {}
  ): Promise<void> {
    const record = await this.getSessionRecordForOrg(sessionId, orgId);

    // A missing session is left to the route, which still answers 404.
    if (record) {
      this.assertChatProfileAccess(
        await this.requireProfile(orgId, record.profileId),
        access
      );
      await this.assertSessionOwner(record, access);

      const isCode = record.channel === "code";

      // A coding agent runs a CLI on the server's computer with its own tools.
      if (record.codingAgent && !access.isPlatformAdmin) {
        throw new NakamaApiError(
          "Only a platform admin can use coding agents.",
          403
        );
      }

      // Only the local CLI can set this folder, so only it can run tools there.
      // A code chat is the exception: an admin in desktop Code mode.
      if (
        options.localClient === false &&
        record.codingWorkspaceRoot &&
        !(isCode && access.orgRole === "admin" && isDesktopCodeMode())
      ) {
        throw new NakamaApiError(
          isCode
            ? access.orgRole === "admin"
              ? "Turn on Code mode in the desktop app to continue this chat."
              : "Only admins can continue Code mode chats."
            : "This chat runs in a local folder. Continue it from the CLI.",
          403
        );
      }

      if (
        isCode &&
        options.codeProjectSaved &&
        !(
          record.codingWorkspaceRoot &&
          (await options.codeProjectSaved(
            record.codingProjectRoot ?? record.codingWorkspaceRoot
          ))
        )
      ) {
        throw new NakamaApiError(
          "This project is gone or no longer in Code mode.",
          409
        );
      }
    }
  }

  /** Throws 403 when the caller cannot use the profile in chat. */
  async assertProfileChatAccess(
    orgId: string,
    profileId: string,
    access: ChatProfileAccess
  ): Promise<void> {
    this.assertChatProfileAccess(
      await this.requireProfile(orgId, profileId),
      access
    );
  }

  /**
   * Whether saving this session as a case would move a private chat out of its
   * owner's hands. Shared messaging history stays team-visible.
   */
  async sessionHistoryPrivacy(
    record: StoredSessionRecord
  ): Promise<{ isPrivate: boolean; ownerUserId: string | null }> {
    if (isSharedHistory(record) || (await this.isChildOfSharedChat(record))) {
      return { isPrivate: false, ownerUserId: null };
    }

    return { isPrivate: true, ownerUserId: record.userId ?? null };
  }

  async readChatAttachment(
    orgId: string,
    attachmentId: string,
    access: ChatProfileAccess,
    options: { preview?: boolean; render?: "markdown" } = {}
  ): Promise<LoadedAttachmentBytes | null> {
    const record = await this.db.getAttachment(attachmentId);

    if (
      !record ||
      record.orgId !== orgId ||
      (record.kind !== "image" && record.kind !== "document")
    ) {
      return null;
    }

    this.assertChatProfileAccess(
      await this.requireProfile(orgId, record.profileId),
      access
    );

    const sessionRecord = record.sessionId
      ? await this.getSessionRecordForOrg(record.sessionId, orgId)
      : this.sessions.cognitoByAttachment(attachmentId);

    if (!sessionRecord) {
      return null;
    }

    await this.assertSessionOwner(sessionRecord, access);

    const renderWord =
      options.render === "markdown" &&
      (isDocxFile(record.filename ?? "", record.mediaType) ||
        isLegacyDocFile(record.filename ?? "", record.mediaType));

    if (options.preview && !renderWord && record.sizeBytes > 8 * 1024 * 1024) {
      throw new NakamaApiError(
        "This file exceeds the 8 MB preview limit. Download it instead.",
        413
      );
    }

    const attachment = await createAttachmentLoader(this.db, {
      orgId,
      profileId: record.profileId,
      sessionId: sessionRecord.id,
      isCognitoAttachmentOwned: (id) =>
        this.sessions.cognitoByAttachment(id)?.id === sessionRecord.id,
    })(attachmentId);

    if (attachment && renderWord) {
      const markdown = await convertDocxToMarkdown(
        Buffer.from(attachment.bytes)
      );

      const bytes = Buffer.from(markdown, "utf8");

      if (bytes.byteLength > 8 * 1024 * 1024) {
        throw new NakamaApiError("Preview exceeds the byte limit.", 413);
      }

      return { ...attachment, bytes, mediaType: "text/markdown" };
    }

    return attachment;
  }

  private assertChatProfileAccess(
    profile: StoredProfileRecord,
    access: ChatProfileAccess
  ): void {
    const refusal = chatProfileRefusal(profile, access);

    if (refusal) {
      throw new NakamaApiError(refusal, 403);
    }
  }

  private async deleteAttachment(
    attachment: Pick<StoredAttachmentRecord, "id" | "orgId" | "profileId">
  ): Promise<void> {
    await deleteAttachmentBytes(
      attachment.orgId ?? "",
      attachment.profileId,
      attachment.id
    );
    await this.db.deleteAttachment(attachment.id);
  }

  private clearSessionState(sessionId: string): void {
    this.superNakamaSessionState.clearSession(sessionId);
    this.agentTodoState.clearSession(sessionId);
    this.agentQuestionnaireState.clearSession(sessionId);
    this.agentPlanState.clearSession(sessionId);
  }

  /**
   * Cognito attachments carry a null session_id, so the tracked ids are the
   * only handle on them. Runs when the session is deleted and when an idle
   * one is evicted.
   */
  private async purgeEphemeralAttachments(
    entry: EphemeralSession
  ): Promise<void> {
    entry.session.clear();
    this.clearSessionState(entry.record.id);

    for (const attachmentId of entry.attachmentIds) {
      const attachment = await this.db.getAttachment(attachmentId);

      if (attachment) {
        await this.deleteAttachment(attachment);
      }
    }
  }

  /**
   * A hard restart drops the in-memory map before its entries can be evicted,
   * which leaves attachment rows and files nothing will ever claim.
   */
  async sweepEphemeralAttachments(): Promise<number> {
    const leftovers = await this.db.listEphemeralAttachments();

    for (const attachment of leftovers) {
      await this.deleteAttachment(attachment);
    }

    return leftovers.length;
  }

  async getSessionTodos(
    sessionId: string,
    orgId: string
  ): Promise<AgentTodo[] | null> {
    return (await this.getSessionRecordForOrg(sessionId, orgId))
      ? this.agentTodoState.listActive(sessionId)
      : null;
  }

  async getSessionQuestionnaire(
    sessionId: string,
    orgId: string
  ): Promise<AgentQuestionnaire | null> {
    return (await this.getSessionRecordForOrg(sessionId, orgId))
      ? this.agentQuestionnaireState.get(sessionId)
      : null;
  }

  async enterSessionPlanMode(
    sessionId: string,
    orgId: string,
    action: SessionPlanAction = { action: "enter" }
  ) {
    if (!sessionTurnRegistry.beginTurn(sessionId).started) {
      throw new NakamaApiError("A response is already in progress.", 409);
    }

    try {
      const record = await this.getSessionRecordForOrg(sessionId, orgId);
      const state = await this.getSessionPlanReview(sessionId, orgId);

      if (!(record && state)) {
        throw new NakamaApiError("Plan mode requires a Code chat.", 400);
      }

      if (action.action === "enter" && state.mode === "plan") {
        return state;
      }

      if (
        action.action !== "enter" &&
        (state.mode !== "plan" || state.revision !== action.revision)
      ) {
        throw new NakamaApiError("The plan changed. Review it again.", 409);
      }

      if (
        action.action === "review" &&
        (!planIsComplete(record, await this.db.getSessionPlan(sessionId)) ||
          (await this.agentQuestionnaireState.get(sessionId)))
      ) {
        throw new NakamaApiError(
          "Finish the plan and answer the pending questions before review.",
          409
        );
      }

      const cancel = action.action === "cancel";

      const next = {
        ...state,
        ...NOT_APPROVED,
        mode: cancel ? ("build" as const) : ("plan" as const),
        ready: action.action === "review",
        revision: cancel ? state.revision + 1 : state.revision,
      };

      if (
        !(await this.db.updateSessionPlanReview(
          sessionId,
          state,
          next,
          cancel ? null : undefined
        ))
      ) {
        throw new NakamaApiError("The plan changed. Try again.", 409);
      }

      if (cancel) {
        this.agentPlanState.clearSession(sessionId);
        await this.agentQuestionnaireState.clear(sessionId);
      }

      return next;
    } finally {
      sessionTurnRegistry.cancelTurn(sessionId);
    }
  }

  async getSessionPlanReview(sessionId: string, orgId: string) {
    const record = await this.getSessionRecordForOrg(sessionId, orgId);

    if (record?.channel !== "code" || !record.codingWorkspaceRoot) {
      return;
    }

    return (await this.db.getSessionPlanReview(sessionId)) ?? undefined;
  }

  /** Null when the session is missing or not a Code chat. */
  async getSessionPlan(
    sessionId: string,
    orgId: string
  ): Promise<string | null> {
    const record = await this.getSessionRecordForOrg(sessionId, orgId);

    return record?.channel === "code"
      ? this.agentPlanState.get(sessionId)
      : null;
  }

  /** False when the session is missing or not a Code chat. */
  async saveSessionPlan(
    sessionId: string,
    orgId: string,
    plan: string,
    revision: number | undefined
  ): Promise<boolean> {
    const record = await this.getSessionRecordForOrg(sessionId, orgId);

    if (record?.channel !== "code") {
      return false;
    }

    if (revision === undefined) {
      return (await this.agentPlanState.write(sessionId, plan)) !== null;
    }

    if (!sessionTurnRegistry.beginTurn(sessionId).started) {
      throw new NakamaApiError("A response is already in progress.", 409);
    }

    try {
      const state = await this.db.getSessionPlanReview(sessionId);

      if (!state || state.mode !== "plan" || revision !== state.revision) {
        throw new NakamaApiError("The plan changed. Review it again.", 409);
      }

      const ready =
        planIsComplete(record, plan) &&
        !(await this.agentQuestionnaireState.get(sessionId));

      if (
        !(await this.db.updateSessionPlanReview(
          sessionId,
          state,
          {
            ...state,
            ready,
            revision: state.revision + 1,
          },
          plan
        ))
      ) {
        throw new NakamaApiError("The plan changed. Review it again.", 409);
      }

      this.agentPlanState.clearSession(sessionId);

      return true;
    } finally {
      sessionTurnRegistry.cancelTurn(sessionId);
    }
  }

  async getSessionMessages(
    sessionId: string,
    orgId: string,
    options?: { persistedOnly?: boolean }
  ): Promise<{
    channel: AgentChannel;
    codingAgent: CodingAgentId | null;
    codingWorkspaceRoot?: string | null;
    messages: ChatMessage[];
    messageMeta: Array<{ id: string; seq: number; createdAt: string }>;
    contextUsage: ChatContextUsage | null;
    model: string | null;
    profileId: string;
    thinkingEffort: ThinkingEffort | null;
  } | null> {
    const record = await this.getSessionRecordForOrg(sessionId, orgId);

    if (!record) {
      return null;
    }

    const channel = parseAgentChannel(record.channel);

    if (!channel) {
      return null;
    }

    const session = {
      channel,
      codingAgent: record.codingAgent?.agent ?? null,
      codingWorkspaceRoot:
        channel === "cli" ? (existingCodingRoot(record) ?? null) : undefined,
      model: record.model,
      profileId: record.profileId,
      thinkingEffort: record.thinkingEffort ?? null,
    };

    // Live history is the only history a cognito session has, so it answers
    // here whether or not a turn is in flight.
    if (
      this.sessions.isCognito(sessionId) ||
      (!options?.persistedOnly && sessionTurnRegistry.isActive(sessionId))
    ) {
      const liveSession =
        this.sessions.peek(sessionId) ??
        (await this.sessions.get(sessionId, orgId));

      if (liveSession) {
        const history = liveSession.getHistory();

        const startedAt =
          sessionTurnRegistry.getStatus(sessionId).startedAt ??
          new Date().toISOString();

        return {
          ...session,
          contextUsage: liveSession.getContextUsage(),
          messageMeta: history.map((_, index) => ({
            createdAt: startedAt,
            id: `live-${index}`,
            seq: index,
          })),
          messages: [...history],
        };
      }
    }

    const storedMessages = await this.db.listMessagesForSession(sessionId);
    const cached = this.sessions.peek(sessionId);

    // Null for a chat that is not built yet: the build is slow, and history does
    // not need it. The page asks getSessionContextUsage after it shows the chat.
    const contextUsage = options?.persistedOnly
      ? null
      : (cached?.getContextUsage() ?? null);

    return {
      ...session,
      contextUsage,
      messageMeta: storedMessages.map((message) => ({
        createdAt: message.createdAt,
        id: message.id,
        seq: message.seq,
      })),
      // SAFETY: The session writer stores each message using this ChatMessage contract.
      messages: storedMessages.map((message) => message.payload as ChatMessage),
    };
  }

  /** Builds the chat when needed, so the first send after this finds it ready. */
  async getSessionContextUsage(
    sessionId: string,
    orgId: string
  ): Promise<SessionContextUsageResponse | null> {
    const chat = await this.sessions.get(sessionId, orgId);

    return chat ? { contextUsage: chat.getContextUsage() } : null;
  }

  /**
   * A branch belongs to the user who made it, so it shows in their Recents
   * even when the chat it came from belongs to someone else.
   */
  async branchSession(
    sessionId: string,
    messageIndex: number,
    orgId: string,
    userId?: string
  ): Promise<BranchSessionResponse | null> {
    const record = await this.getSessionRecordForOrg(sessionId, orgId);

    if (!record) {
      return null;
    }

    if (!Number.isInteger(messageIndex) || messageIndex < 0) {
      throw new NakamaApiError(
        "messageIndex must be a non-negative integer.",
        400
      );
    }

    const sourceMessages = await this.db.listMessagesForSession(sessionId);

    if (messageIndex >= sourceMessages.length) {
      throw new NakamaApiError("messageIndex is out of bounds.", 400);
    }

    const nextSessionId = nanoid();
    const sourceTitle = record.title?.trim();

    const branchTitle = sourceTitle
      ? `${sourceTitle} (Branch)`
      : "Untitled (Branch)";

    const branchRecord: StoredSessionRecord = {
      ...inheritFrom(record, "branch"),
      agentQuestionnaire: null,
      agentTodos: [],
      branchMessageIndex: messageIndex,
      createdAt: new Date().toISOString(),
      id: nextSessionId,
      parentSessionId: sessionId,
      title: null,
      userId: userId ?? record.userId ?? null,
    };

    await this.db.upsertSession(branchRecord);

    if ((await this.getSessionPlanReview(sessionId, orgId))?.mode === "plan") {
      await this.enterSessionPlanMode(nextSessionId, orgId);
    }

    await copySessionHistoryArchive(this.db, orgId, sessionId, nextSessionId);
    await this.db.replaceMessagesForSession(
      nextSessionId,
      sourceMessages.slice(0, messageIndex + 1).map((message, index) => ({
        ...message,
        id: createId("msg"),
        seq: index,
        sessionId: nextSessionId,
      }))
    );
    await this.db.updateSessionTitle(nextSessionId, branchTitle);

    return {
      // A source the client could load has a valid channel.
      channel: parseAgentChannel(branchRecord.channel) ?? "web",
      sessionId: nextSessionId,
    };
  }

  async listSessions(
    orgId: string,
    profileIdOrDefault: string | undefined,
    channels: AgentChannel | readonly AgentChannel[],
    access: ChatProfileAccess,
    page?: { cursor?: string; limit: number },
    query?: string,
    filter: { codingProjectRoot?: string } = {}
  ): Promise<ListSessionsResponse> {
    // A project's code chats keep the profile they started on, which may no
    // longer be the default: list them on every profile the caller can use.
    const profileIds = filter.codingProjectRoot
      ? (await this.db.listProfilesForOrg(orgId))
          .filter((profile) => !chatProfileRefusal(profile, access))
          .map((profile) => profile.id)
      : [profileIdOrDefault ?? (await this.resolveSessionProfile(orgId))];

    if (!filter.codingProjectRoot) {
      this.assertChatProfileAccess(
        await this.requireProfile(orgId, profileIds[0] ?? ""),
        access
      );
    }

    const cursor = page?.cursor ? decodeSessionCursor(page.cursor) : undefined;

    const rows = await this.db.listSessionSummaries(
      profileIds,
      Array.isArray(channels) ? channels : [channels],
      {
        after: cursor,
        // One row past the page tells whether another page follows.
        limit: page ? page.limit + 1 : undefined,
        query,
        sharedChannels: SHARED_HISTORY_CHANNELS,
        // Everyone, admins included, lists only their own chats. A caller
        // with no user has none.
        userId: access.user?.id ?? "",
        codingProjectRoot: filter.codingProjectRoot,
      }
    );

    if (!page) {
      return {
        sessions: rows.map((row) => toSessionSummary(row, this.userConfig)),
      };
    }

    const sessions = rows.slice(0, page.limit);
    const last = sessions.at(-1);

    return {
      nextCursor:
        rows.length > page.limit && last ? encodeSessionCursor(last) : null,
      sessions: sessions.map((row) => toSessionSummary(row, this.userConfig)),
      // A cursor is issued only with a row after it, and the rows above it keep
      // their count while none cross it. Anything else means chats moved across
      // it since the previous page, which then no longer joins this one.
      stale: cursor ? sessions[0]?.position !== cursor.position + 1 : false,
    };
  }

  async getSessionSummary(
    sessionId: string,
    orgId: string
  ): Promise<SessionSummary | null> {
    const record = await this.getSessionRecordForOrg(sessionId, orgId);

    if (!record) {
      return null;
    }

    const [session] = await this.db.listSessionSummaries(
      [record.profileId],
      [record.channel],
      { sessionId }
    );

    return session ? toSessionSummary(session, this.userConfig) : null;
  }

  scheduleSessionTitleGeneration(sessionId: string): void {
    // A cognito session has no row to title, and generating one would spend a
    // turn summarising a conversation that is meant to leave no trace.
    if (this.sessions.isCognito(sessionId)) {
      return;
    }

    this.sessionTitleService.scheduleSessionTitleGeneration(sessionId);
  }

  generateSessionTitle(
    profileId: string,
    messages: readonly ChatMessage[]
  ): Promise<string | null> {
    return this.sessionTitleService.titleFor(profileId, messages);
  }

  schedulePostTurnSkillReview(sessionId: string): void {
    // The review writes skill suggestions, which is exactly the write-back a
    // cognito session promises not to do.
    if (this.sessions.isCognito(sessionId)) {
      return;
    }

    this.skillPostTurnReviewService.schedulePostTurnSkillReview(sessionId);
  }

  async purgeSession(sessionId: string, orgId: string): Promise<boolean> {
    const record = await this.getSessionRecordForOrg(sessionId, orgId);

    if (!record) {
      return false;
    }

    if (this.sessions.isCognito(sessionId)) {
      await this.sessions.end(sessionId);

      return true;
    }

    // Chats sub_agent started here go with it, as on close. Left behind, they
    // lose their parent and with it the sharing a shared parent gives them.
    // A branch stays: it is its own chat.
    for (const child of await this.db.listChildSessions(sessionId)) {
      if (sessionKind(child) === "child") {
        await this.purgeSession(child.id, orgId);
      }
    }

    discardInFlightSessionWrites(sessionId);
    await this.sessions.end(sessionId);
    stopAcpSession(`${orgId}:${sessionId}`);
    this.clearSessionState(sessionId);
    this.codePermissions.clearSession(sessionId);
    await deleteSessionHistoryArchive(orgId, sessionId);
    // A branch copies its source's messages, attachment ids included. Those
    // files change owner here; what is still listed below is this session's
    // alone.
    await this.db.handOverSharedAttachments(sessionId, orgId);
    const attachments = await this.db.listAttachmentsForSession(sessionId);

    for (const attachment of attachments) {
      await this.deleteAttachment({ ...attachment, orgId });
    }

    await this.db.deleteSession(sessionId);

    return true;
  }

  /**
   * Changes the settings a chat is built with. It waits for the running turn,
   * because the next turn needs a chat built with the new settings.
   */
  async updateSessionRunSettings(
    sessionId: string,
    orgId: string,
    changes: Partial<SessionRunSettings>
  ): Promise<boolean> {
    const record = await this.getSessionRecordForOrg(sessionId, orgId);

    if (!record) {
      return false;
    }

    const turn = sessionTurnRegistry.beginTurn(sessionId);

    if (!turn.started) {
      throw new NakamaApiError(
        "Wait for the current response before changing chat settings.",
        409
      );
    }

    try {
      const next: Partial<SessionRunSettings> = {};

      if (changes.model !== undefined) {
        const model = this.normalizeSessionModelOverride(changes.model);

        if (model !== record.model) {
          next.model = model;
        }
      }

      if (
        changes.thinkingEffort !== undefined &&
        changes.thinkingEffort !== (record.thinkingEffort ?? null)
      ) {
        next.thinkingEffort = changes.thinkingEffort;
      }

      if (next.model === undefined && next.thinkingEffort === undefined) {
        return true;
      }

      if (this.sessions.isCognito(sessionId)) {
        await this.sessions.runSettingsChanged(sessionId, orgId, next);

        return true;
      }

      let updated = true;

      try {
        if (next.model !== undefined) {
          updated = await this.db.updateSessionModel(sessionId, next.model);
        }

        if (updated && next.thinkingEffort !== undefined) {
          updated = await this.db.updateSessionThinkingEffort(
            sessionId,
            next.thinkingEffort
          );
        }
      } finally {
        // One write can land before the next fails. The chat is dropped either
        // way, so the next turn is built from the stored row.
        await this.sessions.runSettingsChanged(sessionId, orgId, next);
      }

      return updated;
    } finally {
      sessionTurnRegistry.cancelTurn(sessionId);
    }
  }

  /**
   * Takes a chat out of Recents and stops its running turn. Search and its
   * link still reach it, and its next message brings it back.
   */
  async closeSession(
    sessionId: string,
    orgId: string,
    access: ChatProfileAccess
  ): Promise<boolean> {
    if (this.sessions.isCognito(sessionId)) {
      throw new NakamaApiError("An incognito chat cannot be closed.", 400);
    }

    const record = await this.getSessionRecordForOrg(sessionId, orgId);

    if (!record) {
      return false;
    }

    this.assertChatProfileAccess(
      await this.requireProfile(orgId, record.profileId),
      access
    );

    // Everyone on the agent can read a messaging-app chat, but stopping its
    // turn hits the person who started it, so closing needs the owner or an admin.
    // A sub_agent chat under it is a web chat in every member's Recents, so
    // any member may close that one.
    if (
      !(
        access.isPlatformAdmin ||
        access.orgRole === "admin" ||
        (access.user && record.userId === access.user.id) ||
        (await this.isChildOfSharedChat(record))
      )
    ) {
      throw new NakamaApiError("Session not found", 404);
    }

    const closedAt = new Date().toISOString();

    // Write first: a row the update cannot reach must keep its turn running.
    if (!(await this.db.updateSessionClosedAt(sessionId, closedAt))) {
      return false;
    }

    sessionTurnRegistry.stopTurn(sessionId);
    // A job that ends would start a turn in the closed chat.
    this.backgroundJobs?.closeSession(sessionId);

    // Chats sub_agent started here go with it, or Recents keeps them without
    // their parent. A branch has a parent too but stays: it is its own chat.
    for (const child of await this.db.listChildSessions(sessionId)) {
      if (
        sessionKind(child) === "child" &&
        !child.closedAt &&
        (await this.db.updateSessionClosedAt(child.id, closedAt))
      ) {
        sessionTurnRegistry.stopTurn(child.id);
      }
    }

    return true;
  }

  async renameSession(
    sessionId: string,
    orgId: string,
    title: string
  ): Promise<boolean> {
    const record = await this.getSessionRecordForOrg(sessionId, orgId);

    if (!record) {
      return false;
    }

    this.sessionTitleService.keepTitle(sessionId);

    return this.db.renameSessionTitle(sessionId, title.trim());
  }

  async updateSessionPinned(
    sessionId: string,
    orgId: string,
    pinned: boolean
  ): Promise<boolean> {
    return (await this.getSessionRecordForOrg(sessionId, orgId))
      ? this.db.updateSessionPinned(sessionId, pinned)
      : false;
  }

  async detachSession(sessionId: string, orgId: string): Promise<boolean> {
    const record = await this.getSessionRecordForOrg(sessionId, orgId);

    if (!record) {
      return false;
    }

    // Its parent is what shares it; without one, members lose it.
    if (await this.isChildOfSharedChat(record)) {
      throw new NakamaApiError(
        "A chat started from a shared chat cannot leave it.",
        400
      );
    }

    return this.db.updateSessionParent(sessionId, null);
  }

  async setSessionOrder(
    orgId: string,
    profileId: string,
    access: ChatProfileAccess,
    sessionIds: string[]
  ): Promise<void> {
    const userId = access.user?.id;

    if (!userId || new Set(sessionIds).size !== sessionIds.length) {
      throw new NakamaApiError("Invalid session order.", 400);
    }

    const { sessions } = await this.listSessions(
      orgId,
      profileId,
      ["web", ...SHARED_HISTORY_CHANNELS],
      access
    );

    const visibleIds = new Set(sessions.map((session) => session.id));

    if (sessionIds.some((id) => !visibleIds.has(id))) {
      throw new NakamaApiError("Invalid session order.", 400);
    }

    await this.db.setSessionOrder(userId, sessionIds);
  }

  /** Runs once a turn holds the session's lock, before its chat is fetched. */
  private async prepareTurn(
    record: StoredSessionRecord,
    orgId: string
  ): Promise<void> {
    if (record.codingWorkspaceRoot) {
      await assertFolderFree(record.codingWorkspaceRoot);
    }

    if (record.closedAt) {
      // No lock: a sub_agent turn already holds its parent's. A user's message
      // to a closed child can race one sub_agent call past the cap, as before.
      if (record.parentSessionId && sessionKind(record) === "child") {
        await this.assertChildSessionRoom(record.parentSessionId, record.id);
      }

      await this.db.updateSessionClosedAt(record.id, null);
    }

    await this.resolveSharedAgentProfile(orgId, record.profileId);

    // A held chat may be out of date; one not held is built fresh anyway.
    if (this.sessions.peek(record.id)) {
      if (record.model) {
        this.normalizeSessionModelOverride(record.model);
      }

      await this.sessions.get(record.id, orgId, { forNewTurn: true });
    }
  }

  async clearSession(sessionId: string, orgId: string): Promise<boolean> {
    const record = await this.getSessionRecordForOrg(sessionId, orgId);

    if (!record) {
      return false;
    }

    // Clearing a cognito session is the same as ending it: there is no
    // durable copy to keep the id pointing at.
    if (this.sessions.isCognito(sessionId)) {
      await this.sessions.end(sessionId);
      await this.agentQuestionnaireState.clear(sessionId);

      return true;
    }

    // A turn still running keeps appending to the session object it holds, so
    // that object leaves the cache too: the next read rebuilds from the
    // database instead of showing what the turn wrote after the clear. The
    // turn lock is left alone and is released when the turn ends.
    discardInFlightSessionWrites(sessionId);
    await this.sessions.end(sessionId);

    await deleteSessionHistoryArchive(orgId, sessionId);
    await this.db.deleteMessagesForSession(sessionId);
    await this.agentQuestionnaireState.clear(sessionId);
    const plan = await this.getSessionPlanReview(sessionId, orgId);

    if (plan) {
      await this.db.updateSessionPlanReview(
        sessionId,
        plan,
        {
          ...plan,
          ...NOT_APPROVED,
          ready: false,
          revision: plan.revision + 1,
        },
        null
      );
      this.agentPlanState.clearSession(sessionId);
    }

    return true;
  }

  /** The slash commands an ACP agent runs itself in this chat. */
  async getAcpSessionCommands(
    sessionId: string,
    orgId: string
  ): Promise<AcpSessionCommandsResponse | null> {
    const agentOptions = await this.resolveAcpSession(sessionId, orgId);

    if (!agentOptions) {
      return null;
    }

    return {
      commands: (await getAcpCommands(agentOptions)).map(
        ({ description, name }) => ({ description, name })
      ),
    };
  }

  /** The model and effort settings an ACP agent offers for this chat. */
  async getAcpSessionSettings(
    sessionId: string,
    orgId: string
  ): Promise<AcpSessionSettingsResponse | null> {
    const agentOptions = await this.resolveAcpSession(sessionId, orgId);

    if (!agentOptions) {
      return null;
    }

    return {
      settings: limitCodingAgentModels(
        toAcpSessionSettings(await getAcpConfigOptions(agentOptions)),
        await enabledAgentModelIds(agentOptions.agent)
      ),
    };
  }

  async setAcpSessionSetting(
    sessionId: string,
    orgId: string,
    configId: string,
    value: string
  ): Promise<AcpSessionSettingsResponse | null> {
    const agentOptions = await this.resolveAcpSession(sessionId, orgId);

    if (!agentOptions) {
      return null;
    }

    const enabledIds = await enabledAgentModelIds(agentOptions.agent);
    await requireEnabledAgentModel(agentOptions, enabledIds, configId, value);

    const configOptions = await setAcpConfigOption(
      agentOptions,
      configId,
      value
    );

    const record = await this.getSessionRecordForOrg(sessionId, orgId);

    // A Code chat keeps the choice by category, so it starts the same way again.
    if (record?.codingAgent) {
      const key =
        configOptions.find((option) => option.id === configId)?.category ??
        configId;

      await this.db.upsertSession({
        ...record,
        codingAgent: {
          ...record.codingAgent,
          settings: { ...record.codingAgent.settings, [key]: value },
        },
      });
    }

    return {
      settings: limitCodingAgentModels(
        toAcpSessionSettings(configOptions),
        enabledIds
      ),
    };
  }

  /**
   * The agent reads its MCP tool list once, when its session starts. A draft,
   * or a chat's settings read before its first turn, starts that session, so the
   * profile's tools go in first. `replace: false` keeps tools a built chat set.
   */
  private async registerAcpProfileTools(
    orgId: string,
    profile: StoredProfileRecord,
    sessionKey: string,
    { replace, sessionId }: { replace: boolean; sessionId: string }
  ): Promise<void> {
    if (!replace && hasAcpToolAccess(sessionKey)) {
      return;
    }

    let tools = await this.resolveProfileTools(profile, "acp_draft", {
      userId: null,
    });

    // The chat's own list ends with this tool. Without it here, every chat
    // that adopts a draft would have a changed list.
    if (
      tools.length > 0 &&
      !platformToolsOff(profile, turnPolicy("acp_draft").tools)
    ) {
      tools = [
        ...tools,
        createReadSessionHistoryTool(this.db, orgId, sessionId),
      ];
    }

    // A turn may have built the chat while the tools resolved.
    if (!replace && hasAcpToolAccess(sessionKey)) {
      return;
    }

    setAcpToolAccess(
      sessionKey,
      tools,
      buildToolExecutionContext({
        channel: "web",
        ...this.knowledgeToolContext(orgId, profile.id),
        orgId,
        profileId: profile.id,
      })
    );
  }

  private async resolveAcpSession(
    sessionId: string,
    orgId: string
  ): Promise<AcpProviderOptions | null> {
    const record = await this.getSessionRecordForOrg(sessionId, orgId);

    if (!record) {
      return null;
    }

    const profile = await this.requireProfile(orgId, record.profileId);

    // Same key buildChatSession uses, so the settings and the chat share one agent.
    const sessionKey = `${orgId}:${sessionId}`;

    if (record.channel === "code") {
      const code = codeChatProfile(profile, record);

      if (!code.profile.acpAgent) {
        return null;
      }

      // The agent reads its tool list as its session starts, here or in a turn.
      if (code.tools.length > 0 && !hasAcpToolAccess(sessionKey)) {
        setAcpToolAccess(
          sessionKey,
          code.tools,
          buildToolExecutionContext({
            channel: "code",
            codingWorkspaceRoot: code.cwd,
            orgId,
            profileId: profile.id,
            sessionId,
          })
        );
      }

      return acpOptionsForProfile(code.profile, sessionKey, code);
    }

    await this.registerAcpProfileTools(orgId, profile, sessionKey, {
      replace: false,
      sessionId,
    });

    return acpOptionsForProfile(profile, sessionKey);
  }

  private async acpDraftOptions(orgId: string, profile: StoredProfileRecord) {
    const key = acpDraftKey(orgId, profile.id);
    // A draft has no session yet. The chat's own tools replace these.
    await this.registerAcpProfileTools(orgId, profile, key, {
      replace: true,
      sessionId: key,
    });

    return acpOptionsForProfile(profile, key);
  }

  /** The settings a profile's next chat will start with, before it has a session. */
  async getAcpDraftSettings(
    orgId: string,
    profileId: string
  ): Promise<AcpSessionSettingsResponse> {
    const profile = await this.requireProfile(orgId, profileId);
    const agentOptions = await this.acpDraftOptions(orgId, profile);

    return {
      settings: limitCodingAgentModels(
        toAcpSessionSettings(await getAcpConfigOptions(agentOptions)),
        await enabledAgentModelIds(agentOptions.agent)
      ),
    };
  }

  async setAcpDraftSetting(
    orgId: string,
    profileId: string,
    configId: string,
    value: string
  ): Promise<AcpSessionSettingsResponse> {
    const profile = await this.requireProfile(orgId, profileId);

    if (await this.db.getSharedAgentInstance(orgId, profileId)) {
      throw new NakamaApiError("Shared agent configuration is read-only.", 403);
    }

    const agentOptions = await this.acpDraftOptions(orgId, profile);
    const enabledIds = await enabledAgentModelIds(agentOptions.agent);
    await requireEnabledAgentModel(agentOptions, enabledIds, configId, value);

    const configOptions = await setAcpConfigOption(
      agentOptions,
      configId,
      value
    );

    // The draft's choice becomes the default for the profile's next chats, so it
    // survives an API restart and a new agent session.
    await this.db.upsertProfile({
      ...profile,
      acpSettings: { ...profile.acpSettings, [configId]: value },
      updatedAt: new Date().toISOString(),
    });

    return {
      settings: limitCodingAgentModels(
        toAcpSessionSettings(configOptions),
        enabledIds
      ),
    };
  }

  async compactSession(
    sessionId: string,
    options: { force?: boolean } = {},
    orgId: string
  ): Promise<CompactionResponse | null> {
    const session = await this.sessions.get(sessionId, orgId);

    return session ? session.compact(options) : null;
  }

  async draftAutomation(
    prompt: string,
    channel: AgentChannel,
    orgId: string | null
  ) {
    if (!this._providerConfigured) {
      throw new Error("Provider is not configured.");
    }

    return createAutomationFromPrompt(this.createWorkspaceHarness(orgId), {
      channel,
      prompt,
    });
  }

  async discoverModels(
    request: DiscoverModelsRequest
  ): Promise<ModelsResponse> {
    await this.refreshManagedProviderKeys();
    const providerId = request.providerId?.trim();

    if (providerId) {
      return this.discoverModelsForProvider(providerId, {
        apiKey: request.apiKey,
        baseUrl: request.baseUrl?.trim() || undefined,
        hostMode: request.hostMode,
      });
    }

    const apiKey = request.apiKey?.trim() ?? "";

    if (request.provider === "fireworks") {
      if (!apiKey) {
        throw new NakamaApiError(
          "API key is required to discover Fireworks models.",
          400
        );
      }

      const entries = await fetchFireworksGatewayModels(apiKey);

      const models = catalogCustomModelsToCatalog(
        entries,
        AVAILABLE_MODELS.filter((model) => model.provider === "fireworks"),
        "fireworks"
      );

      return discoveredModels(
        "fireworks",
        entries,
        models.length
          ? models
          : probeModels("fireworks", "Fireworks", entries, { apiKey })
      );
    }

    if (request.provider === "cloudflare") {
      const baseUrl = resolveCloudflareAccountInput(request.baseUrl ?? "");

      if (!(apiKey && baseUrl)) {
        throw new NakamaApiError(
          "An API key and account ID are required to discover Cloudflare models.",
          400
        );
      }

      const entries = await fetchCloudflareWorkersAiModels(baseUrl, apiKey);

      return discoveredModels(
        "cloudflare",
        entries,
        probeModels("cloudflare", "Cloudflare Worker AI", entries, {
          apiKey,
          baseUrl,
        }),
        { baseUrl }
      );
    }

    if (request.provider === "opencode_go") {
      const baseUrl = defaultDiscoveryBaseUrl("opencode_go")!;

      const entries = await fetchOpenCodeGoModels(apiKey);

      return discoveredModels(
        "opencode_go",
        entries,
        probeModels("opencode_go", "OpenCode Go", entries, {
          apiKey,
          baseUrl,
        }),
        { baseUrl }
      );
    }

    const isNetra = request.provider === "netra";

    const baseUrl = isNetra
      ? netraBaseUrl(apiKey, request.baseUrl)
      : request.baseUrl?.trim();

    if (isNetra && !apiKey) {
      throw new NakamaApiError(
        "API key is required to discover Netra models.",
        400
      );
    }

    const keyError = isNetra ? nakamaCloudKeyError(apiKey, baseUrl) : null;

    if (keyError) {
      throw new NakamaApiError(keyError, 400);
    }

    if (!baseUrl) {
      throw new NakamaApiError("baseUrl or providerId is required.", 400);
    }

    const [type, label, fetchModels] = isNetra
      ? (["netra", "Netra Runtime", fetchNetraEntries] as const)
      : request.provider === "ollama"
        ? (["ollama", "Ollama", fetchOllamaModels] as const)
        : (["openai_compatible", "Discover", fetchRemoteOpenAIModels] as const);

    const entries = await fetchModels(
      baseUrl,
      isNetra ? apiKey : (request.apiKey ?? "")
    );

    return discoveredModels(
      type,
      entries,
      probeModels(type, label, entries, {
        apiKey: request.apiKey ?? "",
        baseUrl,
        ...(request.hostMode && { hostMode: request.hostMode }),
      })
    );
  }

  async discoverModelsForProvider(
    providerId: string,
    overrides?: {
      baseUrl?: string;
      apiKey?: string;
      hostMode?: DiscoverModelsRequest["hostMode"];
    }
  ): Promise<ModelsResponse> {
    const instance = findProviderInstance(
      this.userConfig ?? { defaultProviderId: null, providers: [] },
      providerId
    );

    if (!instance) {
      throw new NakamaApiError("Provider not found.", 404);
    }

    const found = (
      entries: CustomModelEntry[],
      models: ModelsResponse["models"],
      baseUrl?: string
    ) =>
      discoveredModels(instance.type, entries, models, {
        ...(baseUrl !== undefined && { baseUrl }),
        currentProviderId: providerId,
        displayName: instance.label,
      });

    if (instance.type === "ollama" || isDiscoveryModelProvider(instance.type)) {
      const hostMode =
        instance.type === "ollama"
          ? (overrides?.hostMode ?? resolveOllamaHostMode(instance))
          : undefined;

      const apiKey =
        overrides?.apiKey?.trim() ||
        (instance.type === "openai_compatible"
          ? instance.apiKey.trim()
          : savedOrEnvKey(instance));

      if (
        instance.type === "ollama" &&
        ollamaRequiresApiKey(hostMode!) &&
        !apiKey.trim()
      ) {
        throw new NakamaApiError(
          "Add an API key before discovering Ollama Cloud models.",
          400
        );
      }

      // Prefer an explicit baseUrl (e.g. unsaved Edit provider field) over the stored one.
      const baseUrl =
        overrides?.baseUrl ||
        instance.baseUrl?.trim() ||
        (instance.type === "ollama"
          ? defaultOllamaBaseUrl(hostMode!)
          : (defaultDiscoveryBaseUrl(instance.type) ?? ""));

      if (!baseUrl) {
        throw new NakamaApiError(
          "A base URL is required to discover models.",
          400
        );
      }

      const fetchedEntries =
        instance.type === "ollama"
          ? await fetchOllamaModels(baseUrl, apiKey)
          : instance.type === "opencode_go"
            ? await fetchOpenCodeGoModels(apiKey)
            : instance.type === "netra"
              ? (await fetchNetraModels(apiKey, instance.baseUrl)).map(
                  (entry) => ({
                    ...entry,
                    ...instance.customModels?.find(
                      (saved) => saved.id === entry.id
                    ),
                    name: entry.name,
                  })
                )
              : await fetchRemoteOpenAIModels(baseUrl, apiKey);

      const entries =
        instance.type === "command_code"
          ? fetchedEntries.map((entry) =>
              entry.supportsVision === undefined
                ? {
                    ...entry,
                    supportsVision: commandCodeModelSupportsVision(entry.id),
                  }
                : entry
            )
          : fetchedEntries;

      return found(
        entries,
        getModelsForProviderInstance({
          ...instance,
          baseUrl,
          customModels: entries,
        }),
        baseUrl
      );
    }

    if (instance.type === "fireworks") {
      const apiKey = savedOrEnvKey(instance);

      if (!apiKey) {
        throw new NakamaApiError(
          "Add an API key before discovering Fireworks models.",
          400
        );
      }

      const entries = await fetchFireworksGatewayModels(apiKey);

      return found(
        entries,
        getModelsForProviderInstance({ ...instance, customModels: entries })
      );
    }

    if (instance.type === "cloudflare") {
      const apiKey = overrides?.apiKey?.trim() || savedOrEnvKey(instance);

      const accountId = readEnvValue(process.env, "CLOUDFLARE_ACCOUNT_ID");

      const baseUrl =
        overrides?.baseUrl ||
        instance.baseUrl?.trim() ||
        (accountId ? cloudflareBaseUrlFromAccountId(accountId) : "");

      if (!(apiKey && baseUrl)) {
        throw new NakamaApiError(
          "Add an API key and account ID before discovering Cloudflare models.",
          400
        );
      }

      const entries = await fetchCloudflareWorkersAiModels(baseUrl, apiKey);

      return found(
        entries,
        getModelsForProviderInstance({ ...instance, customModels: entries }),
        baseUrl
      );
    }

    if (instance.type === "xai_oauth") {
      const oauth = await resolveXaiOAuthCredentials(
        () =>
          readXaiOAuthFromInstance(
            findProviderInstance(this.userConfig, providerId)
          ),
        (refreshed) => this.persistXaiOAuth(providerId, refreshed)
      );

      const entries = await fetchXaiOAuthModels(oauth);

      return found(
        entries,
        catalogCustomModelsToCatalog(entries, [], "xai_oauth")
      );
    }

    if (instance.type === "chatgpt") {
      let oauth = readChatgptOAuthFromInstance(instance);

      if (!oauth) {
        throw new NakamaApiError(
          "Sign in with ChatGPT before discovering models.",
          400
        );
      }

      if (chatgptOAuthNeedsRefresh(oauth)) {
        oauth = await refreshChatgptOAuthToken(oauth.refreshToken, (next) =>
          this.persistChatgptOAuth(providerId, next)
        );
      }

      const entries = await fetchChatgptCodexModels(oauth, (refreshed) =>
        this.persistChatgptOAuth(providerId, refreshed)
      );

      return found(
        entries,
        catalogCustomModelsToCatalog(entries, [], "chatgpt")
      );
    }

    if (instance.type !== "openai") {
      throw new NakamaApiError(
        `Remote model discovery is not supported for ${instance.type}.`,
        400
      );
    }

    if (!instance.apiKey.trim()) {
      throw new NakamaApiError(
        "Add an API key before discovering models.",
        400
      );
    }

    const baseUrl = instance.baseUrl?.trim() || "https://api.openai.com/v1";
    const entries = await fetchRemoteOpenAIModels(baseUrl, instance.apiKey);

    return discoveredModels(
      "openai",
      undefined,
      catalogCustomModelsToCatalog(
        entries,
        AVAILABLE_MODELS.filter((model) => model.provider === "openai"),
        "openai"
      ),
      { currentProviderId: providerId }
    );
  }

  /** Asks the provider if a typed key works, before anything is saved. */
  async checkProviderKey(request: {
    apiKey: string;
    baseUrl?: string;
    type: ProviderInstance["type"];
  }): Promise<CheckProviderResponse> {
    return {
      // SAFETY: checkApiKey reads only type, apiKey, baseUrl and label.
      status: await checkApiKey({
        apiKey: request.apiKey.trim(),
        baseUrl: request.baseUrl?.trim() || undefined,
        createdAt: "",
        id: "unsaved",
        label: request.type,
        type: request.type,
      } as ProviderInstance),
    };
  }

  /** Asks the provider if the saved key still works. */
  async checkProvider(providerId: string): Promise<CheckProviderResponse> {
    await this.refreshManagedProviderKeys();
    const instance = findProviderInstance(this.userConfig, providerId);

    if (!instance) {
      throw new NakamaApiError("Provider not found.", 404);
    }

    return { status: await checkApiKey(instance) };
  }

  async listProviders(): Promise<ListProvidersResponse> {
    await this.refreshManagedProviderKeys();
    const providers = this.userConfig?.providers ?? [];

    return {
      defaultProviderId: this.userConfig?.defaultProviderId ?? null,
      providers: await Promise.all(
        providers.map(async (instance) => {
          const envNames = providerSecretEnvNames(
            instance.id,
            instance.type,
            instance.baseUrl
          );

          const status = await this.managedSecrets?.status(
            "global",
            `provider:${instance.id}`,
            envNames
          );

          return {
            ...toProviderInstanceSummary(
              instance,
              countModelsForInstance(instance)
            ),
            // Enough to tell keys apart, never enough to use one.
            // oxlint-disable-next-line anti-slop/no-conditional-empty-object-spread -- The field must stay absent when no full key is saved.
            ...(instance.apiKey.length >= 12
              ? { apiKeyEnding: instance.apiKey.slice(-4) }
              : {}),
            savedSecretAvailable: status?.savedAvailable ?? false,
            secretEnvName: status?.envName ?? envNames[0],
            secretSource: status?.source ?? ("missing" as const),
          };
        })
      ),
    };
  }

  /** Starts sign-in to Nakama Cloud in the browser; returns the Connect address. */
  async startNakamaCloudSignIn(input: {
    cloudUrl: string;
    computerName?: string;
  }): Promise<{ code: string; connectUrl: string }> {
    if (!this.nakamaCloud) {
      throw new NakamaApiError("Secrets are not set up on this computer.", 503);
    }

    return this.nakamaCloud.start(input);
  }

  private cloudInstance(): ProviderInstance | undefined {
    return this.userConfig?.providers.find(
      (entry) => entry.type === "nakama_cloud" && entry.nakamaCloud
    );
  }

  nakamaCloudStatus(): NakamaCloudStatus {
    const instance = this.cloudInstance();

    const tokens = this.userConfig?.providers.find(
      (entry) => entry.id === NAKAMA_TOKENS_PROVIDER_ID && entry.nakamaCloud
    );

    if (tokens && !instance) {
      return {
        account: tokens.nakamaCloud?.account ?? null,
        cloudUrl: tokens.nakamaCloud?.cloudUrl ?? null,
        needsSignIn: false,
        orgName: null,
        otherProviders: (this.userConfig?.providers.length ?? 1) - 1,
        signedIn: true,
        tokens: true,
      };
    }

    const cloudUrl = instance?.baseUrl;
    const computerId = instance?.nakamaCloud?.computerId;

    return {
      account: instance?.nakamaCloud?.account ?? null,
      cloudUrl: cloudUrl ?? null,
      // The cloud refused this computer: the account is saved, but only a
      // new sign-in makes it work again.
      needsSignIn: Boolean(
        cloudUrl &&
        computerId &&
        this.nakamaCloud?.passesFor(cloudUrl, computerId).refused
      ),
      orgName: instance?.nakamaCloud?.orgName ?? null,
      otherProviders:
        this.userConfig?.providers.filter(
          (entry) =>
            entry.type !== "nakama_cloud" &&
            entry.id !== NAKAMA_TOKENS_PROVIDER_ID
        ).length ?? 0,
      signedIn: Boolean(instance),
    };
  }

  /**
   * The team's models change in the cloud. Reload them in the background,
   * at most once in NAKAMA_CLOUD_MODELS_TTL_MS, so the picker shows new
   * models and drops removed ones. A failed load keeps the saved list.
   */
  private refreshNakamaCloudModelsSoon(): void {
    const instance = this.cloudInstance();

    const cloudUrl = instance?.baseUrl;
    const computerId = instance?.nakamaCloud?.computerId;

    if (
      !(this.nakamaCloud && cloudUrl && computerId) ||
      Date.now() - this.nakamaCloudModelsCheckedAt < NAKAMA_CLOUD_MODELS_TTL_MS
    ) {
      return;
    }

    this.nakamaCloudModelsCheckedAt = Date.now();

    void this.nakamaCloud
      .cloudModels(cloudUrl, computerId)
      .then(async (models) => {
        const current = this.userConfig?.providers.find(
          (entry) => entry.id === instance.id
        );

        // Signed out meanwhile, or nothing changed.
        if (
          !(this.userConfig && current) ||
          JSON.stringify(current.customModels ?? []) === JSON.stringify(models)
        ) {
          return;
        }

        await this.saveConfig(
          this.configWithInstance(this.userConfig, {
            ...current,
            customModels: models,
          })
        );
      })
      .catch(() => undefined);
  }

  /** Tries again to end keys of an earlier sign-out that the site did not end. */
  async endOldTokenKeys(): Promise<void> {
    await this.nakamaCloud?.endTokenKeys();
  }

  /**
   * The key the sign-in made for this computer, to end it. An unreadable one
   * is logged and skipped, or the provider could never be removed.
   */
  private async savedTokensKey(
    entry: ProviderInstance
  ): Promise<{ apiKey: string; cloudUrl: string } | undefined> {
    const cloudUrl = entry.nakamaCloud?.cloudUrl;

    if (entry.id !== NAKAMA_TOKENS_PROVIDER_ID || !cloudUrl) {
      return;
    }

    try {
      // The saved key itself: an environment key is not this computer's to end.
      const saved = await this.managedSecrets?.resolve(
        "global",
        `provider:${entry.id}`
      );

      return saved?.value ? { apiKey: saved.value, cloudUrl } : undefined;
    } catch (error) {
      log("warn", "nakama_cloud.tokens_key_unreadable", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Removes the Nakama Cloud or Nakama Tokens provider. The device key stays for a new sign-in. */
  async signOutNakamaCloud(): Promise<void> {
    // Also ends an unfinished sign-in, so a late Connect cannot sign in.
    this.nakamaCloud?.stop();

    if (!this.userConfig) {
      return;
    }

    for (const entry of this.userConfig.providers) {
      if (entry.type === "nakama_cloud" && entry.baseUrl && entry.nakamaCloud) {
        await this.nakamaCloud?.revoke(
          entry.baseUrl,
          entry.nakamaCloud.computerId
        );
      }

      if (entry.id === NAKAMA_TOKENS_PROVIDER_ID) {
        const key = await this.savedTokensKey(entry);
        await this.nakamaCloud?.endTokenKeys(key);
        await this.managedSecrets?.delete("global", `provider:${entry.id}`);
      }
    }

    const signedOut = new Set([
      NAKAMA_CLOUD_PROVIDER_ID,
      NAKAMA_TOKENS_PROVIDER_ID,
    ]);

    const providers = this.userConfig.providers.filter(
      (entry) => entry.type !== "nakama_cloud" && !signedOut.has(entry.id)
    );

    await this.saveConfig({
      ...this.userConfig,
      defaultProviderId: signedOut.has(this.userConfig.defaultProviderId ?? "")
        ? (providers[0]?.id ?? null)
        : this.userConfig.defaultProviderId,
      providers,
    });
  }

  private saveDefaultInstance(
    base: UserConfig,
    instance: ProviderInstance
  ): Promise<void> {
    return this.saveConfig({
      ...base,
      defaultProviderId: instance.id,
      providers: [
        ...base.providers.filter((entry) => entry.id !== instance.id),
        instance,
      ],
    });
  }

  /**
   * The provider changed in the browser callback, not in a request the audit
   * log sees, so it is recorded here.
   */
  private async auditConnect(
    action: string,
    resourceId: string,
    metadata: Record<string, string>
  ): Promise<void> {
    await this.db
      .createAuditEvent({
        action,
        actorUserId: null,
        createdAt: new Date().toISOString(),
        id: `audit_${randomUUID()}`,
        metadata,
        orgId: null,
        requestId: null,
        resourceId,
        resourceType: "provider",
      })
      .catch(() => undefined);
  }

  /** The browser sign-in finished: Nakama Cloud becomes the default provider. */
  private async saveNakamaCloudAccount(
    connection: NakamaCloudConnection
  ): Promise<void> {
    const base = this.firstConfig(await this.resolveThinkingSettings());

    const isFirst = base.providers.length === 0;

    const instance: ProviderInstance = {
      apiKey: "",
      baseUrl: connection.cloudUrl,
      createdAt: new Date().toISOString(),
      customModels: connection.models,
      id: NAKAMA_CLOUD_PROVIDER_ID,
      label: "Nakama Cloud",
      nakamaCloud: connection.account,
      type: "nakama_cloud",
    };

    await this.saveDefaultInstance(base, instance);
    this.nakamaCloudModelsCheckedAt = Date.now();

    await this.auditConnect(
      "provider.nakama_cloud_connect",
      NAKAMA_CLOUD_PROVIDER_ID,
      {
        cloudOrgName: connection.account.orgName,
        cloudUrl: connection.cloudUrl,
      }
    );

    if (isFirst) {
      await this.ensureSoulScaffolded();
    }
  }

  /** The browser sign-in chose a token pack: Nakama Tokens becomes the default provider. */
  private async saveNakamaTokens(
    connection: NakamaTokensConnection
  ): Promise<void> {
    const { apiKey } = connection;

    const isFirst = await providerPublicationLock.withLock(
      "providers",
      async () => {
        const base = this.firstConfig(await this.resolveThinkingSettings());

        const instance: ProviderInstance = {
          apiKey,
          // Marks a token pack: its key never goes to Netra, nor NETRA_API_KEY to it.
          baseUrl: NAKAMA_CLOUD_BASE_URL,
          createdAt: new Date().toISOString(),
          customModels: [
            {
              default: true,
              id: NETRA_AGENT_MODEL_ID,
              name: "DeepSeek V4.1 Flash",
            },
          ],
          id: NAKAMA_TOKENS_PROVIDER_ID,
          label: "Nakama Tokens",
          nakamaCloud: {
            account: connection.account,
            cloudUrl: connection.cloudUrl,
            computerId: "",
            orgId: "",
            orgName: "",
          },
          type: "netra",
        };

        // The key first: a provider without its key would look signed in.
        await this.managedSecrets?.save(
          "global",
          `provider:${instance.id}`,
          apiKey
        );
        await this.saveDefaultInstance(base, instance);

        return base.providers.length === 0;
      }
    );

    await this.auditConnect(
      "provider.nakama_tokens_connect",
      NAKAMA_TOKENS_PROVIDER_ID,
      { cloudUrl: connection.cloudUrl }
    );

    if (isFirst) {
      await this.ensureSoulScaffolded();
    }
  }

  async createProvider(
    request: CreateProviderRequest
  ): Promise<CreateProviderResponse> {
    if (request.apiKey?.trim()) {
      throw new NakamaApiError(
        "Save the API key through the secret settings API.",
        400
      );
    }

    const created = await providerPublicationLock.withLock(
      "providers",
      async () => {
        // Read before the provider list, so no await sits between read and save.
        const thinking = await this.resolveThinkingSettings();
        const existing = this.userConfig?.providers ?? [];

        const instance = buildProviderInstanceFromCreateRequest(
          request,
          existing
        );

        const model = resolveInitialModel(instance, request.model);

        const providers = [...existing, instance];
        const isFirst = providers.length === 1;

        const baseConfig = this.firstConfig(thinking);

        const defaultProviderId =
          isFirst || !baseConfig.defaultProviderId
            ? instance.id
            : baseConfig.defaultProviderId;

        await this.saveConfig({ ...baseConfig, defaultProviderId, providers });

        return {
          isFirst,
          response: {
            defaultProviderId,
            initialModel: model,
            provider: toProviderInstanceSummary(
              instance,
              countModelsForInstance(instance)
            ),
          },
        };
      }
    );

    if (created.isFirst) {
      await this.ensureSoulScaffolded();
    }

    return created.response;
  }

  async updateProvider(
    providerId: string,
    request: UpdateProviderRequest
  ): Promise<UpdateProviderResponse> {
    if (request.apiKey?.trim()) {
      throw new NakamaApiError(
        "Save the API key through the secret settings API.",
        400
      );
    }

    return providerPublicationLock.withLock("providers", async () => {
      if (!this.userConfig) {
        throw new Error("Provider is not configured.");
      }

      const current = findProviderInstance(this.userConfig, providerId);

      if (!current) {
        throw new Error("Provider not found.");
      }

      const updated = applyProviderInstanceUpdate(current, request);
      await this.unpublishProviderModels(providerId, current);

      await this.saveConfig(this.configWithInstance(this.userConfig, updated));
      await this.unpublishProviderModels(providerId, updated);

      return {
        provider: toProviderInstanceSummary(
          updated,
          countModelsForInstance(updated)
        ),
      };
    });
  }

  /** Makes this provider the one new chats use when nothing else is set. */
  async setDefaultProvider(
    providerId: string
  ): Promise<DeleteProviderResponse> {
    return providerPublicationLock.withLock("providers", async () => {
      if (!findProviderInstance(this.userConfig, providerId)) {
        throw new NakamaApiError("Provider not found.", 404);
      }

      await this.saveConfig({
        ...this.userConfig!,
        defaultProviderId: providerId,
      });

      return { defaultProviderId: providerId };
    });
  }

  async deleteProvider(providerId: string): Promise<DeleteProviderResponse> {
    return providerPublicationLock.withLock("providers", async () => {
      if (!this.userConfig) {
        throw new NakamaApiError("Provider is not configured.", 409);
      }

      const removed = findProviderInstance(this.userConfig, providerId);

      const providers = this.userConfig.providers.filter(
        (instance) => instance.id !== providerId
      );

      if (providers.length === this.userConfig.providers.length) {
        await this.unpublishProviderModels(providerId);
        throw new Error("Provider not found.");
      }

      let defaultProviderId = this.userConfig.defaultProviderId;

      if (defaultProviderId === providerId) {
        defaultProviderId = providers[0]?.id ?? null;
      }

      const config = {
        ...this.userConfig,
        defaultProviderId,
        providers,
      };

      await saveUserConfig(config);
      this.userConfig = config;
      const tokensKey = removed && (await this.savedTokensKey(removed));

      if (tokensKey) {
        await this.nakamaCloud?.endTokenKeys(tokensKey);
      }

      await this.managedSecrets?.delete("global", `provider:${providerId}`);
      this.refreshProviderConfig();
      await this.unpublishProviderModels(providerId);

      return { defaultProviderId };
    });
  }

  /** Coding agents added as AI providers, with the launch command for this server. */
  async listCodingAgentProviders(): Promise<ListCodingAgentProvidersResponse> {
    const presets = listAcpAgentPresets();

    return {
      installedAgents: CODING_AGENT_IDS.filter((agent) => {
        const preset = presets.find((entry) => entry.id === agent);

        return preset ? isAcpAgentInstalled(preset.agent) : false;
      }),
      providers: (await loadCodingAgentProviders()).flatMap((record) => {
        const preset = presets.find((entry) => entry.id === record.agent);

        return preset
          ? [
              {
                acpAgent: preset.agent,
                agent: record.agent,
                createdAt: record.createdAt,
                enabledModelIds: record.enabledModelIds,
                label: CODING_AGENT_LABELS[record.agent],
                loadingModels: this.agentsLoadingModels.has(record.agent),
                modelEfforts: record.modelEfforts,
                models: record.models,
                modelsError: this.agentModelErrors.get(record.agent),
              },
            ]
          : [];
      }),
    };
  }

  /**
   * Starts the agent once to read its models, and stops it. Nothing is saved.
   * A call during a read waits for it, so one agent runs. With `reuseRecent`,
   * a read that ended a short time ago answers too.
   */
  readCodingAgentModels(
    agent: CodingAgentId,
    options: { reuseRecent?: boolean } = {}
  ): Promise<CodingAgentModelRead> {
    return this.codingAgentRead(agent, options).read;
  }

  /**
   * All models, as soon as the ones that start on have their efforts. It
   * shares the agent start with `readCodingAgentModels`.
   */
  listCodingAgentModels(agent: CodingAgentId): Promise<CodingAgentModelRead> {
    return this.codingAgentRead(agent, { reuseRecent: true }).listed;
  }

  /**
   * The first list the Add form shows. For Codex it can come before its ACP
   * agent starts. An add still waits for the agent, so a Codex that cannot
   * start is not saved.
   */
  previewCodingAgentModels(
    agent: CodingAgentId
  ): Promise<CodingAgentModelRead> {
    return this.codingAgentRead(agent, { reuseRecent: true }).preview;
  }

  /**
   * Starts to read each agent that can be added, so a pick in the Add form
   * finds its models ready. An agent takes hundreds of MB while it starts, so
   * a smaller server starts one at a time, and a small one none.
   */
  async warmCodingAgentModels(): Promise<void> {
    const memoryMib = readMachineMemoryMib();

    if (!meetsMemoryRequirement(memoryMib, WARM_ONE_AGENT_MIN_MIB)) {
      return;
    }

    const { installedAgents, providers } =
      await this.listCodingAgentProviders();

    const missing = installedAgents.filter(
      (agent) => !providers.some((provider) => provider.agent === agent)
    );

    const warm = (agent: CodingAgentId) =>
      this.listCodingAgentModels(agent).catch((error: Error) =>
        // The form starts the agent again and shows this error on a pick.
        log("info", "coding_agent.warm_failed", {
          agent,
          error: error.message,
        })
      );

    if (meetsMemoryRequirement(memoryMib, WARM_ALL_AGENTS_MIN_MIB)) {
      await Promise.all(missing.map(warm));

      return;
    }

    for (const agent of missing) {
      await warm(agent);
    }
  }

  private codingAgentRead(
    agent: CodingAgentId,
    { reuseRecent = false }: { reuseRecent?: boolean }
  ): RecentCodingAgentRead {
    const last = this.codingAgentReads.get(agent);

    if (
      last &&
      (last.doneAt === null ||
        (reuseRecent && Date.now() - last.doneAt < CODING_AGENT_READ_REUSE_MS))
    ) {
      return last;
    }

    const listed = Promise.withResolvers<CodingAgentModelRead>();
    const preview = Promise.withResolvers<CodingAgentModelRead>();

    const read = this.startCodingAgentModelRead(agent, {
      onListed: (models) => {
        preview.resolve(models);
        listed.resolve(models);
      },
      onPreview: preview.resolve,
    });

    const entry: RecentCodingAgentRead = {
      doneAt: null,
      listed: listed.promise,
      preview: preview.promise,
      read,
    };

    this.codingAgentReads.set(agent, entry);

    read.then(
      (models) => {
        entry.doneAt = Date.now();
        entry.listed = read;
        entry.preview = read;
        listed.resolve(models);
        preview.resolve(models);
      },
      // The caller gets the error. The next call starts the agent again.
      (error: Error) => {
        this.codingAgentReads.delete(agent);
        listed.reject(error);
        preview.reject(error);
      }
    );

    // Often nothing waits for the early lists; `read` reports the error.
    listed.promise.catch(() => undefined);
    preview.promise.catch(() => undefined);

    return entry;
  }

  private async startCodingAgentModelRead(
    agent: CodingAgentId,
    {
      onListed,
      onPreview,
    }: Record<"onListed" | "onPreview", (read: CodingAgentModelRead) => void>
  ): Promise<CodingAgentModelRead> {
    const preset = acpPresetFor(agent);

    if (!preset) {
      throw new NakamaApiError("Unknown coding agent.", 400);
    }

    const label = CODING_AGENT_LABELS[agent];

    const withDefaults = ({ currentModelId, models }: AcpAgentModelList) => ({
      acpAgent: preset.agent,
      enabledModelIds: defaultCodingAgentModelIds(models, currentModelId),
      modelEfforts: defaultCodingAgentModelEfforts(models),
      models,
    });

    if (agent === "codex") {
      // Before the ACP agent, not beside it: each takes about 700 MB. This
      // start also loads the program, so the agent's own start is shorter.
      try {
        const direct = await readCodexModels(preset.agent);

        if (direct.models.length > 0) {
          onPreview(withDefaults(direct));
        }
      } catch (error) {
        log("info", "coding_agent.preview_failed", {
          agent,
          error: String(error),
        });
      }
    }

    const list = await readInEmptyFolder(agent, (cwd) =>
      readAcpAgentModels(preset.agent, cwd, undefined, (early) => {
        if (early.models.length > 0) {
          onListed(withDefaults(early));
        }
      })
    );

    if (list.models.length === 0) {
      throw new NakamaApiError(`${label} did not list any models.`, 400);
    }

    return withDefaults(list);
  }

  /**
   * The slash commands a new Code chat will have. It starts the agent once, so
   * call it only when the user asks for the list. With no project yet, the
   * agent runs in an empty folder and lists the commands every project has.
   */
  async readCodingAgentCommands(
    agent: CodingAgentId,
    projectRoot: string | null
  ): Promise<AcpSessionCommandsResponse> {
    const added = Boolean(await findSavedCodingAgent(agent));

    const preset = acpPresetFor(agent);

    if (!(added && preset && isAcpAgentInstalled(preset.agent))) {
      throw new NakamaApiError(
        `${CODING_AGENT_LABELS[agent]} is not available on this computer.`,
        409
      );
    }

    const read = (cwd: string) => readAcpAgentCommands(preset.agent, cwd);

    const commands = projectRoot
      ? await read(projectRoot).catch((error: Error) => {
          throw agentStartError(agent, error);
        })
      : await readInEmptyFolder(agent, read);

    return {
      commands: commands.map(({ description, name }) => ({
        description,
        name,
      })),
    };
  }

  /**
   * Saves the agent with the models the admin turned on, in their order, or
   * the newest ones. It uses the read that the Add form started, or starts the
   * agent. An agent that cannot start is not saved. When only models that start
   * on are picked, it does not wait for the efforts of the others: they are
   * saved when the read ends.
   */
  async createCodingAgentProvider(
    agent: CodingAgentId,
    choice: {
      enabledModelIds?: string[];
      modelEfforts?: Record<string, string>;
    } = {}
  ): Promise<CodingAgentProviderSummary> {
    const existing = Boolean(await findSavedCodingAgent(agent));

    // A second add would drop the admin's saved models and efforts.
    if (existing) {
      throw new NakamaApiError(
        `${CODING_AGENT_LABELS[agent]} is already added.`,
        409
      );
    }

    const reading = this.codingAgentRead(agent, { reuseRecent: true });
    const early = await reading.listed;

    const partial =
      reading.doneAt === null &&
      (choice.enabledModelIds ?? []).every((id) =>
        early.enabledModelIds.includes(id)
      );

    const read = partial ? early : await reading.read;

    // Only ids the agent lists now: the request may come from an older read.
    const enabled = requireEnabledModelIds(
      choice.enabledModelIds
        ? orderedCodingAgentModelIds(read.models, choice.enabledModelIds)
        : read.enabledModelIds
    );

    const record = {
      agent,
      createdAt: new Date().toISOString(),
      enabledModelIds: enabled,
      modelEfforts: sanitizeCodingAgentModelEfforts(
        read.models,
        choice.modelEfforts ?? {}
      ),
      models: read.models,
    };

    await saveCodingAgentProvider(agent, record);

    this.agentModelErrors.delete(agent);

    if (partial) {
      this.agentsLoadingModels.add(agent);
      void reading.read
        .then((full) => this.saveCodingAgentRead(agent, full))
        .catch((error: Error) => {
          // The saved models still work. Manage shows this, next to Refresh.
          if (!(error instanceof NakamaApiError && error.status === 404)) {
            this.agentModelErrors.set(agent, error.message);
          }

          log("warn", "coding_agent.models_not_completed", {
            agent,
            error: error.message,
          });
        })
        .finally(() => this.agentsLoadingModels.delete(agent));
    }

    return {
      ...record,
      acpAgent: read.acpAgent,
      label: CODING_AGENT_LABELS[agent],
      loadingModels: partial,
    };
  }

  /** Sets which models the picker shows, their order and efforts. At least one stays on. */
  async updateCodingAgentProvider(
    agent: CodingAgentId,
    choice: { enabledModelIds: string[]; modelEfforts?: Record<string, string> }
  ): Promise<CodingAgentProviderSummary> {
    const preset = acpPresetFor(agent);

    const record = await findSavedCodingAgent(agent);

    if (!(preset && record)) {
      throw new NakamaApiError("Coding agent not found.", 404);
    }

    const enabled = requireEnabledModelIds(
      orderedCodingAgentModelIds(record.models, choice.enabledModelIds)
    );

    const updated = {
      ...record,
      enabledModelIds: enabled,
      modelEfforts: sanitizeCodingAgentModelEfforts(
        record.models,
        choice.modelEfforts ?? record.modelEfforts
      ),
    };

    await saveCodingAgentProvider(agent, updated);

    return {
      ...updated,
      acpAgent: preset.agent,
      label: CODING_AGENT_LABELS[agent],
    };
  }

  /**
   * Reads the agent's models again and saves them. The models that are on keep
   * their order and efforts; new ones start off.
   */
  async refreshCodingAgentProvider(
    agent: CodingAgentId
  ): Promise<CodingAgentProviderSummary> {
    await savedCodingAgent(agent);

    return this.saveCodingAgentRead(
      agent,
      await this.readCodingAgentModels(agent)
    );
  }

  private async saveCodingAgentRead(
    agent: CodingAgentId,
    read: CodingAgentModelRead
  ): Promise<CodingAgentProviderSummary> {
    // The read takes seconds: an admin may have changed or removed it since.
    const record = await savedCodingAgent(agent);

    const enabled = orderedCodingAgentModelIds(
      read.models,
      record.enabledModelIds
    );

    const updated = {
      ...record,
      enabledModelIds: enabled.length > 0 ? enabled : read.enabledModelIds,
      modelEfforts: sanitizeCodingAgentModelEfforts(
        read.models,
        record.modelEfforts
      ),
      models: read.models,
    };

    await saveCodingAgentProvider(agent, updated);
    this.agentModelErrors.delete(agent);

    return {
      ...updated,
      acpAgent: read.acpAgent,
      label: CODING_AGENT_LABELS[agent],
    };
  }

  /** Profiles that run this agent keep running it; only the provider entry goes. */
  async deleteCodingAgentProvider(agent: CodingAgentId): Promise<void> {
    await saveCodingAgentProvider(agent, null);
    this.agentModelErrors.delete(agent);
  }

  private async unpublishProviderModels(
    providerId: string,
    instance?: ProviderInstance
  ): Promise<void> {
    const prefix = `${providerId}::`;

    for (const org of await this.db.listOrganizations()) {
      for (const publication of await this.db.listOrgSharedResources(org.id)) {
        if (
          publication.resourceKind === "model" &&
          publication.resourceId.startsWith(prefix) &&
          !(
            instance &&
            modelExistsOnInstance(
              instance,
              publication.resourceId.slice(prefix.length)
            )
          )
        ) {
          await this.db.deleteOrgSharedResource(org.id, publication.id);
        }
      }
    }
  }

  async persistXaiOAuth(
    providerId: string,
    oauth: XaiOAuthCredentials
  ): Promise<void> {
    await this.persistOAuth(providerId, "xai_oauth", "Grok", (instance) =>
      applyXaiOAuthToInstance(instance, oauth)
    );
  }
  async persistChatgptOAuth(
    providerId: string,
    oauth: ChatgptOAuthCredentials
  ): Promise<void> {
    await this.persistOAuth(providerId, "chatgpt", "ChatGPT", (instance) =>
      applyChatgptOAuthToInstance(instance, oauth)
    );
  }

  private async persistOAuth(
    providerId: string,
    type: ProviderInstance["type"],
    label: string,
    apply: (instance: ProviderInstance) => ProviderInstance
  ): Promise<void> {
    await providerPublicationLock.withLock("providers", async () => {
      if (!this.userConfig) {
        throw new Error("Provider is not configured.");
      }

      const current = findProviderInstance(this.userConfig, providerId);

      if (!current || current.type !== type) {
        throw new Error(`${label} provider not found.`);
      }

      await this.saveConfig(
        this.configWithInstance(this.userConfig, apply(current))
      );
    });
  }

  async getModels(
    options: { source?: "catalog" | "remote" } = {}
  ): Promise<ModelsResponse> {
    await this.refreshManagedProviderKeys();
    this.refreshNakamaCloudModelsSoon();
    const active = getActiveProviderInstance(this.userConfig);
    const configured = this.userConfig?.providers ?? [];
    const currentProviderId = this.userConfig?.defaultProviderId ?? null;
    const compatible = active?.type === "openai_compatible" ? active : null;

    const remote =
      options.source === "remote" && compatible?.baseUrl
        ? await fetchRemoteOpenAIModels(compatible.baseUrl, compatible.apiKey)
        : undefined;

    const current = this.userConfig?.providers ?? [];

    return {
      baseUrl: compatible?.baseUrl ?? null,
      catalog: AVAILABLE_MODELS,
      currentProviderId: configured.length > 0 ? currentProviderId : null,
      customModels:
        remote ??
        (compatible || active?.type === "openrouter"
          ? active?.customModels
          : undefined),
      displayName: compatible?.label ?? null,
      models:
        configured.length > 0
          ? mergeModelsForConfig(
              remote
                ? current.map((instance) =>
                    instance.id === active?.id
                      ? { ...active, customModels: remote }
                      : instance
                  )
                : current
            )
          : AVAILABLE_MODELS,
      provider: active?.type ?? null,
      providers: configured.map((instance) =>
        toProviderInstanceSummary(instance, countModelsForInstance(instance))
      ),
    };
  }

  /**
   * The requester's own ledger only. Usage is tenant data, so a status
   * response must never be able to answer with another org's totals (#1306).
   */
  async getLlmUsageStats(orgId: string | null) {
    const stored = orgId ? await this.llmUsageTracker?.getStats(orgId) : null;

    return (
      stored ?? {
        estimatedCostUsd: 0,
        inputTokens: 0,
        outputTokens: 0,
        requestCount: 0,
        totalTokens: 0,
        trackedSince: new Date().toISOString(),
      }
    );
  }

  async getLlmUsageDailyStats(orgId: string | null) {
    return orgId
      ? ((await this.llmUsageTracker?.getDailyStats(orgId)) ?? [])
      : [];
  }

  async getLlmUsageStatsByModel(orgId: string | null) {
    return orgId
      ? ((await this.llmUsageTracker?.getStatsByModel(orgId)) ?? [])
      : [];
  }

  /**
   * Usage per agent and per user in one org, with display names. A deleted
   * agent or user keeps its row so the groups still add up to the org total;
   * it only loses its name.
   */
  async getLlmUsageStatsByActor(orgId: string) {
    const byActor = await this.llmUsageTracker?.getStatsByActor(orgId);

    if (!byActor) {
      return { agents: [], users: [] };
    }

    const profileNames = new Map(
      (await this.db.listProfilesForOrg(orgId)).map((profile) => [
        profile.id,
        profile.name,
      ])
    );

    const users = await Promise.all(
      byActor.users.map(async (group) => {
        if (!group.id) {
          return group;
        }

        const user = await this.db.getUserById(group.id);

        return { ...group, name: user ? user.name || user.email : null };
      })
    );

    return {
      agents: byActor.agents.map((group) => ({
        ...group,
        name: group.id ? (profileNames.get(group.id) ?? null) : null,
      })),
      users,
    };
  }

  async configureProvider(
    request: ConfigureProviderRequest
  ): Promise<ConfigureProviderResponse> {
    const result = await this.createProvider({
      apiKey: request.apiKey,
      baseUrl: request.baseUrl,
      customModels: request.customModels,
      hostMode: request.hostMode,
      label: request.displayName,
      model: request.model,
      type: request.provider,
    });

    const instance = findProviderInstance(this.userConfig, result.provider.id);

    return {
      currentModel: result.initialModel,
      displayName:
        instance?.type === "openai_compatible"
          ? (instance.label ?? null)
          : null,
      provider: result.provider.type,
    };
  }

  private refreshProviderConfig(): void {
    const provider = createProviderFromActiveConfig(this.userConfig);
    this._providerConfigured =
      isProviderConfigured(this.userConfig) && provider !== null;
    this.sessions.invalidateAll();
  }

  /** The saved config, or an empty one before the first provider. */
  private get providerConfig(): UserConfig {
    return this.userConfig ?? { defaultProviderId: null, providers: [] };
  }

  /** Saves first: a failed save leaves the config in use as it was. */
  private async saveConfig(config: UserConfig): Promise<void> {
    await saveUserConfig(config);
    this.userConfig = config;
    this.refreshProviderConfig();
  }

  /** `thinking` is read before, so no await sits between read and save. */
  private firstConfig(thinking: ThinkingSettings): UserConfig {
    return {
      ...this.providerConfig,
      ...(!this.userConfig && {
        thinkingEffort: thinking.effort,
        thinkingEnabled: thinking.enabled,
      }),
    };
  }

  /** The config with `updated` in place of the instance with its id. */
  private configWithInstance(
    config: UserConfig,
    updated: ProviderInstance
  ): UserConfig {
    return {
      ...config,
      providers: config.providers.map((instance) =>
        instance.id === updated.id ? updated : instance
      ),
    };
  }

  /** The instance and model a stored model choice runs on. */
  private selectProvider(profileModel: string | null | undefined) {
    return resolveProfileProviderSelection({
      ...this.providerConfig,
      profileModel,
    });
  }

  private createInstanceClient(
    { instance, model }: { instance: ProviderInstance; model: string },
    sessionId?: string
  ): ProviderClient | null {
    return createProviderForInstance(instance, model, process.env, {
      onChatgptTokenRefresh: (instanceId, oauth) =>
        this.persistChatgptOAuth(instanceId, oauth),
      onXaiTokenRefresh: (instanceId, oauth) =>
        this.persistXaiOAuth(instanceId, oauth),
      resolveInstance: (instanceId) =>
        findProviderInstance(this.userConfig, instanceId),
      sessionId,
    });
  }

  private async refreshManagedProviderKeys(): Promise<void> {
    if (!this.managedSecrets) {
      return;
    }

    const fingerprint = await this.managedSecrets.fingerprint();

    if (
      this.secretFingerprint !== null &&
      fingerprint !== this.secretFingerprint
    ) {
      this.sessions.invalidateAll();
      this.composioService?.reloadConfiguration();
    }

    this.secretFingerprint = fingerprint;

    if (!this.userConfig) {
      return;
    }

    const providers = await Promise.all(
      this.userConfig.providers.map(async (instance) => ({
        ...instance,
        apiKey:
          (
            await this.managedSecrets!.resolve(
              "global",
              `provider:${instance.id}`,
              providerSecretEnvNames(
                instance.id,
                instance.type,
                instance.baseUrl
              )
            )
          ).value ?? "",
      }))
    );

    if (
      providers.some(
        (instance, index) =>
          instance.apiKey !== this.userConfig!.providers[index]?.apiKey
      )
    ) {
      this.userConfig = { ...this.userConfig, providers };
      this.refreshProviderConfig();
    }
  }

  private managedProvider(providerId: string) {
    const current = findProviderInstance(this.userConfig, providerId);

    if (!(current && this.managedSecrets)) {
      throw new NakamaApiError("Provider not found.", 404);
    }

    const envNames = providerSecretEnvNames(
      providerId,
      current.type,
      current.baseUrl
    );

    return { current, envNames, secrets: this.managedSecrets };
  }

  async setProviderSecret(
    providerId: string,
    apiKey: string
  ): Promise<UpdateProviderResponse> {
    if (!apiKey?.trim()) {
      throw new NakamaApiError("Enter an API key.", 400);
    }

    const { current, envNames } = this.managedProvider(providerId);

    const secrets = await this.writableSecrets(
      `provider:${providerId}`,
      envNames
    );

    const updated = applyProviderInstanceUpdate(current, { apiKey });
    const model = resolveInitialModel(updated, undefined);

    if (updated.type === "netra") {
      // The full list, so a model added by hand is checked too.
      let discovered: Awaited<
        ReturnType<typeof fetchRemoteOpenAIModels>
      > | null = null;

      try {
        discovered = await fetchRemoteOpenAIModels(
          netraBaseUrl(updated.apiKey, updated.baseUrl),
          updated.apiKey
        );
      } catch (error) {
        if (error instanceof NakamaApiError && error.status === 400) {
          throw error;
        }

        const provider = createProviderForInstance(updated, model);

        if (!provider) {
          throw new NakamaApiError(
            "Netra provider could not be initialized.",
            400
          );
        }

        await provider.generateChat({
          messages: [{ content: "Reply OK.", role: "user" }],
          system: "Reply OK.",
        });
      }

      if (discovered && !discovered.some((entry) => entry.id === model)) {
        throw new NakamaApiError(
          "The selected Netra model is not available to this API key.",
          400
        );
      }
    }

    if (updated.type === "gemini") {
      const provider = createProviderForInstance(updated, model);

      if (!provider) {
        throw new Error("Gemini provider could not be initialized.");
      }

      await provider.generateText({
        format: "text",
        prompt: "Reply with OK.",
        system: "Reply with OK.",
      });
    }

    await rejectRefusedApiKey(updated);

    await secrets.save("global", `provider:${providerId}`, updated.apiKey);

    // The checks above use the network, so only this write takes the lock.
    await providerPublicationLock.withLock("providers", async () => {
      if (!this.userConfig) {
        return;
      }

      this.userConfig = {
        ...this.userConfig,
        providers: this.userConfig.providers.map((instance) =>
          instance.id === providerId
            ? applyProviderInstanceUpdate(instance, { apiKey })
            : instance
        ),
      };
      this.refreshProviderConfig();
    });

    return {
      provider: {
        ...toProviderInstanceSummary(updated, countModelsForInstance(updated)),
        secretSource: "settings",
      },
    };
  }

  async manageProviderSecret(
    providerId: string,
    action: "clear" | "use-stored"
  ): Promise<UpdateProviderResponse> {
    const { envNames, secrets } = this.managedProvider(providerId);

    if (action === "clear") {
      await secrets.delete("global", `provider:${providerId}`);
    } else {
      await secrets.useStored("global", `provider:${providerId}`, envNames);
    }

    await this.refreshManagedProviderKeys();
    const providers = await this.listProviders();

    return {
      provider: providers.providers.find(
        (provider) => provider.id === providerId
      )!,
    };
  }

  /** After a data-root restore, reload provider config and clear in-memory session state. */
  async reloadAfterDataRestore(): Promise<void> {
    await providerPublicationLock.withLock("providers", async () => {
      this.userConfig = await loadUserConfig();
    });

    await this.refreshManagedProviderKeys();
    this.refreshProviderConfig();
    this.sessions.invalidateAll({ cognito: true });
    this.composioService?.reloadConfiguration();
    this.modelSettingsPromise = null;
    await this.ensureModelSettingsLoaded();
  }

  /**
   * The fields an access check reads, from one row lookup. A guard uses it so
   * an unknown id and a hidden agent cost the same, and the full detail loads
   * only after access passes.
   */
  async getProfileAccess(
    orgId: string,
    profileId: string
  ): Promise<{
    isSuper: boolean;
    ownerUserId: string | null;
    sharedWithTeam: boolean;
  } | null> {
    const profile = await this.db.getProfileForOrg(profileId, orgId);

    return profile
      ? {
          isSuper: profile.isSuper,
          ownerUserId: profile.ownerUserId ?? null,
          sharedWithTeam: profile.sharedWithTeam !== false,
        }
      : null;
  }

  async createProfileWithSuperNakama(
    orgId: string,
    request: CreateProfileWithSuperNakamaRequest
  ): Promise<ProfileResponse> {
    const superNakama = (await this.db.listProfilesForOrg(orgId)).find(
      (profile) => profile.isSuper
    );

    if (!superNakama) {
      throw new Error("Super Nakama is not available in this organization.");
    }

    const nameLine = request.name
      ? `Use the name "${request.name}".`
      : "Pick a short name.";

    let createdProfileId: string | null = null;

    await this.runAutomationPrompt(
      orgId,
      superNakama.id,
      [
        "Create one new agent for the request below. Do not ask for confirmation. Call create_profile exactly once with name and soulFiles (SOUL.md and INSTRUCTIONS.md), then stop.",
        nameLine,
        `Request: ${request.prompt}`,
      ].join("\n"),
      undefined,
      undefined,
      {
        onChunk() {},
        onToolEnd(event) {
          // SAFETY: create_profile returns { type: "profile_created", profile }; every field is checked below.
          const result = event.result as {
            profile?: { id?: string };
            type?: string;
          } | null;

          if (
            event.tool === "create_profile" &&
            result?.type === "profile_created" &&
            result.profile?.id
          ) {
            createdProfileId = result.profile.id;
          }
        },
      }
    );

    if (!createdProfileId) {
      throw new Error("Super Nakama did not create an agent.");
    }

    return this.profileService.getProfile(orgId, createdProfileId);
  }

  async updateProfile(
    orgId: string,
    profileId: string,
    request: UpdateProfileRequest,
    meta?: ProfileChangeMeta
  ): Promise<ProfileResponse> {
    const response = await this.profileService.updateProfile(
      orgId,
      profileId,
      request,
      meta
    );

    // These change the chat itself, so open chats are rebuilt.
    if (
      request.model !== undefined ||
      request.platformToolsEnabled !== undefined ||
      request.thinkingEffort !== undefined
    ) {
      await this.sessions.invalidateProfile(profileId);
    }

    return response;
  }

  async moveProfile(
    orgId: string,
    profileId: string,
    request: MoveProfileRequest
  ): Promise<ProfileResponse> {
    const result = await this.profileService.moveProfile(
      orgId,
      profileId,
      request
    );

    await this.sessions.invalidateProfile(profileId);

    return result;
  }

  async deleteProfile(orgId: string, profileId: string): Promise<void> {
    await this.profileService.deleteProfile(orgId, profileId);
    await this.backgroundJobs?.closeWhere(
      (chat) => chat.profileId === profileId
    );

    await this.sessions.invalidateProfile(profileId, { clear: true });
  }

  async createTool(request: CreateToolRequest, orgId: string) {
    const tool = await this.profileService.createTool(request, orgId);

    return { tool };
  }

  async deleteTool(toolId: string): Promise<void> {
    const tool = await this.db.getTool(toolId);
    await this.profileService.deleteTool(toolId);

    if (tool?.orgId) {
      await this.managedSecrets?.delete(tool.orgId, `tool:${toolId}`);
    }
  }

  async runToolPlayground<T>(
    toolId: string,
    parameters: T,
    context: { orgId: string; userId: string }
  ): Promise<RunToolResponse> {
    const parsedParameters = agentJsonRecordSchema.parse(parameters);
    const { tool } = await this.profileService.getTool(toolId, context.orgId);
    const handler = getCustomToolHandler(tool.handlerType);

    if (!handler) {
      throw new Error(
        `Only custom ${customToolTypesLabel()} tools can be run in the playground.`
      );
    }

    const record = await this.db.getTool(toolId);

    if (!record) {
      throw new NakamaApiError("Tool not found.", 404);
    }

    const profileId = await this.resolvePlaygroundProfileId(
      context.orgId,
      toolId
    );

    await this.requireExecutionProfile(context.orgId, profileId);

    const toolContext = buildToolExecutionContext({
      ...this.knowledgeToolContext(context.orgId, profileId),
      orgId: context.orgId,
      profileId,
      userId: context.userId,
    });

    const inherited = Boolean(record.orgId && record.orgId !== context.orgId);
    await this.publishedToolRevisionForRecords(context.orgId, [record]);

    const loaded = await handler.load(
      {
        ...record,
        moduleOrgId: record.orgId,
        orgId: inherited ? context.orgId : record.orgId,
      },
      inherited ? toolContext : undefined
    );

    if (!loaded) {
      throw new Error(`Failed to load tool "${tool.name}".`);
    }

    await this.publishedToolRevisionForRecords(context.orgId, [record]);

    const raw = await executeToolCall(
      [loaded],
      { arguments: parsedParameters, id: randomUUID(), name: loaded.name },
      toolContext
    );

    const toolError = z.object({ error: z.string() }).safeParse(raw);

    if (toolError.success) {
      return { error: toolError.data.error, ok: false };
    }

    return { ok: true, result: raw };
  }

  async suggestToolPlaygroundParams(
    toolId: string,
    prompt: string,
    orgId: string
  ): Promise<SuggestToolParamsResponse> {
    const { tool } = await this.profileService.getTool(toolId, orgId);
    const handler = getCustomToolHandler(tool.handlerType);

    if (!handler) {
      throw new Error(
        `Only custom ${customToolTypesLabel()} tools support parameter suggestions.`
      );
    }

    const provider = createProviderFromActiveConfig(
      this.userConfig,
      process.env
    );

    const parameters = await suggestToolParamsFromPrompt(
      {
        description: tool.description,
        parameters: tool.parameters,
        prompt,
        toolName: tool.name,
      },
      { provider: provider ?? undefined }
    );

    return { parameters };
  }

  /**
   * Setup steps for the user's goal: toolkits to connect, skills to give the
   * agent, business context to write. Reads USER.md, so it also works after a
   * memory import that left "Help with" empty.
   */
  async getSetupChecklist(
    orgId: string,
    userId: string,
    profileId: string
  ): Promise<SetupChecklistResponse> {
    await this.profiles.getProfile(orgId, profileId);

    const [userContext, toolkits, skills, assignedSkills, orgMemory] =
      await Promise.all([
        this.db.getUserContext(orgId, userId),
        // Composio is optional and remote: no key or no network means no
        // toolkit steps, not a failed checklist.
        this.composioService?.listToolkits(orgId, userId).catch(() => null) ??
          null,
        this.skills.listSkills(orgId),
        this.skillsService?.listSkillsForProfile(profileId) ?? [],
        this.orgMemoryService.getMemory(orgId),
      ]);

    const candidates = listSetupChecklistCandidates({
      assignedSkillIds: assignedSkills.map((skill) => skill.id),
      catalog: toolkits?.catalog ?? [],
      orgMemory,
      skills: skills.skills,
      userConnections: toolkits?.userConnections ?? [],
    });

    return buildSetupChecklist(
      { candidates, userContext },
      { provider: createProviderFromActiveConfig(this.userConfig, process.env) }
    );
  }

  async assignSkill(
    orgId: string,
    profileId: string,
    request: AssignSkillRequest,
    meta?: ProfileChangeMeta
  ): Promise<ProfileResponse> {
    const profile = await this.profileService.assignSkill(
      orgId,
      profileId,
      request,
      meta
    );

    await this.skillsService?.materializeAssignedPluginSkills(orgId, profileId);

    return profile;
  }

  async unassignSkill(
    orgId: string,
    profileId: string,
    skillId: string,
    meta?: ProfileChangeMeta
  ): Promise<ProfileResponse> {
    const profile = await this.profileService.unassignSkill(
      orgId,
      profileId,
      skillId,
      meta
    );

    await this.skillsService?.materializeAssignedPluginSkills(orgId, profileId);

    return profile;
  }

  async getProfileSoulStatus(
    orgId: string,
    profileId: string,
    includeContents = false
  ): Promise<SoulStatusResponse> {
    await this.requireProfile(orgId, profileId);
    const status = await getSoulStatus(getProfileSoulDir(orgId, profileId));

    if (!includeContents) {
      return { ...status, profileId };
    }

    const stack = await this.loadProfileSoul(orgId, profileId);

    return { ...status, contents: stack.files, profileId };
  }

  async ensureSoulScaffolded(): Promise<void> {
    const profiles = await this.db.listProfiles();

    for (const profile of profiles) {
      if (!profile.orgId) {
        continue;
      }

      await initSoulDirectory(getProfileSoulDir(profile.orgId, profile.id));
    }
  }

  async initProfileSoul(
    orgId: string,
    profileId: string
  ): Promise<InitSoulResponse> {
    await this.requireProfile(orgId, profileId);
    const result = await initSoulDirectory(getProfileSoulDir(orgId, profileId));

    return { ...result, profileId };
  }

  async getProfileSoulStack(
    orgId: string,
    profileId: string
  ): Promise<SoulStackResponse> {
    await this.requireProfile(orgId, profileId);

    const stack = await this.loadProfileSoul(orgId, profileId);

    return { ...stack, profileId };
  }

  private loadProfileSoul(orgId: string, profileId: string) {
    return loadSoulStack(getProfileSoulDir(orgId, profileId), (content) =>
      this.memoryBackend.readMemory(orgId, profileId, "MEMORY.md", content)
    );
  }

  async writeProfileSoulFile(
    orgId: string,
    profileId: string,
    key: string,
    request: UpdateSoulFileRequest,
    meta?: ProfileChangeMeta
  ): Promise<void> {
    await this.requireProfile(orgId, profileId);

    if (!isWritableSoulFileKey(key)) {
      throw new Error(`Invalid soul file key: ${key}`);
    }

    if (
      key !== "memory" &&
      (await this.db.getSharedAgentInstance(orgId, profileId))
    ) {
      throw new NakamaApiError("Shared agent configuration is read-only.", 403);
    }

    const field = soulFieldFromKey(key);
    const soulDir = getProfileSoulDir(orgId, profileId);

    const before =
      (await readTextIfExists(join(soulDir, WRITABLE_SOUL_FILES[key]))) ?? null;

    if (key === "memory") {
      await this.memoryBackend.readMemory(
        orgId,
        profileId,
        "MEMORY.md",
        request.content
      );
    }

    await writeSoulFile(soulDir, key, request.content);

    if (meta && field && before !== request.content) {
      await recordProfileChangeEvent(this.db, {
        actorUserId: meta.actorUserId,
        afterValue: request.content,
        beforeValue: before,
        field,
        orgId,
        profileId,
        source: meta.source,
      });
    }
  }

  /**
   * `createdByUserId` limits the list to the files that user saved, for a member
   * who cannot manage the agent. Paging then applies to that shorter list.
   */
  async listProfileArtifacts(
    orgId: string,
    profileId: string,
    options: ListArtifactsOptions = {},
    createdByUserId?: string
  ): Promise<ListArtifactsResponse> {
    await this.requireProfile(orgId, profileId);

    const listed = await listArtifacts(
      orgId,
      profileId,
      createdByUserId ? { folder: options.folder } : options
    );

    const owners = new Map(
      (await this.db.listArtifactRecords(orgId, profileId)).map((record) => [
        record.filename,
        record,
      ])
    );

    const artifacts = listed.artifacts.map((artifact) => {
      const owner = owners.get(artifact.filename);

      return owner
        ? {
            ...artifact,
            createdBy: {
              channel: owner.channel,
              createdAt: owner.createdAt,
              userId: owner.userId,
              userName: owner.userName,
            },
          }
        : artifact;
    });

    if (!createdByUserId) {
      return { ...listed, artifacts };
    }

    const own = artifacts.filter(
      (artifact) => artifact.createdBy?.userId === createdByUserId
    );

    if (options.limit === undefined) {
      return { ...listed, artifacts: own, total: own.length };
    }

    const offset = options.offset ?? 0;

    return {
      ...listed,
      artifacts: own.slice(offset, offset + options.limit),
      limit: options.limit,
      offset,
      total: own.length,
    };
  }

  async readProfileArtifact(
    orgId: string,
    profileId: string,
    filename: string,
    options: {
      headOnly?: boolean;
      render?: "markdown";
    } = {},
    createdByUserId?: string
  ) {
    await this.requireArtifactCreator(
      orgId,
      profileId,
      filename,
      createdByUserId
    );

    return readArtifactFile({
      filename,
      headOnly: options.headOnly,
      orgId,
      profileId,
      render: options.render,
    });
  }

  async writeProfileArtifact(
    orgId: string,
    profileId: string,
    filename: string,
    content: string,
    createdByUserId?: string
  ): Promise<UpdateArtifactResponse> {
    await this.requireArtifactCreator(
      orgId,
      profileId,
      filename,
      createdByUserId
    );

    return writeArtifactFile({ content, filename, orgId, profileId });
  }

  async deleteProfileArtifact(
    orgId: string,
    profileId: string,
    filename: string,
    createdByUserId?: string
  ): Promise<DeleteArtifactResponse> {
    await this.requireArtifactCreator(
      orgId,
      profileId,
      filename,
      createdByUserId
    );

    const deleted = await deleteArtifactFile({ filename, orgId, profileId });

    await this.db.deleteArtifactRecord(orgId, profileId, deleted.filename);

    return deleted;
  }

  /** With a `createdByUserId`, 403 unless that user saved this artifact. */
  async requireArtifactCreator(
    orgId: string,
    profileId: string,
    filename: string,
    createdByUserId?: string
  ): Promise<void> {
    await this.requireProfile(orgId, profileId);

    if (!createdByUserId) {
      return;
    }

    // Check the file the path reaches, in the form the record stores.
    const name = await resolveArtifactName({ filename, orgId, profileId });

    const record = name
      ? await this.db.getArtifactRecord(orgId, profileId, name)
      : null;

    if (record?.userId !== createdByUserId) {
      throw new NakamaApiError("Forbidden", 403);
    }
  }

  async getUserContext(
    orgId: string,
    userId: string,
    includeContent = false
  ): Promise<UserContextStatusResponse> {
    const raw = await this.db.getUserContext(orgId, userId);

    return buildUserContextStatus(raw, includeContent);
  }

  async initUserContext(
    orgId: string,
    userId: string
  ): Promise<InitUserContextResponse> {
    const existing = normalizeUserContextContent(
      await this.db.getUserContext(orgId, userId)
    );

    if (existing !== undefined) {
      return { created: false };
    }

    await this.db.setUserContext(
      orgId,
      userId,
      USER_CONTEXT_TEMPLATE,
      new Date().toISOString()
    );

    return { created: true };
  }

  async writeUserContext(
    orgId: string,
    userId: string,
    request: UpdateUserContextRequest
  ): Promise<void> {
    await this.db.setUserContext(
      orgId,
      userId,
      request.content,
      new Date().toISOString()
    );
  }

  private async loadUserContextForUser(
    orgId: string,
    userId?: string | null
  ): Promise<string | undefined> {
    if (!userId) {
      return;
    }

    return normalizeUserContextContent(
      await this.db.getUserContext(orgId, userId)
    );
  }

  /**
   * The provider for one Nakama Desktop model call: this install's provider
   * for the model, or its default model when none is named, billed to the org and member, with the org's quota hold
   * and a recorder that counts each call against the org's monthly limits.
   * Null when no provider is set up; a 404 when the model is not here.
   */
  async desktopModelHarness(input: {
    model?: string;
    orgId: string;
    userId: string;
  }): Promise<{
    assertCanStart?: (reservedTokens: number) => Promise<() => Promise<void>>;
    chatOptions?: ProviderChatOptions;
    provider: ProviderClient;
    recordUsage?: (usage: {
      estimated: boolean;
      inputTokens: number;
      outputTokens: number;
      turns?: number;
    }) => void;
  } | null> {
    await this.refreshManagedProviderKeys();

    const resolved = this.selectProvider(input.model);

    // The desktop asks for one model by name. A model this server no longer
    // has is an error, not the default model shown under the old name.
    const requested = decodeStoredModelSelection(input.model);

    if (
      resolved &&
      input.model &&
      !(
        (!requested || requested.providerId === resolved.instance.id) &&
        modelExistsOnInstance(
          resolved.instance,
          requested?.modelId ?? input.model
        )
      )
    ) {
      throw new NakamaApiError(
        "This model is no longer available. Pick another model.",
        404
      );
    }

    const provider = resolved ? this.createInstanceClient(resolved) : null;

    if (!(resolved && provider)) {
      return null;
    }

    const harness = this.createHarness({
      modelId: resolved.model,
      orgId: input.orgId,
      provider,
      providerInstance: resolved.instance,
      thinking: this.resolveWorkspaceThinkingDefaults(),
      userId: input.userId,
    });

    return harness.provider
      ? {
          assertCanStart: this.llmTurnQuotaCheckerFor(input.orgId),
          chatOptions: harness.chatOptions,
          provider: harness.provider,
          recordUsage: this.turnUsageRecorderFor(input.orgId),
        }
      : null;
  }

  /**
   * `orgId` is the tenant the calls made through this harness are billed to.
   * Without one the provider is left unwrapped: the ledger has no unattributed
   * bucket, so an org-less harness must not be allowed to add to any org's.
   */
  private createHarness(options: {
    provider: ProviderClient | null;
    providerInstance?: ProviderInstance | null;
    modelId?: string | null;
    orgId?: string | null;
    profileId?: string | null;
    userId?: string | null;
    thinking: ThinkingSettings;
  }): AgentDependencies {
    const providerInstance = options.providerInstance ?? null;
    const usageOrgId = options.orgId?.trim() ?? "";

    const trackedProvider =
      options.provider && this.llmUsageTracker && options.modelId && usageOrgId
        ? wrapProviderWithUsageTracking(
            options.provider,
            this.llmUsageTracker,
            options.modelId,
            {
              orgId: usageOrgId,
              profileId: options.profileId,
              userId: options.userId,
            },
            {
              // ACP agents report no token usage, so there is no provider to bill.
              provider:
                providerInstance?.type ??
                (options.provider.name === "acp"
                  ? null
                  : options.provider.name),
              providerInstance,
            }
          )
        : options.provider;

    return {
      chatOptions: this.resolveChatProviderOptions(
        providerInstance,
        options.thinking
      ),
      provider: trackedProvider ?? undefined,
    };
  }

  /**
   * The workspace provider has no profile to inherit a tenant from, so the
   * org-scoped callers (the automation drafter) pass their own.
   */
  private createWorkspaceHarness(orgId: string | null): AgentDependencies {
    const activeInstance = getActiveProviderInstance(this.userConfig);

    return this.createHarness({
      modelId: activeInstance
        ? resolveDefaultModelForInstance(activeInstance)
        : null,
      orgId,
      provider: createProviderFromActiveConfig(this.userConfig, process.env),
      providerInstance: activeInstance,
      thinking: this.resolveWorkspaceThinkingDefaults(),
    });
  }

  getUsageStatusFields() {
    const active = getActiveProviderInstance(this.userConfig);
    const currentModel = active ? resolveDefaultModelForInstance(active) : null;

    return {
      costEstimated: isCostEstimated(
        active?.type ?? null,
        currentModel,
        active
      ),
      currentModel,
      displayName:
        active?.type === "openai_compatible" ? (active.label ?? null) : null,
    };
  }

  private async pluginCapabilityRevision(orgId: string): Promise<string> {
    if (!this.pluginService) {
      return "";
    }

    return this.pluginService.capabilityRevisionForOrg(orgId);
  }

  /**
   * Sessions carry no org column; the org is only reachable through their
   * profile. Every by-id session operation resolves scope here so a caller in
   * one org cannot name a session id belonging to another.
   */
  private async getSessionRecordForOrg(
    sessionId: string,
    orgId: string
  ): Promise<StoredSessionRecord | null> {
    // Cognito sessions have no row, so the runtime answers first. Everything
    // that reaches a session funnels through here, which is why the rest of
    // the file needs no branch of its own.
    const record =
      this.sessions.cognitoRecord(sessionId) ??
      (await this.db.getSession(sessionId));

    if (!record) {
      return null;
    }

    const profile = await this.db.getProfileForOrg(record.profileId, orgId);

    return profile ? record : null;
  }

  private async resolveSharedAgentProfile(
    orgId: string,
    profileId: string
  ): ReturnType<OrgService["resolveSharedAgentProfile"]> {
    if (this.orgService) {
      const shared = await this.orgService.resolveSharedAgentProfile(
        orgId,
        profileId
      );

      if (shared?.model) {
        this.normalizeSessionModelOverride(shared.model);
      }

      return shared;
    }

    if (await this.db.getSharedAgentInstance(orgId, profileId)) {
      throw new NakamaApiError("Shared agent is unavailable.", 503);
    }

    return null;
  }

  private async requireExecutionProfile(
    orgId: string,
    profileId: string
  ): Promise<StoredProfileRecord> {
    const profile = await this.requireProfile(orgId, profileId);

    return (await this.resolveSharedAgentProfile(orgId, profileId)) ?? profile;
  }

  private async capabilityRevisionForProfile(
    orgId: string,
    profileId: string
  ): Promise<string> {
    const shared = await this.resolveSharedAgentProfile(orgId, profileId);

    const skills =
      (await this.skillsService?.capabilityRevisionForProfile(
        orgId,
        profileId
      )) ?? "";

    const tools =
      shared?.assignedTools ?? (await this.db.listToolsForProfile(profileId));

    const publishedTools = await this.publishedToolRevisionForRecords(
      orgId,
      tools
    );

    // A shared agent's servers are part of `shared`.
    const mcpServers =
      this.mcpService && !shared
        ? await this.db.listMcpServersForProfile(profileId)
        : [];

    // Every open chat keeps this, and the MCP schemas in it can be large.
    return createHash("sha256")
      .update(
        JSON.stringify([
          shared,
          skills,
          publishedTools,
          tools.map((tool) => tool.id),
          mcpServers.map((server) => [server.id, server.cachedTools]),
        ])
      )
      .digest("base64url");
  }

  private async publishedToolRevisionForRecords(
    orgId: string,
    records: StoredToolRecord[]
  ): Promise<string> {
    const foreign = records.filter(
      (record) => record.orgId && record.orgId !== orgId
    );

    if (!foreign.length) {
      return "";
    }

    if (new Set(records.map((record) => record.name)).size !== records.length) {
      throw new NakamaApiError("Conflicting tool names are assigned.", 409);
    }

    const team = await this.db.getOrganizationById(orgId);

    const parent =
      team?.parentOrgId && !team.archivedAt
        ? await this.db.getOrganizationById(team.parentOrgId)
        : null;

    if (
      !parent ||
      parent.archivedAt ||
      parent.parentOrgId ||
      foreign.some((record) => record.orgId !== parent.id)
    ) {
      throw new NakamaApiError("Tool is unavailable.", 404);
    }

    const catalog = await this.db.listOrgSharedResources(parent.id);

    const publications = foreign.map((record) => {
      const detail = catalog.find(
        (entry) =>
          entry.resourceId === record.id && entry.resourceKind === "tool"
      );

      if (!detail) {
        throw new NakamaApiError("Tool is unavailable.", 404);
      }

      return detail.id;
    });

    return JSON.stringify([foreign, publications]);
  }

  private requireProfile(
    orgId: string,
    profileId: string
  ): Promise<StoredProfileRecord> {
    return this.profileService.requireProfile(orgId, profileId);
  }

  /**
   * A code chat's working folder, project and profile, after the same access
   * check as any chat. Null for a missing session or one that is not a code
   * chat.
   */
  async getCodeSession(
    sessionId: string,
    orgId: string,
    access: ChatProfileAccess
  ): Promise<{
    profileId: string;
    project: string;
    root: string;
    turnChanges: CodeSessionTurnChanges | null;
  } | null> {
    await this.assertSessionProfileAccess(sessionId, orgId, access);
    const record = await this.getSessionRecordForOrg(sessionId, orgId);

    return record?.channel === "code" && record.codingWorkspaceRoot
      ? {
          profileId: record.profileId,
          project: record.codingProjectRoot ?? record.codingWorkspaceRoot,
          root: record.codingWorkspaceRoot,
          turnChanges: record.turnChanges ?? null,
        }
      : null;
  }

  /** Check access with `getCodeSession` first. */
  getCodeTurnFiles(sessionId: string): Promise<CodeSessionTurnFile[] | null> {
    return this.db.getSessionTurnFiles(sessionId);
  }

  async isFolderRunning(root: string): Promise<boolean> {
    for (const sessionId of sessionTurnRegistry.activeSessionIds()) {
      const folder = (await this.db.getSession(sessionId))?.codingWorkspaceRoot;
      const real = folder && existsSync(folder) ? await realpath(folder) : "";

      if (real === root) {
        return true;
      }

      if (real.startsWith(`${root}${sep}`) && (await gitRoot(real)) === root) {
        return true;
      }
    }

    return false;
  }

  /** True while any chat works in this folder. */
  isCodingWorkspaceInUse(root: string): Promise<boolean> {
    return this.db.isCodingWorkspaceInUse(root);
  }

  /** The chat whose permission mode counts. A sub-agent chat uses its parent's. */
  private async codePermissionOwner(
    sessionId: string
  ): Promise<StoredSessionRecord | null> {
    const record = await this.db.getSession(sessionId);

    if (!record?.parentSessionId || sessionKind(record) !== "child") {
      return record;
    }

    return (await this.db.getSession(record.parentSessionId)) ?? record;
  }

  /** Undefined for a chat without the setting: only native Code chats have it. */
  async getCodePermissionMode(
    sessionId: string,
    orgId: string
  ): Promise<CodePermissionMode | undefined> {
    const record = await this.getSessionRecordForOrg(sessionId, orgId);

    if (record?.channel !== "code" || record.codingAgent) {
      return undefined;
    }

    return (
      (await this.codePermissionOwner(sessionId))?.permissionMode ?? "full"
    );
  }

  /** Works during a turn too: each tool call reads the mode again. */
  async updateCodePermissionMode(
    sessionId: string,
    orgId: string,
    mode: CodePermissionMode
  ): Promise<void> {
    if (!(await this.getCodePermissionMode(sessionId, orgId))) {
      throw new NakamaApiError(
        "Permission mode requires a native Code chat.",
        400
      );
    }

    const owner = await this.codePermissionOwner(sessionId);

    if (
      !(owner && (await this.db.updateSessionPermissionMode(owner.id, mode)))
    ) {
      throw new NakamaApiError("Session not found", 404);
    }

    if (mode === "full") {
      this.codePermissions.allowPending(owner.id);
    }
  }

  private async resolveSessionProfile(
    orgId: string,
    profileId?: string
  ): Promise<string> {
    if (profileId !== undefined) {
      return (await this.requireProfile(orgId, profileId.trim())).id;
    }

    const defaultProfile = await this.db.getDefaultProfileForOrg(orgId);

    if (defaultProfile) {
      return defaultProfile.id;
    }

    throw new Error(
      "No profiles exist for this organization. Create a profile in the web dashboard first."
    );
  }

  /** The profile's tools plus the platform groups this kind of turn gets. */
  private async resolveProfileTools(
    profile: StoredProfileRecord,
    kind: TurnKind,
    options: {
      actorRole?: "admin" | "member" | null;
      /** A session's channel; it decides skill_manage for chats. */
      channel?: AgentChannel;
      /** An automation's limit; only the listed items stay. */
      toolLimit?: AutomationToolLimit;
      userId?: string | null;
    } = {}
  ): Promise<ToolDefinition[]> {
    const policy = turnPolicy(kind, options.channel).tools;

    if (!policy) {
      return [];
    }

    const requireOrgId = (): string => {
      if (!profile.orgId) {
        throw new Error("Profile organization is missing.");
      }

      return profile.orgId;
    };

    // Without the caller's folder, so the tool gets this profile's own.
    const ownWorkspace = (context: ToolContext) =>
      buildToolExecutionContext({ ...context, workspaceRoot: undefined });

    const requireSameProfile = (context: ToolContext): string => {
      requireToolOrgMember(context);

      if (
        !context.orgId ||
        context.orgId !== profile.orgId ||
        context.profileId !== profile.id
      ) {
        throw new NakamaApiError("Tool is unavailable.", 404);
      }

      return context.orgId;
    };

    const limit = options.toolLimit;
    const platformOff = platformToolsOff(profile, policy);

    const shared = profile.orgId
      ? await this.resolveSharedAgentProfile(profile.orgId, profile.id)
      : null;

    const storedTools = (
      shared?.assignedTools ?? (await this.db.listToolsForProfile(profile.id))
    ).filter((record) => !limit || limit.toolIds.includes(record.id));

    const publishedTools = profile.orgId
      ? await this.publishedToolRevisionForRecords(profile.orgId, storedTools)
      : "";

    const guarded = Boolean(shared || publishedTools);

    const resolveOptions = {
      actorRole: options.actorRole ?? undefined,
      orgService: this.orgService ?? undefined,
      pluginService: this.pluginService,
      serverTools: this.serverTools,
      userConfig: this.userConfig,
    };

    const tools = guarded
      ? (
          await Promise.all(
            storedTools.map((record) => {
              const inherited = Boolean(
                shared || (record.orgId && record.orgId !== profile.orgId)
              );

              return resolveProfileStoredTools(
                [
                  {
                    ...record,
                    moduleOrgId: record.orgId,
                    orgId:
                      inherited && record.orgId ? profile.orgId : record.orgId,
                  },
                ],
                this.db,
                [],
                {
                  ...resolveOptions,
                  sharedContext: inherited
                    ? buildToolExecutionContext({
                        orgId: profile.orgId!,
                        profileId: profile.id,
                      })
                    : undefined,
                }
              );
            })
          )
        ).flat()
      : await resolveProfileStoredTools(
          storedTools,
          this.db,
          [],
          resolveOptions
        );

    if (guarded) {
      for (let index = 0; index < tools.length; index++) {
        const tool = tools[index]!;
        const record = storedTools.find((item) => item.name === tool.name)!;

        if (!shared && (!record.orgId || record.orgId === profile.orgId)) {
          continue;
        }

        tools[index] = {
          ...tool,
          // The source can replace its handler after the caller selects a batch.
          parallelSafe: false,
          run: async (input, context) => {
            const orgId = requireSameProfile(context);

            const current = await this.resolveSharedAgentProfile(
              orgId,
              profile.id
            );

            if (shared && !current) {
              throw new NakamaApiError("Tool is unavailable.", 404);
            }

            const currentRecords =
              current?.assignedTools ??
              (await this.db.listToolsForProfile(profile.id));

            await this.publishedToolRevisionForRecords(orgId, currentRecords);

            const assigned = currentRecords.find(
              (item) => item.id === record.id && item.name === tool.name
            );

            // A new handler needs a new approval policy before execution.
            if (!assigned || assigned.handlerType !== record.handlerType) {
              throw new NakamaApiError("Tool is unavailable.", 404);
            }

            const [definition] = await resolveProfileStoredTools(
              [
                {
                  ...assigned,
                  moduleOrgId: assigned.orgId,
                  orgId: assigned.orgId ? orgId : null,
                },
              ],
              this.db,
              [],
              {
                ...resolveOptions,
                sharedContext: buildToolExecutionContext({
                  orgId,
                  profileId: profile.id,
                }),
              }
            );

            if (!definition) {
              throw new NakamaApiError("Tool is unavailable.", 404);
            }

            return definition.run(input, ownWorkspace(context));
          },
        };
      }
    }

    let resolved = [...tools];

    // A skill or a custom tool picks its own name, so only a platform handler
    // is trusted by name.
    const readOnlyTools = new Set(
      tools.filter((tool) =>
        storedTools.some(
          (record) =>
            record.name === tool.name &&
            record.handlerType === "builtin" &&
            READ_ONLY_TOOL_NAMES.has(tool.name)
        )
      )
    );

    if (this.mcpService) {
      const mcpServers = (
        shared?.assignedMcpServers ??
        (await this.db.listMcpServersForProfile(profile.id))
      ).filter((server) => !limit || limit.mcpServerIds.includes(server.id));

      const orgId = requireOrgId();

      const discoveryAccess =
        policy.mcpDiscovery &&
        process.env.NAKAMA_MCP_TOOL_DISCOVERY === "1" &&
        !profile.acpAgent
          ? async (
              serverId: string,
              toolName: string,
              context: ToolContext
            ) => {
              requireToolOrgMember(context);

              if (
                context.orgId !== orgId ||
                context.profileId !== profile.id ||
                !(await this.db.getProfileForOrg(profile.id, orgId))
              ) {
                return false;
              }

              const current = shared
                ? ((await this.resolveSharedAgentProfile(orgId, profile.id))
                    ?.assignedMcpServers ?? [])
                : await this.db.listMcpServersForProfile(profile.id);

              return current.some(
                (server) =>
                  server.id === serverId &&
                  server.enabled &&
                  server.cachedTools.some((tool) => tool.name === toolName)
              );
            }
          : undefined;

      const mcpDefinitions = (servers: typeof mcpServers) =>
        buildMcpToolDefinitions(
          servers,
          this.mcpService!,
          this.db,
          orgId,
          profile.id,
          discoveryAccess
        );

      const mcpTools = shared
        ? mcpServers.flatMap((server) =>
            mcpDefinitions([server]).map<ToolDefinition>((tool) => ({
              ...tool,
              run: async (input, context) => {
                requireSameProfile(context);

                const current = await this.resolveSharedAgentProfile(
                  orgId,
                  profile.id
                );

                const assigned = current?.assignedMcpServers.find(
                  (item) => item.id === server.id
                );

                const definition =
                  assigned &&
                  mcpDefinitions([assigned]).find(
                    (item) => item.name === tool.name
                  );

                if (!definition) {
                  throw new NakamaApiError("Tool is unavailable.", 404);
                }

                return definition.run(input, ownWorkspace(context));
              },
            }))
          )
        : mcpDefinitions(mcpServers);

      resolved.push(...mcpTools);

      for (const tool of mcpTools) {
        if (tool.readOnly) {
          readOnlyTools.add(tool);
        }
      }
    }

    if (this.composioService && this.mcpClientManager && options.userId) {
      const orgId = requireOrgId();

      const composio = this.composioService;

      const composioService = {
        connectToolkit: composio.connectToolkit.bind(composio),
        getAssignedToolkitRecords: async (
          ...args: Parameters<typeof composio.getAssignedToolkitRecords>
        ) =>
          (await composio.getAssignedToolkitRecords(...args)).filter(
            ({ orgToolkit }) =>
              !limit ||
              limit.composioToolkits.includes(
                orgToolkit.toolkitSlug.toLowerCase()
              )
          ),
        getProfileSessionEndpoint:
          composio.getProfileSessionEndpoint.bind(composio),
        isAvailable: composio.isAvailable.bind(composio),
      };

      resolved.push(
        ...(await buildComposioConnectTools(
          orgId,
          options.userId,
          profile.id,
          composioService,
          {
            // The web tool is always offered, so a profile with no tools of
            // its own keeps the assigned-only tool and stays tool-free. With
            // platform tools off, it also gets only the assigned-only tool.
            channel:
              limit || resolved.length === 0 || platformOff
                ? undefined
                : options.channel,
          }
        )),
        ...(await buildComposioToolDefinitions(
          orgId,
          options.userId,
          profile.id,
          composioService,
          this.mcpClientManager
        ))
      );
    }

    // A profile with no tools of its own (builtin, MCP, and Composio all
    // empty) answers without tools.  Skip the platform groups below so an
    // admin who stripped every tool from a profile actually gets an empty tool
    // list on chat turns — injecting 16 helpers here makes small local models
    // print a fake tool call as plain text instead of doing the work.
    // An admin can also turn the groups off for chat turns, so the agent sees
    // only the tools assigned to it.
    const hasOwnTools = resolved.length > 0 && !platformOff;

    if (hasOwnTools && policy.automation) {
      resolved.push(...this.automationTools);
    }

    if (hasOwnTools && policy.todo) {
      resolved.push(...this.todoTools);
    }

    if (hasOwnTools && policy.question) {
      resolved.push(...this.questionTools);
    }

    if (this.skillsService) {
      const orgId = requireOrgId();

      // A limit lists only tools, MCP servers, and connectors, so it leaves
      // out skill tools.
      const skillTools = limit
        ? []
        : await this.skillsService.loadToolsForProfile(orgId, profile.id);

      resolved.push(...skillTools);

      if (await this.skillsService.hasModelLoadableSkills(orgId, profile.id)) {
        resolved.push(
          createLoadSkillTool({
            extraContext: (skill) =>
              this.formatSkillHostContext(profile, skill.name),
            recordUsage: kind !== "cognito",
            skillsService: this.skillsService,
          })
        );
      }

      // Interactive web/cli only: messaging, automation, task, and subagent omit this.
      if (hasOwnTools && policy.skillManage) {
        const assignedSkills = await this.skillsService.listSkillsForProfile(
          profile.id
        );

        if (
          assignedSkills.some(
            (skill) =>
              skill.name === "manage-skills" || skill.name === "skill-installer"
          )
        ) {
          resolved.push(
            ...createSkillManageTools({
              skillProposalService: this.skillProposalService,
              skillsService: this.skillsService,
            })
          );
        }
      }
    }

    // Super Nakama and org memory tools are not in the picker, so a limit
    // leaves them out too.
    if (!limit && profile.isSuper) {
      resolved.push(
        ...this.superNakamaTools.filter(
          (tool) =>
            tool.name !== "create_group" || profile.groupsEnabled !== false
        )
      );
    } else if (
      !limit &&
      this.skillsService &&
      (await this.skillsService.listSkillsForProfile(profile.id)).some(
        (skill) => skill.name === "create-plugin"
      )
    ) {
      // Any agent given create-plugin hands its draft to the same admin review.
      resolved.push(
        ...this.superNakamaTools.filter(
          (tool) => tool.name === "submit_plugin_draft"
        )
      );
    }

    if (hasOwnTools && !limit) {
      resolved.push(...this.orgMemoryTools);

      for (const tool of this.orgMemoryTools) {
        if (READ_ONLY_TOOL_NAMES.has(tool.name)) {
          readOnlyTools.add(tool);
        }
      }
    }

    if (!policy.memoryWrite) {
      resolved = resolved.filter(
        (tool) => tool.name !== PROPOSE_ORG_MEMORY_TOOL_NAME
      );
    }

    // A sub-agent resolves the agent's full set, so a limit turns it off.
    if (!policy.subAgent || limit) {
      resolved = resolved.filter((tool) => tool.name !== SUB_AGENT_TOOL_NAME);
    }

    if (
      guarded &&
      new Set(resolved.map((tool) => tool.name)).size !== resolved.length
    ) {
      throw new NakamaApiError("Conflicting tool names are assigned.", 409);
    }

    return policy.readOnly
      ? refuseToolsOutside(resolved, readOnlyTools)
      : resolved;
  }

  private async buildChatSession(
    record: StoredSessionRecord,
    {
      channel,
      initialHistory: cognitoHistory,
      isPlatformAdmin,
      kind,
      orgId,
      orgRole,
    }: ChatBuildContext
  ): Promise<AgentChatSession> {
    const { id: sessionId, model: modelOverride, profileId, userId } = record;
    const cognito = kind === "cognito";
    await this.refreshManagedProviderKeys();
    await this.ensureModelSettingsLoaded();

    const storedProfile = await this.requireExecutionProfile(orgId, profileId);

    const code =
      channel === "code" ? codeChatProfile(storedProfile, record) : null;

    const profile = code?.profile ?? storedProfile;

    const selectedModel = modelOverride
      ? this.normalizeSessionModelOverride(modelOverride)
      : profile.model;

    // Netra limits come from a network lookup, so start it now and let it
    // run while the tools, prompt, and history load.
    const compactionLookup = this.resolveCompactionConfig(
      profile,
      selectedModel
    );

    // Keep a failure for the await below, not as an unhandled rejection.
    compactionLookup.catch(() => undefined);

    const codingRoot = existingCodingRoot(record);

    // A code chat must never fall back to the profile folder.
    if (channel === "code" && !codingRoot) {
      throw new NakamaApiError(
        record.codingProjectRoot
          ? WORKTREE_GONE
          : "This project folder is gone. Add it to Code mode again.",
        409
      );
    }

    // The kind decides the platform tools and prompt lines: a child chat gets
    // the in-memory sub-agent's limits, a cognito chat no skill_manage.
    const policy = turnPolicy(kind, channel);

    const pluginOrgRole = SHARED_HISTORY_CHANNELS.includes(channel)
      ? "member"
      : orgRole;

    // A coding agent brings its own tools and gets only the simulator.
    const codingAgent = Boolean(profile.acpAgent && code);

    let tools =
      code && codingAgent
        ? code.tools
        : channel === "code"
          ? resolveCodeSessionTools({
              child: kind === "child",
              subAgent: policy.tools?.subAgent
                ? this.serverTools.subAgent
                : null,
            })
          : await this.resolveProfileTools(profile, kind, {
              actorRole:
                pluginOrgRole === "admin" || pluginOrgRole === "member"
                  ? pluginOrgRole
                  : undefined,
              channel,
              userId,
            });

    // Part of the "no tools" contract: session-history and channel-artifact
    // helpers are also platform groups, so a profile that resolved to zero
    // tools, or turned platform tools off, must not receive them either.
    const platformOff = platformToolsOff(profile, policy.tools);

    const withPlatformGroups = tools.length > 0 && !platformOff && !codingAgent;

    // A Code chat can plan first: plan mode runs only these tools. The code
    // tools are platform builtins, so their names are trusted.
    let planModeTools: Set<ToolDefinition> | undefined;

    if (channel === "code" && !profile.acpAgent) {
      // One ask_user_question: where the profile has the questions tool, the
      // Code variant takes its place; else the plan-only variant is added.
      const asks = tools.some((tool) => this.questionTools.includes(tool));

      tools = [
        ...tools.filter((tool) => !this.questionTools.includes(tool)),
        ...(asks ? this.codeQuestionTools : this.planQuestionTools),
        this.writePlanTool,
      ];
      planModeTools = new Set(
        tools.filter(
          (tool) =>
            tool === this.writePlanTool ||
            this.planQuestionTools.includes(tool) ||
            this.codeQuestionTools.includes(tool) ||
            READ_ONLY_TOOL_NAMES.has(tool.name)
        )
      );
    }

    // After planModeTools, which holds the tools themselves. sub_agent only
    // starts a chat, whose own calls ask; the rest of the set reads.
    const readsOnly = planModeTools;

    if (readsOnly) {
      tools = tools.map((tool) =>
        readsOnly.has(tool) || tool.name === SUB_AGENT_TOOL_NAME
          ? tool
          : this.codePermissions.guard(tool, sessionId)
      );
    }

    // After the guard: the todo list is the chat's own, so no call asks. Plan
    // mode refuses it, since write_plan holds the steps there.
    if (planModeTools && policy.tools?.todo) {
      tools = [...tools, ...this.todoTools];
    }

    // A coding agent and a sub-agent chat have nobody to wake.
    const backgroundJobs =
      this.backgroundJobs &&
      kind !== "child" &&
      !profile.acpAgent &&
      runsLocally({ channel }) &&
      tools.some((tool) => tool.name === bashTool.name)
        ? this.backgroundJobs
        : null;

    let jobsNote = "";

    if (backgroundJobs) {
      tools = [...tools, jobTool];
    }

    if (channel === "discord" && withPlatformGroups) {
      tools = [...tools, ...createSendDiscordArtifactTools()];
    }

    if (channel === "whatsapp" && withPlatformGroups) {
      tools = [...tools, sendWhatsAppArtifactTool];
    }

    // Same table as the tools above on purpose: a channel that can manage
    // skills is a channel that needs the catalog to track what it has seen.
    // Splitting them later means splitting the table, which is a visible edit.
    const skillUsageContext = SKILL_MANAGE_CHANNELS[channel]
      ? { seenCatalogSkillIds: new Set<string>(), sessionId }
      : undefined;

    const { systemPrompt, soulActive } = await this.resolveProfileSystemPrompt(
      orgId,
      profileId,
      profile.systemPrompt,
      orgRole,
      skillUsageContext,
      !cognito,
      false
    );

    const basePrompt = profile.isSuper
      ? `${systemPrompt.trim()}\n\n${SUPER_NAKAMA_TOOL_AUTHORING_RULES}\n\n${SUPER_NAKAMA_TEAM_RULES}`
      : systemPrompt;

    const resolvedSystemPrompt = withTurnInstructions(
      basePrompt,
      policy.instructions
    );

    // A cognito session has nothing stored to load. On a model change it is
    // handed the live history instead, so the conversation survives the
    // rebuild that a new provider needs.
    const initialHistory = cognito
      ? (cognitoHistory ?? [])
      : await loadSessionHistory(this.db, sessionId);

    const userTimezone = await this.getUserTimezone();
    const userContext = await this.loadUserContextForUser(orgId, userId);

    const compaction = await compactionLookup;

    const workspaceThinking = this.resolveWorkspaceThinkingDefaults();

    const harness = this.createHarnessForProfile(
      profile,
      selectedModel,
      userId,
      `${orgId}:${sessionId}`,
      undefined,
      {
        ...workspaceThinking,
        effort:
          record.thinkingEffort ??
          profile.thinkingEffort ??
          workspaceThinking.effort,
      },
      sessionId,
      code ?? undefined
    );

    if (withPlatformGroups) {
      tools = [
        ...tools,
        createReadSessionHistoryTool(this.db, orgId, sessionId),
      ];
    }

    const persistAttachment = createAttachmentSaver(this.db, {
      channel,
      ephemeral: Boolean(cognito),
      orgId,
      profileId,
      // No `sessions` row exists for a cognito session, and the column is a
      // foreign key, so it has to be null rather than the session id.
      sessionId: cognito ? null : sessionId,
    });

    const trackEphemeralAttachment = cognito
      ? (attachmentId: string) =>
          this.sessions.trackAttachment(sessionId, attachmentId)
      : undefined;

    const saveAttachment: SaveInlineAttachment = trackEphemeralAttachment
      ? async (input) => {
          const saved = await persistAttachment(input);
          trackEphemeralAttachment(saved.attachmentId);

          return saved;
        }
      : persistAttachment;

    const loadAttachment = createAttachmentLoader(this.db, {
      orgId,
      profileId,
      sessionId,
      isCognitoAttachmentOwned: cognito
        ? (id) => this.sessions.cognitoByAttachment(id)?.id === sessionId
        : undefined,
    });

    const hasSkillManage = tools.some((tool) => tool.name === "skill_manage");
    const { isPrivate } = await this.sessionHistoryPrivacy(record);
    const hasTodoTools = tools.some((tool) => tool.name === "todo_write");

    const toolContext = buildToolExecutionContext({
      agentDepth: policy.agentDepth,
      assertCanStartLlmTurn: this.llmTurnQuotaCheckerFor(orgId),
      // A coding agent's simulator tool runs its builds as jobs of the turn.
      backgroundJobs: (
        backgroundJobs ??
        (codingAgent && tools.length > 0 ? this.backgroundJobs : null)
      )?.access({
        channel,
        orgId,
        profileId,
        projectRoot:
          channel === "code"
            ? (record.codingProjectRoot ?? codingRoot)
            : undefined,
        sessionId,
      }),
      channel,
      // Team members can read a shared chat's history.
      ...this.knowledgeToolContext(orgId, profileId, isPrivate ? userId : null),
      codingWorkspaceRoot: codingRoot,
      forbidArtifactFileWrites: tools.some(
        (tool) => tool.name === SAVE_ARTIFACT_TOOL_NAME
      ),
      forbidMemoryWrites: cognito ? true : undefined,
      // With platform tools off there is no skill_manage, but skill files
      // still go through the write approval, never through file tools.
      forbidProfileSkillMarkdownWrites: hasSkillManage || platformOff,
      isPlatformAdmin: isPlatformAdmin || undefined,
      loadAttachment,
      onSkillCatalogChange: () => {
        this.sessions.invalidateSession(sessionId);
      },
      openTodosReminder: async () => {
        // Without todo_write the model cannot close the todos.
        if (!hasTodoTools) {
          return null;
        }

        const plan = await this.agentTodoState.formatForPrompt(sessionId);

        return plan
          ? `${plan}\n\nYour task plan still has open todos. Continue the work with tools, or set each remaining todo to completed or cancelled with todo_write before you give the final reply.`
          : null;
      },
      orgId,
      orgRole: orgRole ?? undefined,
      profileId,
      recordSessionToolStep: cognito
        ? undefined
        : async (step) => {
            // Every tool run lands in the audit trail, on every channel.
            // Audit failures must never break the chat turn.
            try {
              await this.db.createAuditEvent({
                action: "tool.call",
                actorMode: "agent",
                actorUserId: userId ?? null,
                createdAt: new Date().toISOString(),
                id: `audit_${crypto.randomUUID()}`,
                metadata: { channel, profileId, sessionId },
                orgId,
                outcome: step.outcome === "success" ? "success" : "failure",
                resourceId: step.toolName.slice(0, 128),
                resourceType: "tool",
              });
            } catch (error) {
              console.warn(
                "Audit event for tool call skipped:",
                error instanceof Error ? error.message : error
              );
            }

            // executeToolCall logs a thrown error with its cause.
            if (channel === "web" || channel === "cli") {
              const saved = await this.db.appendSessionStep({
                ...step,
                actor: "agent",
                orgId,
                profileId,
                sessionId,
                toolName: step.toolName.slice(0, 128),
              });

              if (!saved) {
                console.warn(
                  "Session tool step skipped because the session is no longer active."
                );
              }
            }
          },
      recordTurnUsage: this.turnUsageRecorderFor(orgId),
      sessionId,
      trackEphemeralAttachment,
      userId: userId ?? undefined,
    });

    if (profile.acpAgent) {
      // The ACP agent reaches these tools over MCP, in this same chat context.
      setAcpToolAccess(`${orgId}:${sessionId}`, tools, toolContext);
    }

    const epoch = getSessionEpoch(sessionId);

    const session = createAgentChatSession(harness, {
      archiveHistory: async (history) => {
        // A cognito chat is held unwrapped, and a rebuild replaces it.
        if (
          this.sessions.peek(sessionId) !==
          (cognito ? session : persistedSession)
        ) {
          throw new Error("Session changed during compaction. Try again.");
        }

        // A cognito chat keeps nothing on disk.
        if (cognito) {
          return "";
        }

        const recovery = await archiveSessionHistory(
          this.db,
          orgId,
          sessionId,
          history
        );

        // The note names read_session_history, so a chat without it gets none.
        return withPlatformGroups ? recovery : "";
      },
      channel,
      compaction,
      enableToolLoop: true,
      initialHistory,
      // A profile or settings change can drop this chat from the cache first, so
      // a later clear or delete never reaches this object.
      isEnded: async () =>
        cognito
          ? !this.sessions.isCognito(sessionId)
          : getSessionEpoch(sessionId) !== epoch ||
            !(await this.db.getSession(sessionId)),
      // A coding agent plans in its own plan mode: the provider switches it.
      planModeTools: codingAgent ? new Set() : planModeTools,
      preprocessUserContent: async (content) => {
        content = await persistInlineAttachmentsInContent(
          content,
          saveAttachment
        );

        if (!messageContentHasImages(content)) {
          return content;
        }

        const forVision = await rehydrateAttachmentRefsInContent(
          content,
          loadAttachment
        );

        const primarySupportsVision = resolvePrimaryModelVisionSupport(
          this.userConfig,
          selectedModel
        );

        if (primarySupportsVision !== false) {
          return content;
        }

        const visionSelection = resolveVisionProviderSelection(this.userConfig);

        if (!visionSelection) {
          throw new NakamaApiError(VISION_MODEL_REQUIRED_MESSAGE, 400);
        }

        let visionProvider = this.createInstanceClient(
          visionSelection,
          sessionId
        );

        if (!visionProvider) {
          throw new NakamaApiError(VISION_MODEL_REQUIRED_MESSAGE, 400);
        }

        if (this.llmUsageTracker) {
          visionProvider = wrapProviderWithUsageTracking(
            visionProvider,
            this.llmUsageTracker,
            visionSelection.model,
            { orgId, profileId, userId },
            {
              provider: visionSelection.instance.type,
              providerInstance: visionSelection.instance,
            }
          );
        }

        const descriptions = await describeImagesWithVisionModel(
          visionProvider,
          extractImageParts(forVision)
        );

        return replaceImagePartsWithDescriptions(forVision, descriptions);
      },
      rehydrateMessagesForProvider: async (messages, rehydrateOptions) => {
        const rehydrated = await rehydrateAttachmentMessages(
          messages,
          loadAttachment,
          rehydrateOptions
        );

        // Expand /learn only for the provider. History stays raw so skill
        // matching, the web UI, and later turns keep the short command.
        const expanded =
          policy.tools?.skillManage && hasSkillManage
            ? expandLearnInLastUserMessage(rehydrated)
            : rehydrated;

        return withJobsNote(expanded, jobsNote);
      },
      resolvePromptContext: async (context) => {
        jobsNote = backgroundJobs?.note(sessionId) ?? "";
        const parts: string[] = [];

        if (this.skillsService) {
          parts.push(
            await this.skillsService.composePublishedSkillsCatalogForProfile(
              orgId,
              profileId,
              skillUsageContext,
              !cognito
            )
          );
        }

        parts.push(
          await composeKnowledgeBaseCatalog(
            orgId,
            profileId,
            await this.profileService.listPublishedKnowledgeBaseDocuments(orgId)
          )
        );

        // Plan mode cannot work on the todos, so it does not push them.
        const todoContext =
          hasTodoTools && !context?.planMode
            ? await this.agentTodoState.formatForPrompt(sessionId)
            : "";

        if (todoContext.trim()) {
          parts.push(todoContext.trim());
        }

        if (planModeTools) {
          const plan = await this.agentPlanState.get(sessionId);

          if (plan) {
            parts.push(
              `The plan for this chat (plan.md). The user can edit it, so this copy is the current one:\n\n${plan}`
            );
          }

          if (context?.planMode) {
            parts.push(PLAN_MODE_CONTEXT);
          }
        }

        // Channels send questionnaire answers as text; tell the model this
        // turn continues the task, so it does not end without a reply.
        if (findAgentQuestionnaireAnswers(context?.userMessage ?? "")) {
          parts.push(QUESTIONNAIRE_ANSWERS_CONTEXT);
        }

        if (this.composioService && userId) {
          const composioContext =
            await this.composioService.formatProfileConnectionsContext(
              orgId,
              userId,
              profileId
            );

          if (composioContext.trim()) {
            parts.push(composioContext.trim());
          }
        }

        const imageMentionContext = formatImageMentionContext(
          context?.userMessage ?? "",
          tools.map((tool) => tool.name)
        );

        if (imageMentionContext) {
          parts.push(imageMentionContext);
        }

        const explicitSkill =
          this.skillsService && context?.userMessage?.trim()
            ? await this.skillsService.findExplicitSkillForMessage(
                orgId,
                profileId,
                context.userMessage,
                !cognito
              )
            : null;

        if (explicitSkill) {
          parts.push(composeLoadedSkillPrompt(explicitSkill));

          const hostContext = await this.formatSkillHostContext(
            profile,
            explicitSkill.name
          );

          if (hostContext) {
            parts.push(hostContext);
          }
        } else if (this.skillsService) {
          // Without this the request is dropped silently and the agent answers
          // as if the skill ran. Only a message that starts with `/skill` is a
          // command: "use skill based routing" is prose, not a skill named
          // "based".
          const message = context?.userMessage?.trim() ?? "";

          const requestedSkill = /^\/skill\s/i.test(message)
            ? extractExplicitSkillName(message)
            : null;

          if (requestedSkill) {
            // An assigned skill can still fail to load (turned off, or its
            // files are gone), and "add it" is the wrong advice for that.
            const assigned = (
              await this.skillsService.listSkillSummariesForProfile(
                orgId,
                profileId
              )
            ).some((skill) => skill.name === requestedSkill);

            parts.push(
              assigned
                ? `The user asked for the skill "${requestedSkill}". It is assigned to this agent, but it did not load. Say so first, and tell the user an admin can check it in Agent → Skills. Then answer without it.`
                : `The user asked for the skill "${requestedSkill}", but it is not assigned to this agent, so it is not loaded. Say so first, and tell the user an admin can add it in Agent → Skills → Add skill. Then answer without it.`
            );
          }
        }

        return parts.join("\n\n");
      },
      soul: soulActive,
      systemPrompt: resolvedSystemPrompt,
      toolContext,
      tools,
      userContext,
      userTimezone,
    });

    if (cognito) {
      // Deliberately unwrapped: wrapPersistedSession is what writes every turn
      // into session_messages.
      return session;
    }

    const persistedSession = wrapPersistedSession(sessionId, session, this.db, {
      onBeginTurn: (id) => {
        this.superNakamaSessionState.beginTurn(id);

        if (channel !== "code" || profile.acpAgent) {
          void this.agentQuestionnaireState.clear(id);
        }
      },
    });

    return persistedSession;
  }

  /** Live host facts that the create-profile skill needs. */
  private async formatSkillHostContext(
    profile: StoredProfileRecord,
    skillName: string
  ): Promise<string> {
    return profile.orgId && profile.isSuper && skillName === "create-profile"
      ? await this.formatProfileAuthoringToolContext(profile.orgId)
      : "";
  }

  private async formatProfileAuthoringToolContext(
    orgId: string
  ): Promise<string> {
    const { tools } = await this.profileService.listTools(orgId);

    const lines = tools
      .slice()
      .sort((left, right) => left.name.localeCompare(right.name))
      .map((tool) => {
        const source =
          tool.handlerType === "builtin"
            ? "builtin"
            : tool.handlerType === "plugin"
              ? "plugin"
              : "custom";

        return `- ${tool.name} (${source}, id: ${tool.id}) - ${tool.description}`;
      });

    if (lines.length === 0) {
      return "";
    }

    return [
      "# Available Tools for Profile Creation",
      "Use this current tool inventory to choose a small, relevant starter tool set. Do not assign every tool by default.",
      ...lines,
    ].join("\n");
  }

  private async resolveProfileSystemPrompt(
    orgId: string,
    profileId: string,
    profilePrompt: string,
    orgRole?: OrgRole | null,
    usageContext?: import("./skills-service").SkillUsageRecordingContext,
    recordSkillUsage = true,
    includeKnowledgeCatalog = true
  ): Promise<{ systemPrompt: string; soulActive: boolean }> {
    const stack = await this.loadProfileSoul(orgId, profileId);

    const shared = await this.resolveSharedAgentProfile(orgId, profileId);

    if (shared) {
      stack.files = { ...stack.files, ...shared.publishedSoul };
    }

    let systemPrompt = stack
      ? composeSoulSystemPrompt(stack, { profilePrompt })
      : profilePrompt;

    const append = (section: string) => {
      if (section.trim()) {
        systemPrompt = `${systemPrompt.trim()}\n\n${section.trim()}`;
      }
    };

    if (this.skillsService) {
      const skillsCatalog = await this.skillsService.composeCatalogForProfile(
        orgId,
        profileId,
        usageContext,
        recordSkillUsage,
        includeKnowledgeCatalog
      );

      append(skillsCatalog);

      const agentBrowserCapability =
        await this.skillsService.composeAgentBrowserCapabilityForProfile(
          orgId,
          profileId,
          includeKnowledgeCatalog
        );

      append(agentBrowserCapability);
    }

    if (includeKnowledgeCatalog) {
      const kbCatalog = await composeKnowledgeBaseCatalog(
        orgId,
        profileId,
        await this.profileService.listPublishedKnowledgeBaseDocuments(orgId)
      );

      append(kbCatalog);
    }

    const orgMemorySummary = await this.orgMemoryService.getSummary(orgId);
    systemPrompt = appendOrgMemorySection(systemPrompt, orgMemorySummary);

    return {
      soulActive: Boolean(stack),
      systemPrompt,
    };
  }

  /** Without the methods this class wraps, so no caller skips that work. */
  get profiles(): Omit<
    ProfileService,
    | "assignSkill"
    | "createTool"
    | "deleteProfile"
    | "deleteTool"
    | "moveProfile"
    | "setOrgService"
    | "unassignSkill"
    | "updateProfile"
  > {
    return this.profileService;
  }

  get skills(): SkillsService {
    if (!this.skillsService) {
      throw new Error("Skills service is not configured.");
    }

    return this.skillsService;
  }

  private codingAgentPlanMode(
    agent: CodingAgentId,
    sessionId: string
  ): AcpPlanMode {
    return {
      ...CODING_AGENT_PLAN_MODES[agent],
      read: async () => {
        const state = await this.db.getSessionPlanReview(sessionId);

        return {
          approvedPromptId: state?.approvedPromptId ?? null,
          plan: await this.agentPlanState.get(sessionId),
          planMode: state?.mode === "plan",
        };
      },
      save: async (plan) => {
        if ((await this.agentPlanState.write(sessionId, plan)) === null) {
          throw new Error(
            "The plan was not saved: this chat no longer exists."
          );
        }
      },
    };
  }

  private createHarnessForProfile(
    profile: StoredProfileRecord,
    selectedModel: string | null = profile.model,
    userId?: string | null,
    acpSessionKey?: string,
    acpTools?: { context: ToolContext; tools: ToolDefinition[] },
    thinking: ThinkingSettings = this.resolveWorkspaceThinkingDefaults(),
    sessionId?: string,
    codeChat?: CodeChat
  ): AgentDependencies {
    if (profile.acpAgent && profile.orgId) {
      const sessionKey = acpSessionKey ?? `${profile.id}:${randomUUID()}`;

      // A chat registers its tools under its own key later. A one-shot run
      // passes them here: an unregistered key leaves the agent's MCP connect
      // hanging for 30s.
      if (acpTools) {
        setAcpToolAccess(sessionKey, acpTools.tools, acpTools.context);
      }

      // ACP agents run their own model loop, so the profile's LLM provider is unused.
      const provider = createAcpProvider({
        ...acpOptionsForProfile(profile, sessionKey, codeChat),
        plan:
          codeChat?.codingAgent && sessionId
            ? this.codingAgentPlanMode(codeChat.codingAgent, sessionId)
            : undefined,
      });

      return this.createHarness({
        orgId: profile.orgId,
        profileId: profile.id,
        provider,
        thinking,
        userId,
      });
    }

    const resolved = this.selectProvider(selectedModel);

    const provider = resolved
      ? this.createInstanceClient(resolved, sessionId)
      : null;

    const primarySupportsVision = resolvePrimaryModelVisionSupport(
      this.userConfig,
      selectedModel
    );

    return this.createHarness({
      modelId: resolved?.model,
      orgId: profile.orgId,
      profileId: profile.id,
      provider:
        provider && primarySupportsVision === false
          ? wrapProviderForNonVision(provider)
          : provider,
      providerInstance: resolved?.instance,
      thinking,
      userId,
    });
  }

  private normalizeSessionModelOverride(
    model: string | null | undefined
  ): string | null {
    const normalizedModel = model?.trim();

    if (!normalizedModel) {
      return null;
    }

    const resolved = resolveConfiguredModelInstance(
      this.userConfig,
      normalizedModel,
      {
        invalid: "Select a configured model.",
        missingProvider: "The selected model provider is no longer available.",
      }
    );

    if (
      !(resolved && modelExistsOnInstance(resolved.instance, resolved.modelId))
    ) {
      throw new NakamaApiError("Select a configured model.", 400);
    }

    return `${resolved.instance.id}::${resolved.modelId}`;
  }

  private async resolvePlaygroundProfileId(
    orgId: string,
    toolId: string
  ): Promise<string> {
    const profiles = await this.db.listProfilesForOrg(orgId);

    for (const profile of profiles) {
      const tools = await this.db.listToolsForProfile(profile.id);

      if (tools.some((tool) => tool.id === toolId)) {
        return profile.id;
      }
    }

    const fallback =
      (await this.db.getDefaultProfileForOrg(orgId)) ?? profiles[0];

    if (!fallback) {
      throw new Error("No profile available for playground execution.");
    }

    return fallback.id;
  }

  private async resolveCompactionConfig(
    profile: StoredProfileRecord,
    selectedModel: string | null = profile.model
  ): Promise<CompactionConfig | undefined> {
    // An ACP agent cannot write the summary that compaction asks a provider for.
    if (profile.acpAgent) {
      return;
    }

    const resolved = this.selectProvider(selectedModel);

    if (!resolved) {
      return;
    }

    const { instance, model } = resolved;

    const compactAtPercent = resolveCompactAtPercent();

    const limits = resolveModelLimits(
      instance.type,
      model,
      instance.customModels
    );

    if (instance.type !== "netra") {
      return { ...limits, compactAtPercent };
    }

    // Netra is not in the static catalog. A limit saved on the model wins,
    // then the one Netra reports, so compaction matches the real window.
    const saved = findCustomModel(instance.customModels, model);

    const reported = await fetchNetraModelLimits(
      readApiKeyForInstance(instance, process.env) ?? "",
      model,
      instance.baseUrl
    );

    return {
      compactAtPercent,
      contextWindow:
        saved?.contextWindow ?? reported.contextWindow ?? limits.contextWindow,
      maxOutputTokens:
        saved?.maxOutputTokens ??
        netraMaxOutputTokens(reported.maxOutputTokens),
    };
  }

  private resolveWorkspaceThinkingDefaults(): ThinkingSettings {
    return {
      effort: this.userConfig?.thinkingEffort ?? DEFAULT_THINKING_EFFORT,
      enabled: this.userConfig?.thinkingEnabled ?? DEFAULT_THINKING_ENABLED,
    };
  }
}

/** The key saved on the provider, or the one its environment variable holds. */
function savedOrEnvKey(instance: ProviderInstance): string {
  return readApiKeyForInstance(instance, process.env)?.trim() ?? "";
}

const fetchNetraEntries = (baseUrl: string, apiKey: string) =>
  fetchNetraModels(apiKey, baseUrl);

/** The picker's models for a provider that is not saved yet. */
function probeModels(
  type: ProviderInstance["type"],
  label: string,
  customModels: CustomModelEntry[],
  rest: Pick<ProviderInstance, "apiKey" | "baseUrl" | "hostMode">
): ModelsResponse["models"] {
  return getModelsForProviderInstance({
    ...rest,
    createdAt: new Date(0).toISOString(),
    customModels,
    id: "discover",
    label,
    type,
  });
}

function discoveredModels(
  provider: ProviderInstance["type"],
  customModels: CustomModelEntry[] | undefined,
  models: ModelsResponse["models"],
  rest: Partial<ModelsResponse> = {}
): ModelsResponse {
  return {
    catalog: AVAILABLE_MODELS,
    currentProviderId: null,
    customModels,
    displayName: null,
    models,
    provider,
    providers: [],
    ...rest,
  };
}

const RESUME_AUTOMATION_PROMPT =
  "The server restarted while you were working on this task. Continue from the tool results above and finish it. Do not repeat work that already succeeded.";

const agentJsonValueSchema = z.json();

const agentJsonRecordSchema = z.record(z.string(), agentJsonValueSchema);

type AgentJsonRecord = z.infer<typeof agentJsonRecordSchema>;

interface CodingAgentModelRead {
  acpAgent: CodingAgentProviderSummary["acpAgent"];
  enabledModelIds: string[];
  modelEfforts: Record<string, string>;
  models: CodingAgentProviderSummary["models"];
}

interface RecentCodingAgentRead {
  doneAt: number | null;
  /** Answers first, see `readAcpAgentModels`. The full read after it is done. */
  listed: Promise<CodingAgentModelRead>;
  /** The same as `listed`, or before it. Not yet proof that the agent starts. */
  preview: Promise<CodingAgentModelRead>;
  read: Promise<CodingAgentModelRead>;
}

/** Three agents start at the same time, at up to about 700 MB each. */
const WARM_ALL_AGENTS_MIN_MIB = 8192;

/** One start at a time, while the one before can still read efforts. */
const WARM_ONE_AGENT_MIN_MIB = 4096;

function acpPresetFor(agent: CodingAgentId) {
  return listAcpAgentPresets().find((entry) => entry.id === agent);
}

async function findSavedCodingAgent(agent: CodingAgentId) {
  return (await loadCodingAgentProviders()).find(
    (entry) => entry.agent === agent
  );
}

/**
 * The models turned on in AI providers for a coding agent. One that is not
 * added there has none on. Null for an agent that cannot be added.
 */
async function enabledAgentModelIds(
  acpAgent: AcpProviderOptions["agent"]
): Promise<string[] | null> {
  const preset = listAcpAgentPresets().find((entry) =>
    Bun.deepEquals(entry.agent, acpAgent)
  );

  const agent = CODING_AGENT_IDS.find((id) => id === preset?.id);

  return agent
    ? ((await findSavedCodingAgent(agent))?.enabledModelIds ?? [])
    : null;
}

/**
 * Lists only the enabled models, in that order, as the new session picker
 * does. The current model stays, so a model turned off later still shows.
 */
function limitCodingAgentModels(
  settings: AcpSessionSetting[],
  enabledIds: string[] | null
): AcpSessionSetting[] {
  if (!enabledIds) {
    return settings;
  }

  return settings.map((setting) => {
    if (setting.category !== "model") {
      return setting;
    }

    const byValue = new Map(
      setting.options.map((option) => [option.value, option])
    );

    const enabled = enabledIds.flatMap((id) => byValue.get(id) ?? []);
    const current = byValue.get(setting.currentValue);

    return {
      ...setting,
      options:
        current && !enabledIds.includes(current.value)
          ? [...enabled, current]
          : enabled,
    };
  });
}

/** Refuses a switch to a model that `limitCodingAgentModels` does not list. */
async function requireEnabledAgentModel(
  agentOptions: AcpProviderOptions,
  enabledIds: string[] | null,
  configId: string,
  value: string
): Promise<void> {
  if (!enabledIds || enabledIds.includes(value)) {
    return;
  }

  const model = toAcpSessionSettings(
    await getAcpConfigOptions(agentOptions)
  ).find((setting) => setting.category === "model");

  if (model?.id === configId && model.currentValue !== value) {
    throw new NakamaApiError(
      "This model is not turned on in AI providers.",
      400
    );
  }
}

async function savedCodingAgent(agent: CodingAgentId) {
  const record = await findSavedCodingAgent(agent);

  if (!record) {
    throw new NakamaApiError("Coding agent not found.", 404);
  }

  return record;
}

/** Add reuses a model read this old. The web form keeps its list as long. */
const CODING_AGENT_READ_REUSE_MS = 5 * 60_000;

function requireEnabledModelIds(ids: string[]): string[] {
  if (ids.length === 0) {
    throw new NakamaApiError("Turn on at least one model.", 400);
  }

  return ids;
}

/** The requested ids the agent lists, in request order, each once. */
function orderedCodingAgentModelIds(
  models: CodingAgentProviderSummary["models"],
  requested: string[]
): string[] {
  return [...new Set(requested)].filter((id) =>
    models.some((model) => model.id === id)
  );
}

/** A Code chat's project folder, and the Nakama tools its coding agent gets. */
type CodeChat = {
  codingAgent?: CodingAgentId;
  cwd?: string;
  tools: ToolDefinition[];
};

/** In a Code chat the agent edits files only in the project folder. */
function acpOptionsForProfile(
  profile: StoredProfileRecord,
  sessionKey: string,
  code?: CodeChat
): AcpProviderOptions {
  if (!profile.acpAgent) {
    throw new NakamaApiError("This profile does not use an ACP agent.", 400);
  }

  if (!profile.orgId) {
    throw new NakamaApiError("Profile has no organization.", 400);
  }

  // A Code chat without any tools starts no MCP server.
  const hasTools = !code?.cwd || code.tools.length > 0;
  const inConfig = hasTools && code?.codingAgent === "opencode";

  return {
    agent: profile.acpAgent,
    cwd: code?.cwd ?? getProfileSoulDir(profile.orgId, profile.id),
    ...(inConfig && { env: opencodeMcpEnv(sessionKey) }),
    hostMcpServers: Boolean(code?.codingAgent),
    initialSettings: profile.acpSettings ?? {},
    // Every ACP session gets the Nakama tools, including ones created by a
    // settings call.
    mcpServers: hasTools && !inConfig ? [acpMcpServerFor(sessionKey)] : [],
    sessionKey,
  };
}

/**
 * Code mode shows a coding agent's chat as "Full access". Codex starts in its
 * own sandbox instead, which refuses Git writes and the network.
 */
const CODE_CHAT_AGENT_SETTINGS: Partial<
  Record<CodingAgentId, Record<string, string>>
> = { codex: { mode: "agent-full-access" } };

/**
 * How each agent plans. Claude Code and Codex ask to approve the plan.
 * OpenCode writes it as its reply. Codex's plan setting does not block writes
 * by itself, so its access mode changes too.
 */
const CODING_AGENT_PLAN_MODES: Record<
  CodingAgentId,
  Pick<AcpPlanMode, "planIsReply" | "settings">
> = {
  claude: { planIsReply: false, settings: { mode: "plan" } },
  codex: {
    planIsReply: false,
    settings: { mode: "read-only", collaboration_mode: "plan" },
  },
  opencode: { planIsReply: true, settings: { mode: "plan" } },
};

/** Nakama's own agent is told to number its steps. A coding agent writes a plan its own way. */
function planIsComplete(record: StoredSessionRecord, plan: string | null) {
  return Boolean(
    plan?.trim() && (record.codingAgent || getSessionPlanSteps(plan).length > 0)
  );
}

/**
 * A Code chat runs in its project folder, on its own coding agent or on a
 * Nakama model: never on the profile's ACP agent.
 */
function codeChatProfile(
  profile: StoredProfileRecord,
  record: StoredSessionRecord
) {
  const cwd = record.codingWorkspaceRoot ?? undefined;

  if (!record.codingAgent) {
    return { cwd, profile: { ...profile, acpAgent: null }, tools: [] };
  }

  const { agent, settings } = record.codingAgent;
  const preset = acpPresetFor(agent);

  if (!(cwd && preset && isAcpAgentInstalled(preset.agent))) {
    throw new NakamaApiError(
      `${CODING_AGENT_LABELS[agent]} is not installed on this computer.`,
      409
    );
  }

  return {
    codingAgent: agent,
    cwd,
    profile: {
      ...profile,
      acpAgent: preset.agent,
      acpSettings: { ...CODE_CHAT_AGENT_SETTINGS[agent], ...settings },
    },
    tools: resolveCodingAgentTools(agent, {
      child: sessionKind(record) === "child",
    }),
  };
}

function agentStartError(agent: CodingAgentId, error: Error) {
  return new NakamaApiError(
    `${CODING_AGENT_LABELS[agent]} did not start on this computer: ${error.message}`,
    400
  );
}

/**
 * A private, empty folder: an agent reads project config (such as hooks) from
 * its folder, and anyone on the host can write to the shared tmpdir.
 */
async function readInEmptyFolder<T>(
  agent: CodingAgentId,
  read: (cwd: string) => Promise<T>
): Promise<T> {
  const cwd = await mkdtemp(join(tmpdir(), "nakama-agent-models-"));

  try {
    return await read(cwd);
  } catch (error) {
    throw agentStartError(
      agent,
      error instanceof Error ? error : new Error(String(error))
    );
  } finally {
    // A folder left behind must not fail a read that worked.
    await removeDir(cwd).catch((error: Error) =>
      log("warn", "coding_agent.model_folder_not_removed", {
        agent,
        error: error.message,
      })
    );
  }
}

/** Checks a new Code chat's coding agent and model against AI providers. */
async function codingAgentForNewChat(
  channel: AgentChannel,
  options: CreateSessionOptions | undefined
): Promise<StoredSessionRecord["codingAgent"]> {
  const choice = options?.codingAgent;

  if (!choice) {
    return null;
  }

  if (channel !== "code" || !options.codingWorkspaceRoot || options.model) {
    throw new NakamaApiError(
      "A coding agent runs only in a Code mode project chat.",
      400
    );
  }

  if (!options.isPlatformAdmin) {
    throw new NakamaApiError(
      "Only a platform admin can use coding agents.",
      403
    );
  }

  const provider = await findSavedCodingAgent(choice.agent);

  const model = provider?.enabledModelIds.includes(choice.modelId)
    ? provider.models.find((entry) => entry.id === choice.modelId)
    : undefined;

  if (!(provider && model)) {
    throw new NakamaApiError(
      `${CODING_AGENT_LABELS[choice.agent]} does not have this model turned on.`,
      400
    );
  }

  if (
    choice.effort &&
    !model.efforts.some((entry) => entry.id === choice.effort)
  ) {
    throw new NakamaApiError(`${model.name} does not offer this effort.`, 400);
  }

  const effort = choice.effort ?? provider.modelEfforts[model.id];

  return {
    agent: choice.agent,
    settings: effort
      ? { model: model.id, thought_level: effort }
      : { model: model.id },
  };
}

/**
 * A one-shot run (automation, sub-agent, plugin summary) gets its own ACP
 * agent. Its key is never reused, so the agent is stopped when the run ends
 * instead of idling for ten minutes.
 */
function oneShotAcpKey(profile: StoredProfileRecord): string | undefined {
  return profile.acpAgent ? `${profile.id}:${randomUUID()}` : undefined;
}

function endOneShotAcp(sessionKey: string | undefined): void {
  if (sessionKey) {
    stopAcpSession(sessionKey);
    clearAcpToolAccess(sessionKey);
  }
}

/** Key for the agent that holds a profile's draft settings until its first chat starts. */
function acpDraftKey(orgId: string, profileId: string): string {
  return `${orgId}:draft:${profileId}`;
}

function parseAutomationToolArguments(serialized: string): AgentJsonRecord {
  const parsed: unknown = JSON.parse(serialized);

  return agentJsonRecordSchema.parse(parsed);
}

// The rerun request keeps its socket open, so this is the only deadline.
const REGRESSION_RERUN_TIMEOUT_MS = 10 * 60_000;

/**
 * What a member sees when a started rerun fails. Provider and tool errors can
 * hold keys, hosts or paths, so no error message passes through. A provider's
 * HTTP error is a NakamaApiError too, with the provider's raw body as its text.
 */
function regressionRerunError<ErrorValue>(
  error: ErrorValue,
  signals: { caller?: AbortSignal; timeout: AbortSignal }
): string {
  if (signals.timeout.aborted) {
    return `The rerun timed out after ${REGRESSION_RERUN_TIMEOUT_MS / 60_000} minutes.`;
  }

  if (signals.caller?.aborted) {
    return "The rerun was cancelled.";
  }

  if (error instanceof ProviderStreamInterruptedError) {
    return MODEL_CONNECTION_CLOSED_MESSAGE;
  }

  // Providers map their own 429 to 502, so a 429 is the org's LLM quota.
  if (error instanceof NakamaApiError && error.status === 429) {
    return "The monthly LLM quota is reached.";
  }

  console.error("Regression rerun failed:", error);

  return "The rerun failed. An admin can find the cause in the server log.";
}

/** Rejects when `signal` aborts. The loser of a race may settle unheard. */
function whenAborted(signal: AbortSignal): Promise<never> {
  const aborted = new Promise<never>((_, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
    }

    signal.addEventListener("abort", () => reject(signal.reason), {
      once: true,
    });
  });

  aborted.catch(() => undefined);

  return aborted;
}

function warnStepWrite(error: Error | string): void {
  console.warn(
    "Could not save automation run step:",
    error instanceof Error ? error.message : error
  );
}

function clampSubAgentTimeout(timeoutMs: number | undefined): number {
  if (timeoutMs == null || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return DEFAULT_SUB_AGENT_TIMEOUT_MS;
  }

  return Math.min(Math.floor(timeoutMs), MAX_SUB_AGENT_TIMEOUT_MS);
}

function toSessionSummary(
  session: StoredSessionSummaryRecord,
  userConfig: UserConfig | null
): SessionSummary {
  let instance: ProviderInstance | null | undefined = null;

  if (session.channel === "code" && !session.codingAgent) {
    instance = session.model
      ? findProviderInstance(
          userConfig,
          decodeStoredModelSelection(session.model)?.providerId ?? ""
        )
      : resolveProfileProviderSelection({
          defaultProviderId: userConfig?.defaultProviderId,
          profileModel: session.profileModel,
          providers: userConfig?.providers ?? [],
        })?.instance;
  }

  return {
    active: sessionTurnRegistry.isActive(session.id),
    branchMessageIndex: session.branchMessageIndex,
    // The query returns only the channels it was asked for, all of them valid.
    channel: parseAgentChannel(session.channel) ?? "web",
    codingAgent: session.codingAgent,
    createdAt: session.createdAt,
    id: session.id,
    messageCount: session.messageCount,
    parentSessionId: session.parentSessionId,
    pinned: session.pinned,
    preview: session.preview,
    profileId: session.profileId,
    provider: instance ? { label: instance.label, type: instance.type } : null,
    pullRequestUrl: session.pullRequestUrl,
    sortPosition: session.sortPosition,
    title: session.title,
    updatedAt: session.updatedAt,
    worktree: session.worktree
      ? {
          name: worktreeName(session.worktree.root, session.worktree.project),
          path: session.worktree.root,
        }
      : null,
  };
}

type SessionCursor = Pick<
  StoredSessionSummaryRecord,
  "createdAt" | "id" | "pinned" | "position" | "updatedAt"
>;

/** Opaque to clients: the sort key and place of the last row on a page. */
function encodeSessionCursor(session: SessionCursor): string {
  return Buffer.from(
    JSON.stringify([
      session.pinned,
      session.updatedAt,
      session.createdAt,
      session.id,
      session.position,
    ])
  ).toString("base64url");
}

function decodeSessionCursor(cursor: string): SessionCursor {
  try {
    const parsed = z
      .tuple([
        z.boolean(),
        z.string(),
        z.string(),
        z.string(),
        z.number().int(),
      ])
      .safeParse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")));

    if (parsed.success) {
      const [pinned, updatedAt, createdAt, id, position] = parsed.data;

      return { createdAt, id, pinned, position, updatedAt };
    }
  } catch {
    // Not base64url JSON, so it is not one of ours either.
  }

  throw new NakamaApiError("Invalid cursor.", 400);
}
