import type { RemoteChatSession } from "@nakama/client";
import {
  CHAT_RETRY_PROMPT_UNAVAILABLE_CODE,
  NakamaApiError,
} from "@nakama/core/api-error";
import type {
  AcpAgentConfig,
  AgentChannel,
  AgentQuestionAnswer,
  AgentQuestionnaire,
  AgentTodo,
  ChatContextUsage,
  CodePermissionMode,
  CodingAgentId,
  CodingAgentProviderSummary,
  PermissionDecision,
  PermissionRequest,
  SessionMessagesResponse,
  SessionPlanReview,
  SkillSummary,
  ThinkingEffort,
} from "@nakama/core/contract";
import { isThinkingEffort } from "@nakama/core/thinking-effort";
import { toast } from "@nakama/ui/toast";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type Params,
  useLocation,
  useNavigate,
  useParams,
} from "react-router-dom";
import type { QueuedComposerMessage } from "@/components/chat/ChatMessageQueuePanel";
import { useRunningTurnsStore } from "@/context/running-turns-store";
import { useActiveChatProfile } from "@/context/use-active-chat-profile";
import { useAppContext } from "@/context/use-app-context";
import { useAuth } from "@/context/use-auth";
import { useAcpCommands } from "@/hooks/use-acp-settings";
import {
  buildThinkingSettingsPayload,
  useCodingAgentProvidersQuery,
  useProfileQuery,
  useProfilesQuery,
  useSaveThinkingSettings,
  useThinkingSettings,
} from "@/hooks/use-app-queries";
import {
  useBranchSessionMutation,
  useUpdateSessionMutation,
} from "@/hooks/use-resource-mutations";
import { notifyReplyReady, pageHidesNow } from "@/hooks/use-web-push";
import { acpAgentSettingsKey } from "@/lib/acp-settings";
import type { FileUIPart } from "@/lib/ai-ui-types";
import {
  buildChatBasePath,
  buildChatPath,
  buildNewChatPath,
  type ChatListItem,
  cacheChat,
  chatComposerDraftKey,
  chatMessagesToListItems,
  clearFailedChatTurn,
  consumeStoredChatDraft,
  type FailedChatTurn,
  forgetChat,
  isEditableUserMessage,
  isReadOnlySessionChannel,
  parseChatRouteParams,
  readCachedChat,
  readComposerDraft,
  readFailedChatTurn,
  readInitialDraftChatProfileId,
  readLastChatModel,
  readRequestedDraftFromNewChatSearch,
  readRequestedDraftKeyFromNewChatSearch,
  readRequestedProfileFromNewChatSearch,
  sessionStorageKey,
  storeComposerDraft,
  storeFailedChatTurn,
  writeLastChatModel,
} from "@/lib/chat-history";
import {
  filePartsToDisplayDocuments,
  filePartsToDocumentAttachments,
  filePartsToImageAttachments,
  stripImageDescriptionsFromDisplayText,
} from "@/lib/chat-images";
import {
  appendOutgoingMessages,
  appendStreamingAssistantMessage,
  buildStreamHandlers,
  deriveChatStatus,
  finalizeStreamingMessages,
  isAbortError,
  pendingTaskMessages,
} from "@/lib/chat-stream";
import {
  closeBackgroundStream,
  createReplyStream,
  forgetBackgroundStream,
  isActiveTurnConflictError,
  keepBackgroundStream,
  type ReplyStream,
  reconnectActiveSessionStream,
  seedStreamingStateForActiveTurn,
  settleWatchedTurn,
  watchTurn,
} from "@/lib/chat-stream-resume";
import { client, formatError } from "@/lib/client";
import { createClientId } from "@/lib/client-id";
import {
  peekCodeTask,
  takeCodeBrowserPreview,
  takeCodeFiles,
  takeCodeTask,
} from "@/lib/code-mode";
import {
  decodeModelSelection,
  knownModelSelection,
  resolveModelVisionSupport,
} from "@/lib/models";
import { invalidateQueries } from "@/lib/query-client";
import { queryKeys } from "@/lib/query-keys";
import {
  buildAutoEnableThinkingPayload,
  shouldAutoEnableThinking,
  shouldShowThinkingEffort,
} from "@/lib/thinking-settings";
import {
  appendFailedTurnIfNeeded,
  editedPromptText,
  failedPromptFiles,
  findFailedRetryPrompt,
  findRetryPrompt,
  markStreamingTurnFailed,
  messagesWithoutFailedTurn,
  nextSuccessfulTurnAt,
  planPromptBranch,
  promptHasReply,
  releaseChatStream,
} from "@/pages/chat/chat-page.shared";
import { useChatComposerControls } from "@/pages/chat/use-chat-composer-controls";
import { jobsSessionId, useChatJobs } from "@/pages/chat/use-chat-jobs";

interface SendMessageOptions {
  approvePlanRevision?: number;
  codeBrowserPreview?: string;
  initialMessages?: ChatListItem[];
  /** The model just saved for this send, before the page shows it. */
  model?: string;
  /** Runs the message as a plan turn, and turns plan mode on for the chat. */
  planMode?: boolean;
  promptId?: string;
  questionnaireAnswers?: AgentQuestionAnswer[];
  reuseSavedPrompt?: boolean;
  sessionOverride?: RemoteChatSession;
}

/**
 * Where the chat's turn is. `busy`, `canStop` and `turnStartedAt` all come
 * from this one value, so a reset can not leave one of them behind.
 */
type ChatTurn =
  // No turn is running.
  | { kind: "idle" }
  // `resumeSession` is fetching the chat. New sends queue.
  | { kind: "loading" }
  // A send started, but its stream is not open yet. New sends queue.
  | { kind: "sending"; startedAt: string }
  // The send stream is open: Stop is allowed. New sends queue.
  | { kind: "streaming"; startedAt: string }
  // `resumeSession` found a running turn and reattached to its stream: Stop
  // is allowed. New sends queue.
  | { kind: "reconnecting"; startedAt: string };

const IDLE_TURN: ChatTurn = { kind: "idle" };

/** How long the page waits for the server to end a stopped turn. */
const STOPPED_TURN_WAIT_MS = 10_000;

const STOPPED_TURN_POLL_MS = 250;

let pageLeaving = false;

/** Chats whose turn uses a browser preview, which closes when the turn ends. */
const previewSessions = new Set<string>();

if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", () => {
    pageLeaving = true;
  });
  window.addEventListener("pageshow", () => {
    pageLeaving = false;
  });
}

interface QueuedSend {
  files: FileUIPart[];
  id: string;
  options: SendMessageOptions;
  text: string;
}

/**
 * Where a chat reads its route and active profile. The page uses the browser
 * URL and the shared profile store; the `/btw` side chat swaps in its own, so
 * it can run next to the page without moving it.
 */
export interface ChatHost {
  /** Start in cognito: not saved, not in History, not in the URL. */
  cognito: boolean;
  /** Draft key slot for a chat with no session, so two drafts do not mix. */
  draftSessionId: string | null;
  location: { pathname: string; search: string };
  navigate: (to: string, options?: { replace?: boolean }) => void;
  params: Readonly<Params>;
  profile: ReturnType<typeof useActiveChatProfile>;
}

export const ChatHostContext = createContext<ChatHost | null>(null);

function useChatHost(): ChatHost {
  const override = useContext(ChatHostContext);
  const params = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const profile = useActiveChatProfile();

  return (
    override ?? {
      cognito: false,
      draftSessionId: null,
      location,
      navigate,
      params,
      profile,
    }
  );
}

function useChatComposerDraft({
  userId,
  orgId,
  profileId,
  routeSession,
  search,
  draftSessionId,
}: {
  userId?: string;
  orgId?: string;
  profileId: string;
  routeSession: ReturnType<typeof parseChatRouteParams>;
  search: string;
  draftSessionId: string | null;
}) {
  const composerDraftKey = chatComposerDraftKey(
    userId,
    orgId,
    readRequestedProfileFromNewChatSearch(search) ??
      routeSession?.profileId ??
      profileId,
    routeSession?.sessionId ?? draftSessionId
  );

  const [composerEntry, setComposerEntry] = useState<{
    initialInput: string;
    placeholder?: string;
    revision: number;
    scopeKey: string | null;
  }>(() => ({
    initialInput: readComposerDraft(composerDraftKey),
    revision: 0,
    scopeKey: composerDraftKey,
  }));

  if (composerEntry.scopeKey !== composerDraftKey) {
    setComposerEntry({
      initialInput: readComposerDraft(composerDraftKey),
      revision: 0,
      scopeKey: composerDraftKey,
    });
  }

  return { composerDraftKey, composerEntry, setComposerEntry };
}

const AUTOMATION_COMPOSER_PLACEHOLDER =
  "Describe what to automate and when, e.g. every weekday at 9am, summarize new support emails.";

/**
 * The profile list has no other way to learn about an agent made in a turn,
 * and the new agent's "Start conversation" link needs it in the list.
 */
/** When the running turn started, or null when it is idle. */
function turnStart(turn: ChatTurn) {
  return "startedAt" in turn ? turn.startedAt : null;
}

function refreshProfilesAfterCreate(queryClient: QueryClient, tool: string) {
  if (tool === "create_profile") {
    void invalidateQueries(queryClient, queryKeys.profiles.all);
  }
}

const NO_SKILLS: SkillSummary[] = [];

/** A coding agent runs its own slash commands, not the profile's skills. */
function useSlashSources(
  codingAgent: CodingAgentId | null,
  session: { id: string } | null,
  profile: { skills: SkillSummary[] } | null | undefined
) {
  const agentCommands = useAcpCommands(
    codingAgent ? (session?.id ?? null) : null
  );

  return {
    agentCommands,
    availableSkills: codingAgent ? NO_SKILLS : (profile?.skills ?? NO_SKILLS),
  };
}

/** A Code chat never runs on the profile's agent, only on its own. */
function chatAcpAgent(
  channel: AgentChannel,
  codingAgent: CodingAgentId | null,
  providers: CodingAgentProviderSummary[] | undefined,
  profileAgent: AcpAgentConfig | null | undefined
) {
  if (channel !== "code") {
    return {
      agent: profileAgent,
      configured: true,
      enabled: Boolean(profileAgent),
    };
  }

  const agent = providers?.find(
    (provider) => provider.agent === codingAgent
  )?.acpAgent;

  // The server no longer lists the chat's agent: it cannot answer. Unknown
  // while the list loads.
  return {
    agent,
    configured: providers ? Boolean(agent) : undefined,
    enabled: Boolean(codingAgent),
  };
}

/** What the user can do about the calls of a Code chat in Ask mode. */
function usePermissionActions({
  activeSessionIdRef,
  busy,
  permissionMode,
  permissionRequest,
  readOnly,
  sendMessage,
  session,
  setError,
  setPermissionMode,
}: {
  activeSessionIdRef: RefObject<string | null>;
  busy: boolean;
  permissionMode: CodePermissionMode | undefined;
  permissionRequest: PermissionRequest | null;
  readOnly: boolean;
  sendMessage: (text: string, files: FileUIPart[]) => Promise<void>;
  session: RemoteChatSession | null;
  setError: (error: string | null) => void;
  setPermissionMode: (mode: CodePermissionMode | undefined) => void;
}) {
  /** False when the answer did not reach the call; the error is shown. */
  const answerPermission = useCallback(
    async (decision: PermissionDecision, message?: string) => {
      if (!(session && permissionRequest)) {
        return false;
      }

      try {
        await client.answerPermission(session.id, {
          decision,
          message,
          requestId: permissionRequest.id,
        });

        return true;
      } catch (err) {
        if (activeSessionIdRef.current === session.id) {
          setError(formatError(err));
        }

        return false;
      }
    },
    [activeSessionIdRef, permissionRequest, session, setError]
  );

  /**
   * Text typed at a waiting call is the user's answer to it. When that does
   * not arrive, it goes out as a message, so it is not lost.
   */
  const submitComposer = useCallback(
    async (text: string, files: FileUIPart[]) => {
      if (
        busy &&
        permissionRequest &&
        text &&
        files.length === 0 &&
        (await answerPermission("deny", text))
      ) {
        return;
      }

      await sendMessage(text, files);
    },
    [answerPermission, busy, permissionRequest, sendMessage]
  );

  const changePermissionMode = useCallback(
    async (mode: CodePermissionMode) => {
      if (!session || readOnly) {
        return;
      }

      setPermissionMode(mode);

      try {
        await client.updateSession(session.id, { permissionMode: mode });
      } catch (err) {
        if (activeSessionIdRef.current === session.id) {
          setPermissionMode(permissionMode);
          setError(formatError(err));
        }
      }
    },
    [
      activeSessionIdRef,
      permissionMode,
      readOnly,
      session,
      setError,
      setPermissionMode,
    ]
  );

  return {
    answerPermission,
    permission: {
      canAsk: Boolean(permissionMode) && !readOnly,
      mode: permissionMode ?? "full",
      onChange: changePermissionMode,
    },
    // A stopped turn can end before the server says the wait is over.
    permissionRequest: busy && !readOnly ? permissionRequest : null,
    submitComposer,
  };
}

function newDraftChat() {
  return { key: createClientId(), sessionId: null };
}

/**
 * What the page shows. Until the send adds it, the first task of a new code
 * chat shows as sent: the chat has to load first, and must not look empty.
 */
function useShownTurn({
  busy,
  messages,
  readOnly,
  sessionId,
  showThinking,
  turn,
}: {
  busy: boolean;
  messages: ChatListItem[];
  readOnly: boolean;
  sessionId: string | undefined;
  showThinking: boolean;
  turn: ChatTurn;
}) {
  const waiting =
    messages.length === 0 &&
    !readOnly &&
    (turn.kind === "idle" || turn.kind === "loading");

  const queued = waiting && sessionId ? peekCodeTask(sessionId) : null;
  const task = queued?.task;
  const files = queued?.files;

  const opening = useMemo(
    () =>
      task === undefined || files === undefined
        ? null
        : {
            messages: pendingTaskMessages(task, files, showThinking),
            startedAt: new Date().toISOString(),
          },
    [files, showThinking, task]
  );

  return {
    isEmptyState: messages.length === 0 && !busy && !opening,
    messages: opening?.messages ?? messages,
    openingSessionId: opening ? sessionId : undefined,
    turnStartedAt: opening?.startedAt ?? turnStart(turn),
  };
}

/** Changes when another chat opens, not when a new chat gets its session. */
function resolveConversationKey(
  session: RemoteChatSession | null,
  draftChat: { key: string; sessionId: string | null },
  openingSessionId: string | undefined
): string {
  if (session && session.id !== draftChat.sessionId) {
    return session.id;
  }

  return session ? draftChat.key : (openingSessionId ?? draftChat.key);
}

export function useChatPage() {
  const queryClient = useQueryClient();
  const host = useChatHost();
  const { location, navigate, params } = host;

  const searchParams = useMemo(
    () => new URLSearchParams(location.search),
    [location.search]
  );

  const routeSession = useMemo(() => parseChatRouteParams(params), [params]);
  const { health, models } = useAppContext();
  const { user, activeOrg, isLoading: authLoading } = useAuth();
  const canManageInstallSettings = user?.isPlatformAdmin === true;

  const {
    orgId: storeOrgId,
    profileId: storeProfileId,
    setProfileId,
    syncForOrg,
  } = host.profile;

  const profilesQuery = useProfilesQuery(activeOrg?.id ?? null);

  const profiles = useMemo(
    () => profilesQuery.data ?? [],
    [profilesQuery.data]
  );

  const profileId = readInitialDraftChatProfileId({
    currentOrgId: storeOrgId,
    currentProfileId: storeProfileId,
    orgId: activeOrg?.id,
    routeProfileId: routeSession?.profileId,
    search: location.search,
  });

  const [session, setSession] = useState<RemoteChatSession | null>(null);
  const [cognito, setCognito] = useState(host.cognito);
  const [sessionModel, setSessionModel] = useState<string | null>(null);

  // Null follows the install effort. A member's pick for this chat only.
  const [sessionThinkingEffort, setSessionThinkingEffort] =
    useState<ThinkingEffort | null>(null);

  const [sessionChannel, setSessionChannel] = useState<AgentChannel>("web");

  // A Code chat on a coding agent takes its model list from the agent.
  const [sessionCodingAgent, setSessionCodingAgent] =
    useState<CodingAgentId | null>(null);

  const [codeBrowserSessionId, setCodeBrowserSessionId] = useState<string>();
  const [codeBrowserError, setCodeBrowserError] = useState("");
  const [codeBrowserUrl, setCodeBrowserUrl] = useState("");
  const [messages, setMessages] = useState<ChatListItem[]>([]);
  const [agentTodos, setAgentTodos] = useState<AgentTodo[]>([]);

  const [agentQuestionnaire, setAgentQuestionnaire] =
    useState<AgentQuestionnaire | null>(null);

  const [agentPlan, setAgentPlan] = useState<string | null>(null);
  const [planReview, applyPlanReview] = useState<SessionPlanReview>();

  // The tool call the running turn waits for the user on.
  const [permissionRequest, setPermissionRequest] =
    useState<PermissionRequest | null>(null);

  // Undefined for a chat without the setting: only native Code chats have it.
  const [permissionMode, setPermissionMode] = useState<CodePermissionMode>();

  // Bumped by each plan_updated event, so only a written plan opens the panel.
  const [agentPlanWrites, setAgentPlanWrites] = useState(0);

  const onAgentPlanWritten = useCallback((plan: string) => {
    setAgentPlan(plan);
    setAgentPlanWrites((count) => count + 1);
  }, []);

  const [contextUsage, setContextUsage] = useState<ChatContextUsage | null>(
    null
  );

  const [turn, setTurnState] = useState<ChatTurn>(IDLE_TURN);
  const busy = turn.kind !== "idle";
  const canStop = turn.kind === "streaming" || turn.kind === "reconnecting";

  const [lastSuccessfulTurnAt, setLastSuccessfulTurnAt] = useState<
    number | null
  >(null);

  const [branchingMessageId, setBranchingMessageId] = useState<string | null>(
    null
  );

  const [error, setError] = useState<string | null>(null);

  // The new chat on the page, and the session its first send made.
  const [draftChat, setDraftChat] = useState<{
    key: string;
    sessionId: string | null;
  }>(newDraftChat);

  const { composerDraftKey, composerEntry, setComposerEntry } =
    useChatComposerDraft({
      draftSessionId: host.draftSessionId,
      orgId: activeOrg?.id,
      profileId,
      routeSession,
      search: location.search,
      userId: user?.id,
    });

  const [queuedMessages, setQueuedMessages] = useState<QueuedComposerMessage[]>(
    []
  );

  const streamAbortRef = useRef<AbortController | null>(null);
  // Set while a send stream is running: calling it stops the stream writing
  // into the page without touching the request that keeps the turn alive.
  const detachStreamRef = useRef<(() => void) | null>(null);
  const messageQueueRef = useRef<QueuedSend[]>([]);
  // Mirrors `turn` for code that must read it before the next render, such
  // as `sendMessage` deciding to queue. Write it only through `setTurn`.
  const turnRef = useRef<ChatTurn>(IDLE_TURN);
  const sendRevisionRef = useRef(0);
  // Set when `resumeSession` loaded a chat, so messages queued during the
  // load are sent to that chat once the load ends.
  const drainAfterLoadRef = useRef(false);
  const skipNextProfileSessionRef = useRef(false);

  const pendingSendRef = useRef<{ profileId: string; text: string } | null>(
    null
  );

  // The new-chat link that already queued its send; StrictMode reruns effects.
  const queuedSendSearchRef = useRef<string | null>(null);

  const loadedRouteRef = useRef<string | null>(null);
  const profileIdRef = useRef(profileId);
  const activeSessionIdRef = useRef<string | null>(session?.id ?? null);
  // Read inside sendMessage, which is memoised on other deps.
  const cognitoRef = useRef(cognito);
  const sessionLoadRef = useRef(0);
  const sessionOrgRef = useRef<string | null | undefined>(undefined);
  const orgRouteResetRef = useRef(false);
  // Outlives the composer's own remount when the first send in a new chat
  // swaps `session` from null to a real id (see PromptInputProvider's key).
  const promptHistoryRef = useRef<string[]>([]);

  const setTurn = useCallback((next: ChatTurn) => {
    turnRef.current = next;
    setTurnState(next);
  }, []);

  /** End the turn on this page: no stream, no queue, nothing running. */
  const resetTurn = useCallback(() => {
    streamAbortRef.current = null;
    detachStreamRef.current = null;
    messageQueueRef.current = [];
    drainAfterLoadRef.current = false;
    setBranchingMessageId(null);
    setQueuedMessages([]);
    setPermissionRequest(null);
    setTurn(IDLE_TURN);
  }, [setTurn]);

  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  /**
   * Load a stopped turn again from the server.
   *
   * The server saves a stopped turn a moment after Stop, and only the saved
   * rows have a history index. Edit, Try again and Branch need that index.
   */
  const reloadStoppedTurn = useCallback(
    async (sessionId: string) => {
      const stillShown = () =>
        mountedRef.current &&
        activeSessionIdRef.current === sessionId &&
        turnRef.current.kind === "idle";

      const deadline = Date.now() + STOPPED_TURN_WAIT_MS;

      try {
        while ((await client.getSessionStatus(sessionId)).active) {
          // The stop did not end the turn in time, or the page moved on.
          if (Date.now() >= deadline || !stillShown()) {
            return;
          }

          await new Promise((resolve) =>
            setTimeout(resolve, STOPPED_TURN_POLL_MS)
          );
        }

        // The page went idle at Stop, before the server measured the turn.
        void invalidateQueries(
          queryClient,
          queryKeys.codeSessionChanges(sessionId)
        );

        if (!stillShown()) {
          return;
        }

        const stored = await client.getSessionMessages(sessionId);

        if (!stillShown()) {
          return;
        }

        setMessages(
          chatMessagesToListItems(stored.messages, stored.messageMeta)
        );
        setAgentTodos(stored.todos);
        setAgentQuestionnaire(stored.questionnaire);
        setAgentPlan(stored.plan ?? null);
        applyPlanReview(stored.planReview);
        setPermissionMode(stored.permissionMode);
        setContextUsage(stored.contextUsage ?? null);
      } catch (err) {
        if (stillShown()) {
          setError(
            `The stopped reply could not be loaded: ${formatError(err)}`
          );
        }
      }
    },
    [queryClient]
  );

  /**
   * Hand the current stream back before the page moves to another chat.
   *
   * A send stream is detached rather than aborted: the chat keeps running in
   * the background and is picked up again by the reconnect in `resumeSession`.
   * Everything the turn owned on the page (busy flags, the queue) is released
   * here, because the next chat needs a clean composer. The server keeps a
   * browser's turn running even when the page goes away; only Stop
   * (`stopSessionTurn`) ends it.
   */
  const releaseActiveStream = useCallback(() => {
    const released = releaseChatStream({
      abort: streamAbortRef.current,
      detach: detachStreamRef.current,
    });

    streamAbortRef.current = null;
    detachStreamRef.current = null;

    if (released !== "idle") {
      resetTurn();
    }
  }, [resetTurn]);

  useEffect(() => {
    cognitoRef.current = cognito;
  }, [cognito]);

  useEffect(
    () => () => {
      sessionLoadRef.current += 1;
      loadedRouteRef.current = null;
      releaseActiveStream();
    },
    [releaseActiveStream]
  );

  useEffect(() => {
    profileIdRef.current = profileId;
  }, [profileId]);

  const syncChatUrl = useCallback(
    (nextProfileId: string, sessionId: string) => {
      const routeKey = `${nextProfileId}:${sessionId}`;
      const targetPath = buildChatPath(nextProfileId, sessionId);
      loadedRouteRef.current = routeKey;

      if (location.pathname !== targetPath) {
        navigate(targetPath, { replace: true });
      }
    },
    [location.pathname, navigate]
  );

  const chatStatus = useMemo(
    () => deriveChatStatus(busy, error, messages),
    [busy, error, messages]
  );

  const branchSessionMutation = useBranchSessionMutation();
  const updateSessionMutation = useUpdateSessionMutation();

  const { data: thinkingSettings, isLoading: thinkingSettingsLoading } =
    useThinkingSettings();

  const saveThinkingSettingsMutation = useSaveThinkingSettings();
  const thinkingAutoEnableRef = useRef(false);
  const activeProfileQuery = useProfileQuery(profileId || null);

  const activeProfile = useMemo(
    () => profiles.find((profile) => profile.id === profileId),
    [profiles, profileId]
  );

  // Read when a turn ends, which can be after the user opened another chat.
  const profilesRef = useRef(profiles);

  useEffect(() => {
    profilesRef.current = profiles;
  }, [profiles]);

  const notifyTurnDone = useCallback(
    (
      turnProfileId: string,
      sessionId: string,
      reply: string,
      hidesAtStart: number
    ) => {
      notifyReplyReady({
        body: reply,
        hidesAtStart,
        onOpen: () => navigate(buildChatPath(turnProfileId, sessionId)),
        tag: `session-${sessionId}`,
        title:
          profilesRef.current.find((profile) => profile.id === turnProfileId)
            ?.name ?? "Nakama",
      });
    },
    [navigate]
  );

  /** A turn is over, on the page or in the background: refresh what it can change. */
  const finishTurn = useCallback(
    (turnProfileId: string, sessionId: string | null) => {
      if (sessionId && previewSessions.delete(sessionId)) {
        void window.nakamaDesktop
          ?.codeBrowser?.("close", sessionId)
          .catch(console.error);
      }

      // Also when the preview did not open: its panel shows the error.
      setCodeBrowserSessionId((id) => (id === sessionId ? undefined : id));

      // The sessions list wants the new title and preview. Code chats have
      // their own list, in the Code mode sidebar. A turn can also start or
      // stop a background job, remove an artifact owned by any profile, and
      // turn the profile's automations on with its first automation.
      void invalidateQueries(
        queryClient,
        queryKeys.sessions(turnProfileId),
        ["codeSessions"],
        ["sessionJobs"],
        ["artifacts"],
        queryKeys.profiles.detail(turnProfileId)
      );
    },
    [queryClient]
  );

  /** A stream closed. Its turn ended, unless the page closed the stream first. */
  const followTurn = useCallback(
    (
      stream: ReplyStream,
      turnProfileId: string,
      sessionId: string,
      sent: Pick<FailedChatTurn, "model" | "planMode" | "promptId" | "text">
    ) => {
      if (stream.followedBy === "reconnect") {
        return;
      }

      if (stream.followedBy === null) {
        finishTurn(turnProfileId, sessionId);

        return;
      }

      void watchTurn(sessionId, ({ failure }) => {
        if (failure && (sent.text.trim() || sent.promptId)) {
          storeFailedChatTurn(sessionId, {
            ...sent,
            code: failure.code,
            error: failure.error,
            failedOnServer: true,
          });
        }

        finishTurn(turnProfileId, sessionId);
      });
    },
    [finishTurn]
  );

  const { agentCommands, availableSkills } = useSlashSources(
    sessionCodingAgent,
    session,
    activeProfileQuery.data
  );

  const readOnlySession = isReadOnlySessionChannel(sessionChannel);

  const { data: codingAgentProviders } = useCodingAgentProvidersQuery({
    enabled: Boolean(sessionCodingAgent),
  });

  const chatAcp = chatAcpAgent(
    sessionChannel,
    sessionCodingAgent,
    codingAgentProviders?.providers,
    activeProfile?.acpAgent
  );

  // An ACP profile picks its model and effort from the agent. The composer
  // controls hook chooses the agent's lists or the workspace's.
  const composer = useChatComposerControls({
    acpAgentKey: acpAgentSettingsKey(chatAcp.agent),
    acpEnabled: chatAcp.enabled,
    busy,
    currentProviderId: models?.currentProviderId,
    models: models?.models,
    profileId: profileId || null,
    profileModel: activeProfile?.model,
    profileThinkingEffort: activeProfile?.thinkingEffort,
    readOnlySession,
    saveThinkingPending: saveThinkingSettingsMutation.isPending,
    sessionId: session?.id ?? null,
    sessionModel,
    sessionThinkingEffort,
    thinkingSettingsEffort: thinkingSettings?.effort,
    thinkingSettingsLoading,
  });

  const {
    acpEnabled: acpProfile,
    activeModelSupportsThinking,
    currentModelSelection,
    providerModelGroups,
    savedThinkingEffort,
    thinkingEffort,
    thinkingEffortDisabled,
    thinkingEffortOptions,
    thinkingEffortVisible,
  } = composer;

  // Workspace health only reports native providers. ACP supplies its own models.
  const providerConfigured = acpProfile
    ? chatAcp.configured
    : health?.providerConfigured;

  const showOfflineHint = providerConfigured === false;

  // A saved pick can name a provider that is gone, and an ACP agent picks its
  // model itself, so a new session asks only for a model the workspace has.
  const newSessionModel = acpProfile
    ? null
    : knownModelSelection(sessionModel, providerModelGroups);

  const providerModelGroupsRef = useRef(providerModelGroups);

  useEffect(() => {
    providerModelGroupsRef.current = providerModelGroups;
  }, [providerModelGroups]);

  // A draft chat opens on the model the user picked last, not the profile
  // default. Read through a ref so the draft-entry callbacks stay stable.
  const restoreLastChatModel = useCallback(
    (nextProfileId: string) =>
      knownModelSelection(
        readLastChatModel(nextProfileId),
        providerModelGroupsRef.current
      ),
    []
  );

  const renderModelLabel = useCallback(
    (selection: string | null) => {
      if (!selection) {
        return "Select model";
      }

      const decoded = decodeModelSelection(selection);

      if (!decoded) {
        return selection;
      }

      if (decoded.providerId === "__unknown__") {
        return decoded.modelId;
      }

      const group = providerModelGroups.find(
        (entry) => entry.providerId === decoded.providerId
      );

      return (
        group?.models.find((model) => model.id === decoded.modelId)?.name ??
        decoded.modelId
      );
    },
    [providerModelGroups]
  );

  const activeModelSupportsVision = useMemo(
    () => resolveModelVisionSupport(currentModelSelection, providerModelGroups),
    [currentModelSelection, providerModelGroups]
  );

  const showThinking = shouldShowThinkingEffort(activeModelSupportsThinking);

  /** Gives false when the model was not saved. */
  const handleModelChange = useCallback(
    async (selection: string): Promise<boolean> => {
      if (acpProfile) {
        const acpSessionId = activeSessionIdRef.current;

        try {
          await composer.saveAcpModel(selection);

          return true;
        } catch (err) {
          if (activeSessionIdRef.current === acpSessionId) {
            setError(formatError(err));
          }

          return false;
        }
      }

      if (
        !(profileId && selection) ||
        busy ||
        updateSessionMutation.isPending ||
        readOnlySession
      ) {
        return false;
      }

      const decoded = decodeModelSelection(selection);

      if (!decoded) {
        return false;
      }

      const previousModel = sessionModel;
      const previousStoredModel = readLastChatModel(profileId);
      setSessionModel(selection);
      writeLastChatModel(profileId, selection);

      if (!session) {
        return true;
      }

      const updatedSessionId = session.id;

      try {
        await updateSessionMutation.mutateAsync({
          input: { model: selection },
          profileId,
          sessionId: updatedSessionId,
        });

        return true;
      } catch (err) {
        if (activeSessionIdRef.current === updatedSessionId) {
          setSessionModel(previousModel);
          writeLastChatModel(profileId, previousStoredModel);
          setError(formatError(err));
        }

        return false;
      }
    },
    [
      composer.saveAcpModel,
      acpProfile,
      busy,
      profileId,
      readOnlySession,
      session,
      sessionModel,
      updateSessionMutation,
    ]
  );

  const enterDraftChat = useCallback(
    (nextProfileId: string) => {
      // oxlint-disable react-doctor/no-adjust-state-on-prop-change -- The ?new=1 layout effect calls this for a one-shot "New chat" link, then clears the URL; it is an event, not a prop change.
      sessionLoadRef.current += 1;
      releaseActiveStream();
      resetTurn();

      try {
        localStorage.removeItem(sessionStorageKey(nextProfileId));
      } catch {
        // Starting a new chat must still work when browser storage is disabled.
      }

      skipNextProfileSessionRef.current = true;
      loadedRouteRef.current = null;
      activeSessionIdRef.current = null;
      setSession(null);
      setDraftChat(newDraftChat());
      setSessionModel(restoreLastChatModel(nextProfileId));
      setSessionThinkingEffort(null);
      setSessionChannel("web");
      setSessionCodingAgent(null);
      setMessages([]);
      setError(null);
      setAgentTodos([]);
      setAgentQuestionnaire(null);
      setAgentPlan(null);
      applyPlanReview(undefined);
      setPermissionMode(undefined);
      setContextUsage(null);
      // oxlint-enable react-doctor/no-adjust-state-on-prop-change

      // Session routes remount ChatPage on /chat — pass profile in the query so it survives.
      // The ?new=1 handler then replaces the URL with bare /chat.
      if (location.pathname !== buildChatBasePath()) {
        navigate(buildNewChatPath(nextProfileId), { replace: true });
      }
    },
    [
      location.pathname,
      navigate,
      releaseActiveStream,
      resetTurn,
      restoreLastChatModel,
    ]
  );

  useLayoutEffect(() => {
    if (authLoading) {
      return;
    }

    const nextOrgId = activeOrg?.id ?? null;

    if (sessionOrgRef.current === undefined) {
      sessionOrgRef.current = nextOrgId;

      return;
    }

    if (sessionOrgRef.current === nextOrgId) {
      return;
    }

    sessionOrgRef.current = nextOrgId;
    sessionLoadRef.current += 1;
    loadedRouteRef.current = null;
    orgRouteResetRef.current = Boolean(routeSession);
    releaseActiveStream();
    resetTurn();
    activeSessionIdRef.current = null;
    setSession(null);
    setDraftChat(newDraftChat());
    setMessages([]);
    setAgentTodos([]);
    setAgentQuestionnaire(null);
    setAgentPlan(null);
    applyPlanReview(undefined);
    setPermissionMode(undefined);
    setContextUsage(null);
    setSessionModel(null);
    setSessionThinkingEffort(null);
    setError(null);

    if (routeSession) {
      navigate(buildChatBasePath(), { replace: true });
    }
  }, [
    activeOrg?.id,
    authLoading,
    navigate,
    releaseActiveStream,
    resetTurn,
    routeSession,
  ]);

  const handleThinkingEffortChange = useCallback(
    (effort: string) => {
      if (acpProfile) {
        composer.setAcpEffort(effort);

        return;
      }

      if (!isThinkingEffort(effort)) {
        return;
      }

      if (!profileId || effort === savedThinkingEffort) {
        return;
      }

      if (
        busy ||
        saveThinkingSettingsMutation.isPending ||
        updateSessionMutation.isPending
      ) {
        if (busy) {
          setError("Wait for the current response to finish.");
        }

        return;
      }

      // An admin's pick stays the install default. Everyone else, a chat that
      // already has its own effort, or an agent with its own effort changes
      // only this chat.
      if (
        canManageInstallSettings &&
        sessionThinkingEffort === null &&
        !activeProfile?.thinkingEffort
      ) {
        void saveThinkingSettingsMutation
          .mutateAsync(buildThinkingSettingsPayload(effort))
          .catch((err) => {
            setError(formatError(err));
          });

        return;
      }

      const previousEffort = sessionThinkingEffort;
      setSessionThinkingEffort(effort);

      if (!session) {
        return;
      }

      const updatedSessionId = session.id;
      void updateSessionMutation
        .mutateAsync({
          input: { thinkingEffort: effort },
          profileId,
          sessionId: updatedSessionId,
        })
        .catch((err) => {
          if (activeSessionIdRef.current !== updatedSessionId) {
            return;
          }

          setSessionThinkingEffort(previousEffort);
          setError(formatError(err));
        });
    },
    [
      composer.setAcpEffort,
      acpProfile,
      activeProfile?.thinkingEffort,
      canManageInstallSettings,
      profileId,
      savedThinkingEffort,
      busy,
      saveThinkingSettingsMutation,
      session,
      sessionThinkingEffort,
      updateSessionMutation,
    ]
  );

  useEffect(() => {
    if (
      !(
        canManageInstallSettings &&
        shouldAutoEnableThinking(
          thinkingSettings,
          activeModelSupportsThinking,
          busy,
          thinkingAutoEnableRef.current,
          {
            hasMessages: messages.length > 0,
            hasProfileId: Boolean(profileId),
            hasRouteSession: Boolean(routeSession),
            hasSession: Boolean(session),
          }
        )
      )
    ) {
      return;
    }

    let cancelled = false;
    thinkingAutoEnableRef.current = true;
    const startedProfileId = profileId;

    void saveThinkingSettingsMutation
      .mutateAsync(buildAutoEnableThinkingPayload(thinkingSettings!))
      .then(() => {
        if (cancelled) {
          return;
        }

        if (profileIdRef.current !== startedProfileId) {
          return;
        }

        if (turnRef.current.kind !== "idle" || routeSession) {
          return;
        }

        if (activeModelSupportsThinking !== true) {
          return;
        }

        enterDraftChat(startedProfileId);
      })
      .catch((err) => {
        if (cancelled) {
          return;
        }

        thinkingAutoEnableRef.current = false;
        setError(formatError(err));
      });

    return () => {
      cancelled = true;
    };
  }, [
    thinkingSettings,
    canManageInstallSettings,
    activeModelSupportsThinking,
    busy,
    profileId,
    routeSession,
    session,
    messages.length,
    saveThinkingSettingsMutation,
    enterDraftChat,
  ]);

  const resumeSession = useCallback(
    async (nextProfileId: string, sessionId: string) => {
      const loadId = ++sessionLoadRef.current;
      const isCurrentLoad = () => sessionLoadRef.current === loadId;
      const stream = createReplyStream();
      stream.accept();
      let sent: Parameters<typeof followTurn>[3] | null = null;
      releaseActiveStream();
      resetTurn();
      activeSessionIdRef.current = sessionId;
      setTurn({ kind: "loading" });
      setError(null);

      try {
        localStorage.setItem(sessionStorageKey(nextProfileId), sessionId);
        skipNextProfileSessionRef.current = nextProfileId !== profileId;

        const readListItems = (stored: SessionMessagesResponse) => {
          const items = chatMessagesToListItems(
            stored.messages,
            stored.messageMeta
          );

          // This page stores a failed turn for any chat it can send in, and a
          // retry branch keeps cli or task, so read it whatever the channel.
          const storedFailedTurn = readFailedChatTurn(sessionId);

          return storedFailedTurn
            ? appendFailedTurnIfNeeded(items, storedFailedTurn)
            : items;
        };

        const showStored = (
          stored: SessionMessagesResponse,
          items: ChatListItem[]
        ) => {
          setProfileId(nextProfileId);
          setSessionChannel(stored.channel);
          setSessionCodingAgent(stored.codingAgent ?? null);
          setSession(client.createChatSession(sessionId, stored.channel));
          setSessionModel(stored.model);
          setSessionThinkingEffort(stored.thinkingEffort ?? null);
          setMessages(items);
          setAgentTodos(stored.todos);
          setAgentQuestionnaire(stored.questionnaire);
          setAgentPlan(stored.plan ?? null);
          applyPlanReview(stored.planReview);
          setPermissionMode(stored.permissionMode);
          setContextUsage(stored.contextUsage ?? null);
          syncChatUrl(nextProfileId, sessionId);
        };

        const cacheKey = queryKeys.chatMessages(
          user?.id,
          activeOrg?.id,
          sessionId
        );

        // The turn stays "loading" until the server confirms this copy.
        const cached = readCachedChat(queryClient, cacheKey);
        let listItems = cached ? readListItems(cached) : [];

        if (cached) {
          showStored(cached, listItems);
        }

        const loaded = await client.getSessionMessages(sessionId);

        if (!isCurrentLoad()) {
          return;
        }

        const stored = cacheChat(queryClient, cacheKey, loaded);

        const { channel } = stored;

        // The same messages came back: do not render every one again.
        if (
          stored.messages !== cached?.messages ||
          stored.messageMeta !== cached.messageMeta
        ) {
          listItems = readListItems(stored);
        }

        if (stored !== cached) {
          showStored(stored, listItems);
        }

        setError(null);
        drainAfterLoadRef.current = true;

        // A Code chat can be answering by itself, after a background job ended.
        if (channel === "web" || channel === "code") {
          const status = await client.getSessionStatus(sessionId);

          if (!isCurrentLoad()) {
            return;
          }

          if (settleWatchedTurn(sessionId, status)) {
            // It may have stored a failure, which this copy does not show.
            listItems = readListItems(stored);
            setMessages(listItems);
          }

          if (status.active) {
            // This copy stops in the middle of a turn.
            forgetChat(queryClient, sessionId);
            setTurn({
              kind: "reconnecting",
              startedAt: status.startedAt ?? new Date().toISOString(),
            });
            listItems = seedStreamingStateForActiveTurn(listItems);
            setMessages(listItems);

            // The stream left open when the user last opened another chat.
            closeBackgroundStream(sessionId);
            streamAbortRef.current = stream.abort;

            const lastUser = listItems.findLast((item) => item.role === "user");

            sent = {
              model: stored.model ?? undefined,
              promptId: lastUser?.promptId,
              text: lastUser?.content ?? "",
            };
            // Opening another chat detaches this stream instead of aborting
            // it, so the turn can still announce its reply when it ends.
            let detached = false;
            detachStreamRef.current = () => {
              detached = true;
              keepBackgroundStream(sessionId, stream);
            };

            const whileAttached =
              <TValue>(write: (value: TValue) => void) =>
              (value: TValue) => {
                if (!detached) {
                  write(value);
                }
              };

            const hidesAtStart = pageHidesNow();
            let failedOnServer = false;

            let reconnected: boolean;

            try {
              ({ reconnected } = await reconnectActiveSessionStream({
                handlers: buildStreamHandlers(whileAttached(setMessages), {
                  onContextUsage: whileAttached(setContextUsage),
                  onDone: (reply) =>
                    notifyTurnDone(
                      nextProfileId,
                      sessionId,
                      reply,
                      hidesAtStart
                    ),
                  onError: () => {
                    failedOnServer = true;
                  },
                  onPermissionUpdated: whileAttached(setPermissionRequest),
                  onPlanUpdated: whileAttached(onAgentPlanWritten),
                  onQuestionnaireUpdated: whileAttached(setAgentQuestionnaire),
                  onTodosUpdated: whileAttached(setAgentTodos),
                  onToolEnd: (event) =>
                    refreshProfilesAfterCreate(queryClient, event.tool),
                }),
                messages: listItems,
                sessionId,
                signal: stream.abort.signal,
              }));
            } catch (err) {
              const code = err instanceof NakamaApiError ? err.code : undefined;

              // A 404 is a deleted chat.
              if (
                isAbortError(err) ||
                (err instanceof NakamaApiError && err.status === 404)
              ) {
                throw err;
              }

              // The connection dropped, so the turn can still be running.
              if (!(code || failedOnServer)) {
                if (detached) {
                  stream.followedBy = "watch";
                }

                throw err;
              }

              // A failed turn shows in the failed-turn notice, as a failed
              // send does.
              const error = formatError(err);

              const failure = {
                code,
                error,
                failedOnServer,
                model: sent.model,
              };

              if (sent.text.trim() || sent.promptId) {
                storeFailedChatTurn(sessionId, { ...sent, ...failure });
              }

              if (!detached && isCurrentLoad()) {
                setMessages((current) =>
                  markStreamingTurnFailed(current, failure)
                );
              }

              // The failed turn is on the page. A reload of the history would
              // drop it.
              return;
            }

            // Also for a chat the page left: an older failure is answered now.
            if (reconnected) {
              clearFailedChatTurn(sessionId);
            }

            if (!isCurrentLoad()) {
              return;
            }

            const refreshed = await client.getSessionMessages(sessionId);

            if (!isCurrentLoad()) {
              return;
            }

            let refreshedItems = chatMessagesToListItems(
              refreshed.messages,
              refreshed.messageMeta
            );

            const failedAfterReconnect = readFailedChatTurn(sessionId);

            if (failedAfterReconnect && !reconnected) {
              refreshedItems = appendFailedTurnIfNeeded(
                refreshedItems,
                failedAfterReconnect
              );
            } else if (reconnected) {
              setError(null);
            }

            setMessages(refreshedItems);
            setAgentTodos(refreshed.todos);
            setAgentQuestionnaire(refreshed.questionnaire);
            setAgentPlan(refreshed.plan ?? null);
            applyPlanReview(refreshed.planReview);
            setPermissionMode(refreshed.permissionMode);
            setContextUsage(refreshed.contextUsage ?? null);
            setSessionModel(refreshed.model);
            setSessionThinkingEffort(refreshed.thinkingEffort ?? null);

            if (reconnected) {
              setLastSuccessfulTurnAt((previous) =>
                nextSuccessfulTurnAt(previous)
              );
            }
          }
        }

        if (stored.contextUsage === null) {
          void client
            .getSessionContextUsage(sessionId)
            .then(({ contextUsage: usage }) => {
              if (isCurrentLoad()) {
                // A send may have reported a newer value meanwhile.
                setContextUsage((current) => current ?? usage);
              }
            })
            .catch((err) => {
              if (isCurrentLoad()) {
                setError(formatError(err));
              }
            });
        }
      } catch (err) {
        if (!isCurrentLoad()) {
          return;
        }

        if (isAbortError(err)) {
          setMessages((current) => finalizeStreamingMessages(current));
          void reloadStoppedTurn(sessionId);

          return;
        }

        if (
          err instanceof NakamaApiError &&
          (err.status === 403 || err.status === 404)
        ) {
          forgetChat(queryClient, sessionId);
          setMessages([]);
        }

        // The chat was deleted: open a new chat instead of an error.
        if (err instanceof NakamaApiError && err.status === 404) {
          navigate(buildNewChatPath(nextProfileId), { replace: true });

          return;
        }

        // A new code chat that did not load: put its first task back in the
        // composer, so the user can send it once the chat is there. Its
        // files do not go back.
        takeCodeBrowserPreview(sessionId);
        takeCodeFiles(sessionId);
        const codeTask = takeCodeTask(sessionId);

        if (codeTask) {
          setComposerEntry((current) => ({
            initialInput: codeTask,
            placeholder: current.placeholder,
            revision: current.revision + 1,
            scopeKey: composerDraftKey,
          }));
        }

        setError(formatError(err));
      } finally {
        forgetBackgroundStream(sessionId, stream);

        if (sent) {
          followTurn(stream, nextProfileId, sessionId, sent);
        }

        if (isCurrentLoad()) {
          streamAbortRef.current = null;
          detachStreamRef.current = null;

          // A load that never reached the chat has no chat to send them to.
          if (!drainAfterLoadRef.current) {
            messageQueueRef.current = [];
            setQueuedMessages([]);
          }

          setTurn(IDLE_TURN);
          // The reply it showed may have started a background job.
          void invalidateQueries(queryClient, ["sessionJobs"]);
        }
      }
    },
    [
      activeOrg?.id,
      composerDraftKey,
      followTurn,
      navigate,
      notifyTurnDone,
      profileId,
      queryClient,
      releaseActiveStream,
      reloadStoppedTurn,
      resetTurn,
      setComposerEntry,
      setProfileId,
      setTurn,
      syncChatUrl,
      user?.id,
    ]
  );

  const handleBranchMessage = useCallback(
    async (message: ChatListItem) => {
      if (!(session && profileId) || message.historyIndex === undefined) {
        return;
      }

      setBranchingMessageId(message.id);
      setError(null);

      try {
        const result = await branchSessionMutation.mutateAsync({
          messageIndex: message.historyIndex,
          profileId,
          sessionId: session.id,
        });

        await resumeSession(profileId, result.sessionId);
      } catch (err) {
        setError(formatError(err));
      } finally {
        setBranchingMessageId(null);
      }
    },
    [branchSessionMutation, profileId, resumeSession, session]
  );

  /**
   * Switching cognito on or off always starts a fresh chat. The two modes
   * persist differently, so carrying a conversation across the boundary would
   * be wrong in both directions.
   */
  const handleCognitoChange = useCallback(
    (next: boolean) => {
      if (turnRef.current.kind !== "idle") {
        return;
      }

      const current = cognitoRef.current;

      if (current === next) {
        return;
      }

      const endingSessionId = current ? activeSessionIdRef.current : null;

      if (endingSessionId) {
        // End it first, so the server drops it even if resetting the view
        // throws. Nothing reads the result: the session only ever existed in
        // server memory and the UI has already moved on.
        void client
          .createChatSession(endingSessionId, "web")
          .purge()
          .catch(() => undefined);
      }

      cognitoRef.current = next;
      setCognito(next);
      enterDraftChat(profileIdRef.current);
    },
    [enterDraftChat]
  );

  const handleProfileSwitch = useCallback(
    (nextProfileId: string) => {
      if (
        !nextProfileId ||
        nextProfileId === profileIdRef.current ||
        turnRef.current.kind !== "idle"
      ) {
        return;
      }

      setProfileId(nextProfileId);
      enterDraftChat(nextProfileId);
    },
    [enterDraftChat, setProfileId]
  );

  // Layout effect so session is cleared before the syncChatUrl effect can
  // re-push the previous /chat/:profile/:session URL (first-click blink).
  useLayoutEffect(() => {
    if (
      searchParams.get("new") !== "1" ||
      queuedSendSearchRef.current === location.search
    ) {
      return;
    }

    const requestedProfile = searchParams.get("profile")?.trim() || null;
    const targetProfileId = requestedProfile || profileId;

    const targetDraftKey = chatComposerDraftKey(
      user?.id,
      activeOrg?.id,
      targetProfileId,
      null
    );

    if (!targetDraftKey) {
      return;
    }

    const inlineDraft = readRequestedDraftFromNewChatSearch(location.search);
    const draftKey = readRequestedDraftKeyFromNewChatSearch(location.search);
    const storedDraft = draftKey ? consumeStoredChatDraft(draftKey) : null;
    const requestedDraft = inlineDraft ?? storedDraft;

    // ?new=1 is always on /chat, so enterDraftChat does not navigate here.
    enterDraftChat(targetProfileId);

    if (requestedProfile && requestedProfile !== profileIdRef.current) {
      setProfileId(requestedProfile);
    }

    const placeholder =
      searchParams.get("intent") === "automation"
        ? AUTOMATION_COMPOSER_PLACEHOLDER
        : undefined;

    const send =
      requestedDraft && targetProfileId && searchParams.get("send") === "1";

    if (send) {
      queuedSendSearchRef.current = location.search;
      pendingSendRef.current = {
        profileId: targetProfileId,
        text: requestedDraft,
      };
    } else if (requestedDraft !== null) {
      storeComposerDraft(targetDraftKey, requestedDraft);
    }

    if ((requestedDraft !== null && !pendingSendRef.current) || placeholder) {
      setComposerEntry((current) => ({
        initialInput: requestedDraft ?? current.initialInput,
        placeholder,
        revision: current.revision + 1,
        scopeKey: targetDraftKey,
      }));
    }

    navigate(buildChatBasePath(), { replace: true });
  }, [
    searchParams,
    setComposerEntry,
    setProfileId,
    navigate,
    location.search,
    enterDraftChat,
    profileId,
    user?.id,
    activeOrg?.id,
  ]);

  useEffect(() => {
    if (
      !profileId ||
      authLoading ||
      routeSession ||
      (activeOrg?.id &&
        !profilesQuery.data?.some((profile) => profile.id === profileId))
    ) {
      return;
    }

    if (skipNextProfileSessionRef.current) {
      skipNextProfileSessionRef.current = false;

      return;
    }

    enterDraftChat(profileId);
  }, [
    profileId,
    routeSession,
    enterDraftChat,
    profilesQuery.data,
    activeOrg?.id,
    authLoading,
  ]);

  /** Loads the open chat again. `first` and the queue go out after the load. */
  const resumeWithQueue = useCallback(
    (nextProfileId: string, sessionId: string, first?: QueuedSend) => {
      // Read before the load starts, as that clears the queue.
      const waiting = first
        ? [first, ...messageQueueRef.current]
        : messageQueueRef.current;

      void resumeSession(nextProfileId, sessionId);
      messageQueueRef.current = waiting;
      setQueuedMessages(
        waiting.map((item) => ({
          attachmentCount: item.files.length,
          id: item.id,
          text: item.text,
        }))
      );
    },
    [resumeSession]
  );

  useChatJobs({
    idle: turn.kind === "idle",
    onWake: resumeWithQueue,
    profileId,
    sessionId: jobsSessionId(sessionChannel, session),
  });

  useEffect(() => {
    if (!routeSession) {
      orgRouteResetRef.current = false;

      return;
    }

    if (
      authLoading ||
      orgRouteResetRef.current ||
      (activeOrg?.id &&
        !profilesQuery.data?.some(
          (profile) => profile.id === routeSession.profileId
        ))
    ) {
      return;
    }

    const routeKey = `${routeSession.profileId}:${routeSession.sessionId}`;

    if (loadedRouteRef.current === routeKey) {
      return;
    }

    loadedRouteRef.current = routeKey;
    skipNextProfileSessionRef.current = true;
    void resumeSession(routeSession.profileId, routeSession.sessionId);
  }, [
    routeSession,
    resumeSession,
    profilesQuery.data,
    activeOrg?.id,
    authLoading,
  ]);

  useEffect(() => {
    if (orgRouteResetRef.current) {
      return;
    }

    if (profilesQuery.error) {
      setError(formatError(profilesQuery.error));

      return;
    }

    const list = profilesQuery.data;

    if (!list || list.length === 0) {
      return;
    }

    const resolved = syncForOrg({
      orgId: activeOrg?.id ?? null,
      preferredProfileId: routeSession?.profileId,
      profiles: list,
    });

    if (routeSession && resolved && routeSession.profileId !== resolved) {
      enterDraftChat(resolved);
    }
  }, [
    profilesQuery.data,
    profilesQuery.error,
    activeOrg?.id,
    enterDraftChat,
    routeSession,
    syncForOrg,
  ]);

  const stopStreaming = useCallback(() => {
    // Stop means stop. Closing the request no longer ends a browser's turn
    // (a phone locking must not), so the server is told outright. Detaching
    // is only for switching chats.
    const sessionId = activeSessionIdRef.current;

    if (sessionId) {
      // The abort below no longer stops the server, so a lost /stop would
      // leave the turn running out of sight: try twice, then say so. A 4xx
      // answer will not change, so only a network or server error retries.
      const stop = () => client.stopSessionTurn(sessionId);

      stop()
        .catch((err) => {
          if (err instanceof NakamaApiError && err.status < 500) {
            throw err;
          }

          return stop();
        })
        .catch((err) => {
          // The session went away, and its turn with it.
          if (err instanceof NakamaApiError && err.status === 404) {
            return;
          }

          // Only on the chat that was stopped, not one opened since.
          if (activeSessionIdRef.current === sessionId) {
            setError(`The reply could not be stopped: ${formatError(err)}`);
          }
        });
    }

    detachStreamRef.current = null;
    streamAbortRef.current?.abort();
  }, []);

  const removeQueuedMessage = useCallback((id: string) => {
    messageQueueRef.current = messageQueueRef.current.filter(
      (item) => item.id !== id
    );
    setQueuedMessages((current) => current.filter((item) => item.id !== id));
  }, []);

  const editQueuedMessage = useCallback((id: string, text: string) => {
    messageQueueRef.current = messageQueueRef.current.map((item) =>
      item.id === id ? { ...item, text } : item
    );
    setQueuedMessages((current) =>
      current.map((item) => (item.id === id ? { ...item, text } : item))
    );
  }, []);

  // Moves the message to the front, then stops the reply so it sends next.
  const sendQueuedMessageNow = useCallback(
    (id: string) => {
      const item = messageQueueRef.current.find((entry) => entry.id === id);

      if (!item) {
        return;
      }

      messageQueueRef.current = [
        item,
        ...messageQueueRef.current.filter((entry) => entry.id !== id),
      ];
      setQueuedMessages((current) => {
        const hit = current.find((entry) => entry.id === id);

        return hit
          ? [hit, ...current.filter((entry) => entry.id !== id)]
          : current;
      });
      stopStreaming();
    },
    [stopStreaming]
  );

  const refreshAgentPlan = useCallback(async (sessionId: string) => {
    const stored = await client.getSessionMessages(sessionId);

    if (activeSessionIdRef.current === sessionId) {
      setAgentPlan(stored.plan ?? null);
      applyPlanReview(stored.planReview);
      setAgentQuestionnaire(stored.questionnaire);
    }
  }, []);

  const executeSend = useCallback(
    async (
      text: string,
      files: FileUIPart[] = [],
      options: SendMessageOptions = {},
      queueItem?: QueuedSend
    ) => {
      sendRevisionRef.current += 1;
      const startedAt = new Date().toISOString();
      setTurn({ kind: "sending", startedAt });
      setError(null);
      setPermissionRequest(null);
      const sentModel = options.model ?? currentModelSelection ?? undefined;

      const images = filePartsToImageAttachments(files);
      const documents = filePartsToDocumentAttachments(files);
      const displayDocuments = filePartsToDisplayDocuments(files);

      const promptId =
        options.promptId ??
        (images.length || documents.length ? createClientId() : undefined);

      if (options.initialMessages) {
        setMessages(options.initialMessages);
        setAgentTodos([]);
        setAgentQuestionnaire(null);
        // A retry keeps plan mode, so a plan reply is retried as a plan.
        setAgentPlan(null);
      }

      setAgentQuestionnaire(null);

      const displayImages = images.map((image) => ({
        mediaType: image.mediaType,
        url: `data:${image.mediaType};base64,${image.data}`,
      }));

      const useImageAttachments = activeModelSupportsVision === false;

      const outgoingOptions = {
        imageAttachments:
          useImageAttachments && displayImages.length > 0
            ? displayImages
            : undefined,
        promptId,
        questionnaireAnswers: options.questionnaireAnswers,
        thinkingEnabled: showThinking,
      };

      if (options.reuseSavedPrompt) {
        appendStreamingAssistantMessage(setMessages, showThinking);
      } else {
        appendOutgoingMessages(
          setMessages,
          text,
          useImageAttachments ? [] : displayImages,
          displayDocuments.length > 0 ? displayDocuments : undefined,
          outgoingOptions
        );
      }

      let activeSession = options.sessionOverride ?? session;
      let shouldDrainQueue = true;
      let detached = false;
      let failedOnServer = false;
      let turnSessionId: string | null = null;
      const browserCommand = window.nakamaDesktop?.codeBrowser;
      // Held from the start, so opening another chat while the session is
      // still being created detaches this send too.
      const stream = createReplyStream();
      const abortController = stream.abort;
      streamAbortRef.current = abortController;
      // Flipped by releaseActiveStream when the user opens another chat. The
      // request stays open so the turn survives; it just stops writing here.
      detachStreamRef.current = () => {
        detached = true;

        if (turnSessionId) {
          keepBackgroundStream(turnSessionId, stream);
        }
      };

      try {
        if (!activeSession) {
          activeSession = await client.createSession("web", {
            cognito: cognitoRef.current || undefined,
            model: newSessionModel ?? undefined,
            profileId,
            thinkingEffort: sessionThinkingEffort ?? undefined,
          });

          // A cognito session id is never stored or put in the URL: either
          // would survive the reload that is supposed to end the chat.
          if (!cognitoRef.current) {
            localStorage.setItem(
              sessionStorageKey(profileId),
              activeSession.id
            );
          }

          // Opened another chat meanwhile: the turn still runs, but this
          // chat must not take the page back.
          if (!detached) {
            activeSessionIdRef.current = activeSession.id;
            const { id: sessionId } = activeSession;
            setSessionChannel("web");
            setSession(activeSession);
            setDraftChat((current) => ({ ...current, sessionId }));
          }

          // Neither the URL nor the history list may learn about a cognito
          // session: it is not in `sessions`, so there is nothing to refetch.
          if (!(cognitoRef.current || detached)) {
            // The new URL gives the composer a new draft key, and the
            // composer starts again from that key's draft. Move what the user
            // typed while the chat was being made, so it is not lost.
            const nextDraftKey = chatComposerDraftKey(
              user?.id,
              activeOrg?.id,
              profileId,
              activeSession.id
            );

            if (composerDraftKey && nextDraftKey !== composerDraftKey) {
              storeComposerDraft(
                nextDraftKey,
                readComposerDraft(composerDraftKey)
              );
              storeComposerDraft(composerDraftKey, "");
            }

            syncChatUrl(profileId, activeSession.id);
            void invalidateQueries(queryClient, queryKeys.sessions(profileId));
          }
        }

        // The session list is fetched on its own schedule and has no way to learn
        // a turn started in a chat it already lists, so tell it. Captured here
        // because the error paths below can move `activeSession` to a new one.
        turnSessionId = activeSession.id;
        useRunningTurnsStore.getState().startTurn(turnSessionId);
        forgetChat(queryClient, turnSessionId);

        // The user left while the session was being created.
        if (detached) {
          keepBackgroundStream(turnSessionId, stream);
        }

        if (
          options.codeBrowserPreview &&
          sessionChannel === "code" &&
          browserCommand
        ) {
          setCodeBrowserError("");

          // The task still goes out when the preview cannot open.
          try {
            await browserCommand(
              "open",
              turnSessionId,
              options.codeBrowserPreview
            );
            previewSessions.add(turnSessionId);
          } catch (error) {
            setCodeBrowserError(formatError(error));
          }

          if (detached || abortController.signal.aborted) {
            return;
          }

          setCodeBrowserUrl(options.codeBrowserPreview);
          setCodeBrowserSessionId(turnSessionId);
        }

        if (!detached) {
          setTurn({ kind: "streaming", startedAt });

          // The server changes the mode with this message, and the page reads
          // it back only after the reply.
          if (options.planMode || options.approvePlanRevision !== undefined) {
            applyPlanReview((current) =>
              current
                ? {
                    ...current,
                    mode: options.planMode ? "plan" : "build",
                    ready: false,
                  }
                : current
            );
          }
        }

        const whileAttached =
          <TValue>(write: (value: TValue) => void) =>
          (value: TValue) => {
            if (!detached) {
              write(value);
            }
          };

        const sessionForTurn = activeSession;
        // A cognito chat has no URL to open and promises no trace.
        const announceTurn = !cognitoRef.current;
        const hidesAtStart = pageHidesNow();

        const streamedReply = activeSession.sendStream(
          {
            documents: documents.length > 0 ? documents : undefined,
            images: images.length > 0 ? images : undefined,
            message: text,
            approvePlanRevision: options.approvePlanRevision,
            planMode: options.planMode,
            planQuestionnaireReply:
              planReview?.mode === "plan" && agentQuestionnaire
                ? {
                    answers: options.questionnaireAnswers?.map(
                      ({ answer, choiceId, questionId }) => ({
                        answer,
                        choiceId,
                        questionId,
                      })
                    ),
                    id: agentQuestionnaire.id,
                  }
                : undefined,
            promptId: options.reuseSavedPrompt ? undefined : promptId,
            retryPromptId: options.reuseSavedPrompt ? promptId : undefined,
          },
          buildStreamHandlers(whileAttached(setMessages), {
            onContextUsage: whileAttached(setContextUsage),
            // Not while attached only: a detached turn is the one to announce.
            onDone: (reply) => {
              if (announceTurn) {
                notifyTurnDone(
                  profileId,
                  sessionForTurn.id,
                  reply,
                  hidesAtStart
                );
              }
            },
            onError: () => {
              failedOnServer = true;
            },
            onPermissionUpdated: whileAttached(setPermissionRequest),
            onPlanUpdated: whileAttached(onAgentPlanWritten),
            onQuestionnaireUpdated: whileAttached(setAgentQuestionnaire),
            onTodosUpdated: whileAttached(setAgentTodos),
            onToolEnd: (event) =>
              refreshProfilesAfterCreate(queryClient, event.tool),
          }),
          {
            onOpen: () => {
              stream.accept();
              // This turn answers an older failure, or stores its own.
              clearFailedChatTurn(sessionForTurn.id);
            },
            signal: abortController.signal,
          }
        );

        const reply = await streamedReply.catch((error) => {
          if (
            error instanceof NakamaApiError &&
            error.code === CHAT_RETRY_PROMPT_UNAVAILABLE_CODE
          ) {
            return error;
          }

          throw error;
        });

        // A refused retry is a failure unless the reload finds a reply.
        const refusedTurn =
          reply instanceof NakamaApiError && promptId
            ? {
                code: reply.code,
                error: reply.message,
                model: sentModel,
                planMode: options.planMode,
                promptId,
                text,
              }
            : null;

        if (refusedTurn) {
          storeFailedChatTurn(activeSession.id, refusedTurn);
        } else {
          clearFailedChatTurn(activeSession.id);
        }

        if (detached) {
          return;
        }

        const stored = await client.getSessionMessages(activeSession.id);

        if (detached) {
          return;
        }

        // A private chat leaves no copy behind.
        if (!cognitoRef.current) {
          cacheChat(
            queryClient,
            queryKeys.chatMessages(user?.id, activeOrg?.id, activeSession.id),
            stored
          );
        }

        const {
          messages: storedMessages,
          messageMeta,
          todos,
          questionnaire,
          plan,
          contextUsage: nextContextUsage,
          planReview: storedReview,
          model: nextSessionModel,
          thinkingEffort: nextThinkingEffort,
        } = stored;

        const storedItems = chatMessagesToListItems(
          storedMessages,
          messageMeta
        );

        const shownItems = refusedTurn
          ? appendFailedTurnIfNeeded(storedItems, refusedTurn)
          : storedItems;

        if (refusedTurn && shownItems === storedItems) {
          clearFailedChatTurn(activeSession.id);
        }

        setMessages(shownItems);
        setAgentTodos(todos);
        setAgentQuestionnaire(questionnaire);
        setAgentPlan(plan ?? null);
        applyPlanReview(storedReview);
        setPermissionMode(stored.permissionMode);
        setContextUsage(nextContextUsage ?? null);
        setSessionModel(nextSessionModel);
        setSessionThinkingEffort(nextThinkingEffort ?? null);

        if (!(reply instanceof NakamaApiError)) {
          setLastSuccessfulTurnAt((previous) => nextSuccessfulTurnAt(previous));
        }
      } catch (err) {
        if (
          options.approvePlanRevision !== undefined &&
          activeSession &&
          !detached
        ) {
          setError(formatError(err));
          void refreshAgentPlan(activeSession.id).catch(console.error);
          await reloadStoppedTurn(activeSession.id);

          return;
        }

        if (!activeSession) {
          if (detached) {
            return;
          }

          setError(formatError(err));
          shouldDrainQueue = false;
          setMessages((current) => current.slice(0, -2));

          if (queueItem) {
            messageQueueRef.current.unshift(queueItem);
            setQueuedMessages((current) => [
              {
                attachmentCount: queueItem.files.length,
                id: queueItem.id,
                text: queueItem.text,
              },
              ...current,
            ]);
          }

          return;
        }

        if (isAbortError(err)) {
          if (!detached) {
            setMessages((current) => finalizeStreamingMessages(current));
            void reloadStoppedTurn(activeSession.id);
          }

          return;
        }

        const message = formatError(err);
        const code = err instanceof NakamaApiError ? err.code : undefined;

        // A detached turn owns no part of the page any more, so the failure is
        // only recorded against its session and surfaces when it is reopened.
        if (detached) {
          if ((text.trim() || promptId) && !pageLeaving) {
            storeFailedChatTurn(activeSession.id, {
              code,
              error: message,
              failedOnServer,
              model: sentModel,
              planMode: options.planMode,
              promptId,
              text,
            });
          }

          return;
        }

        // The agent answers by itself, after a background job ended. Show
        // that reply, then send this message and the ones behind it.
        if (
          isActiveTurnConflictError(message) &&
          sessionChannel === "code" &&
          options.approvePlanRevision === undefined
        ) {
          resumeWithQueue(
            profileId,
            activeSession.id,
            queueItem ?? {
              files,
              id: createClientId(),
              options,
              text,
            }
          );

          return;
        }

        if (isActiveTurnConflictError(message) && activeSession) {
          setError("The agent is still responding to your last message.");

          return;
        }

        if (message.includes("Session not found") && profileId) {
          try {
            const nextSession = await client.createSession("web", {
              cognito: cognitoRef.current || undefined,
              model: newSessionModel ?? undefined,
              profileId,
              thinkingEffort: sessionThinkingEffort ?? undefined,
            });

            if (!cognitoRef.current) {
              localStorage.setItem(
                sessionStorageKey(profileId),
                nextSession.id
              );
            }

            activeSessionIdRef.current = nextSession.id;
            setSessionChannel("web");
            setSession(nextSession);
            activeSession = nextSession;
            setError(
              "Chat session expired. Started a new session — please send again."
            );
            setMessages((current) =>
              current.filter((message) => !message.streaming)
            );
            setAgentQuestionnaire(null);

            return;
          } catch (retryErr) {
            setError(formatError(retryErr));
            setMessages((current) =>
              current.filter((message) => !message.streaming)
            );

            return;
          }
        }

        // Turn failures live in the Failed bubble; composer error stays for
        // non-turn issues (attachments, session expired, validation, etc.).
        setError(null);

        if (activeSession && (text.trim() || promptId) && !pageLeaving) {
          storeFailedChatTurn(activeSession.id, {
            code,
            error: message,
            failedOnServer,
            model: sentModel,
            planMode: options.planMode,
            promptId,
            text,
          });
        }

        setMessages((current) =>
          markStreamingTurnFailed(current, {
            code,
            error: message,
            failedOnServer,
            model: sentModel,
          })
        );

        // The message can fail before the server turned plan mode on.
        if (options.planMode && activeSession) {
          void refreshAgentPlan(activeSession.id).catch(console.error);
        }
      } finally {
        // A stream closed for the limit or a reopened chat leaves the turn
        // running, and the server's own list says so from here.
        if (turnSessionId) {
          forgetBackgroundStream(turnSessionId, stream);
          useRunningTurnsStore.getState().endTurn(turnSessionId);
          followTurn(stream, profileId, turnSessionId, {
            model: sentModel,
            planMode: options.planMode,
            promptId,
            text,
          });
        } else {
          finishTurn(profileId, null);
        }

        // The page still owns this send only while its controller is the
        // current one: a chat switch clears it, another stream replaces it.
        if (streamAbortRef.current === abortController) {
          streamAbortRef.current = null;
          detachStreamRef.current = null;

          const next = shouldDrainQueue
            ? messageQueueRef.current.shift()
            : null;

          if (next) {
            setQueuedMessages((current) =>
              current.filter((item) => item.id !== next.id)
            );
            // This callback can predate session creation or branching.
            void executeSend(
              next.text,
              next.files,
              {
                ...next.options,
                sessionOverride:
                  next.options.sessionOverride ?? activeSession ?? undefined,
              },
              next
            );
          } else {
            setTurn(IDLE_TURN);
          }
        }
      }
    },
    [
      session,
      sessionChannel,
      profileId,
      user?.id,
      activeOrg?.id,
      composerDraftKey,
      syncChatUrl,
      showThinking,
      activeModelSupportsVision,
      currentModelSelection,
      newSessionModel,
      sessionThinkingEffort,
      queryClient,
      notifyTurnDone,
      finishTurn,
      followTurn,
      agentQuestionnaire,
      planReview?.mode,
      setTurn,
      refreshAgentPlan,
      reloadStoppedTurn,
      resumeWithQueue,
    ]
  );

  const sendMessage = useCallback(
    async (
      text: string,
      files: FileUIPart[] = [],
      options: SendMessageOptions = {}
    ) => {
      if (readOnlySession) {
        return;
      }

      const images = filePartsToImageAttachments(files);
      const documents = filePartsToDocumentAttachments(files);

      if (
        (!(options.reuseSavedPrompt || text.trim()) &&
          images.length === 0 &&
          documents.length === 0) ||
        !profileId
      ) {
        return;
      }

      // Any running turn queues: a send, a chat load, or a reconnect.
      if (turnRef.current.kind !== "idle") {
        if (options.approvePlanRevision !== undefined) {
          return;
        }

        const queuedItem: QueuedSend = {
          files,
          id: createClientId(),
          options,
          text,
        };

        messageQueueRef.current.push(queuedItem);
        setQueuedMessages((current) => [
          ...current,
          {
            attachmentCount: queuedItem.files.length,
            id: queuedItem.id,
            text: queuedItem.text,
          },
        ]);

        return;
      }

      await executeSend(text, files, options);
    },
    [executeSend, profileId, readOnlySession]
  );

  // Send what was queued while a chat loaded, now that it is on the page.
  useEffect(() => {
    if (turn.kind !== "idle" || !drainAfterLoadRef.current) {
      return;
    }

    drainAfterLoadRef.current = false;

    if (readOnlySession) {
      messageQueueRef.current = [];
      setQueuedMessages([]);

      return;
    }

    const next = messageQueueRef.current.shift();

    if (!next) {
      return;
    }

    setQueuedMessages((current) =>
      current.filter((item) => item.id !== next.id)
    );
    void executeSend(next.text, next.files, next.options, next);
  }, [executeSend, readOnlySession, turn]);

  // Code mode opens a new code chat with its first task queued for it. It is
  // taken only once the chat is on the page and idle, so the send goes out at
  // once: a send that queues behind a load is dropped if the load fails.
  useEffect(() => {
    if (
      !routeSession ||
      session?.id !== routeSession.sessionId ||
      turn.kind !== "idle" ||
      readOnlySession ||
      !profileId
    ) {
      return;
    }

    // Taking it removes it, so a rerun does not send it twice. A failed send
    // shows its error on the page.
    const codeTask = takeCodeTask(routeSession.sessionId);
    const codeFiles = takeCodeFiles(routeSession.sessionId);

    if (codeTask !== undefined || codeFiles.length > 0) {
      void sendMessage(codeTask ?? "", codeFiles, {
        codeBrowserPreview: takeCodeBrowserPreview(routeSession.sessionId),
      });
    }
  }, [
    profileId,
    readOnlySession,
    routeSession,
    sendMessage,
    session?.id,
    turn.kind,
  ]);

  // A new chat opened with send=1 sends its draft once its profile is active.
  useEffect(() => {
    const pending = pendingSendRef.current;

    if (!pending || pending.profileId !== profileId) {
      return;
    }

    pendingSendRef.current = null;
    sendMessage(pending.text).catch(() => undefined);
  }, [profileId, sendMessage]);

  /**
   * Branch the session at the checkpoint before `prompt`, then send `text` into
   * the branch.
   */
  const branchAndSendPrompt = useCallback(
    async (prompt: ChatListItem, text: string, anchorId: string) => {
      // Branch before send, so a read-only session must bail here: sendMessage
      // no-ops on those and would strand the user in an empty branch.
      if (!profileId || readOnlySession) {
        return;
      }

      const plan = planPromptBranch(messages, prompt);

      if (plan && !session) {
        setError(
          "Chat session is unavailable. Please send a new message instead."
        );

        return;
      }

      setBranchingMessageId(anchorId);
      setError(null);

      // Opening another chat bumps this, so a branch or session that arrives
      // after the user left does not take over the chat they are on now.
      const loadId = sessionLoadRef.current;
      const isCurrentChat = () => sessionLoadRef.current === loadId;

      try {
        // A first reply has no checkpoint, so its retry is a new web chat.
        let retryChannel: AgentChannel = "web";
        let retrySession: RemoteChatSession;
        let initialMessages: ChatListItem[] = [];

        if (plan && session) {
          const result = await branchSessionMutation.mutateAsync({
            messageIndex: plan.messageIndex,
            profileId,
            sessionId: session.id,
          });

          if (!isCurrentChat()) {
            return;
          }

          // The server copies the source's channel into the branch.
          retryChannel = result.channel;
          retrySession = client.createChatSession(
            result.sessionId,
            retryChannel
          );
          initialMessages = plan.initialMessages;
        } else {
          retrySession = await client.createSession(retryChannel, {
            cognito: cognitoRef.current || undefined,
            model: newSessionModel ?? undefined,
            profileId,
            thinkingEffort: sessionThinkingEffort ?? undefined,
          });

          if (!isCurrentChat()) {
            return;
          }
        }

        setSession(retrySession);
        setSessionChannel(retryChannel);
        activeSessionIdRef.current = retrySession.id;

        if (!cognitoRef.current) {
          localStorage.setItem(sessionStorageKey(profileId), retrySession.id);
          syncChatUrl(profileId, retrySession.id);
        }

        await sendMessage(text, [], {
          initialMessages,
          sessionOverride: retrySession,
        });
      } catch (err) {
        if (isCurrentChat()) {
          setError(formatError(err));
        }
      } finally {
        setBranchingMessageId(null);
      }
    },
    [
      branchSessionMutation,
      messages,
      profileId,
      readOnlySession,
      sendMessage,
      session,
      newSessionModel,
      sessionThinkingEffort,
      syncChatUrl,
    ]
  );

  const handleTryAgainMessage = useCallback(
    async (message: ChatListItem, model?: string) => {
      if (busy || !profileId) {
        return;
      }

      if (message.failed) {
        const prompt = findFailedRetryPrompt(messages, message);

        const promptHasAttachments = Boolean(
          prompt?.promptId ||
          prompt?.images?.length ||
          prompt?.imageAttachments?.length ||
          prompt?.documents?.length
        );

        if (!(prompt && (prompt.content.trim() || promptHasAttachments))) {
          setError("Could not find a prompt to retry.");

          return;
        }

        setBranchingMessageId(message.id);
        setError(null);
        const loadId = sessionLoadRef.current;
        const sendRevision = sendRevisionRef.current;
        let sendStarted = false;

        try {
          let files: FileUIPart[] = [];
          let promptId = prompt.promptId;
          let reuseSavedPrompt = false;

          if (promptHasAttachments) {
            const history = session
              ? (await client.getSessionMessages(session.id)).messages
              : [];

            if (
              sessionLoadRef.current !== loadId ||
              sendRevisionRef.current !== sendRevision
            ) {
              return;
            }

            const saved = history.at(-1);

            const savedMatchesPrompt =
              saved?.role === "user" &&
              (prompt.promptId
                ? saved.promptId === prompt.promptId
                : !saved.promptId &&
                  prompt.content.trim() &&
                  stripImageDescriptionsFromDisplayText(saved.content) ===
                    prompt.content);

            // Text saved before a server error is a cut-off reply.
            if (
              session &&
              prompt.promptId &&
              !message.failedOnServer &&
              promptHasReply(chatMessagesToListItems(history), prompt.promptId)
            ) {
              clearFailedChatTurn(session.id);
              await resumeSession(profileId, session.id);

              return;
            }

            if (savedMatchesPrompt) {
              reuseSavedPrompt = true;
            } else {
              // The server answers a saved prompt ID only while it is waiting.
              if (
                history.some(
                  (item) =>
                    item.role === "user" && item.promptId === prompt.promptId
                )
              ) {
                promptId = undefined;
              }

              const resend = failedPromptFiles(prompt);

              if (!resend?.length) {
                setError("Attach the files again to retry.");

                return;
              }

              files = resend;
            }
          }

          const planMode = session
            ? readFailedChatTurn(session.id)?.planMode
            : undefined;

          if (session) {
            clearFailedChatTurn(session.id);
          }

          const sent = sendMessage(prompt.content, files, {
            initialMessages: messagesWithoutFailedTurn(messages, message, {
              keepPrompt: reuseSavedPrompt,
            }),
            model,
            planMode,
            promptId,
            reuseSavedPrompt,
            sessionOverride: session ?? undefined,
          });

          // Once its send starts, an error is this retry's to show.
          sendStarted = true;
          await sent;
        } catch (err) {
          if (
            sessionLoadRef.current === loadId &&
            (sendStarted || sendRevisionRef.current === sendRevision)
          ) {
            setError(formatError(err));
          }
        } finally {
          if (sessionLoadRef.current === loadId) {
            setBranchingMessageId(null);
          }
        }

        return;
      }

      const prompt = findRetryPrompt(messages, message);

      if (!prompt?.content.trim()) {
        setError("Could not find a prompt to try again.");

        return;
      }

      if (prompt.images?.length || prompt.documents?.length) {
        setError("Try again is available for text-only prompts.");

        return;
      }

      await branchAndSendPrompt(prompt, prompt.content, message.id);
    },
    [
      branchAndSendPrompt,
      busy,
      messages,
      profileId,
      resumeSession,
      sendMessage,
      session,
    ]
  );

  /** Moves the chat to another model, then retries its failed turn there. */
  const handleRetryWithModel = useCallback(
    async (message: ChatListItem, selection: string) => {
      if (busy) {
        return;
      }

      if (selection !== currentModelSelection) {
        const loadId = sessionLoadRef.current;
        const sendRevision = sendRevisionRef.current;
        setBranchingMessageId(message.id);
        const saved = await handleModelChange(selection);

        // Another chat is open now, and its load reset the retry state.
        if (sessionLoadRef.current !== loadId) {
          return;
        }

        setBranchingMessageId(null);

        if (!saved || sendRevisionRef.current !== sendRevision) {
          return;
        }
      }

      await handleTryAgainMessage(message, selection);
    },
    [busy, currentModelSelection, handleModelChange, handleTryAgainMessage]
  );

  /** Resend an edited user message; the reply is regenerated from it. */
  const handleEditMessage = useCallback(
    async (message: ChatListItem, text: string) => {
      if (busy || !profileId) {
        return;
      }

      const nextText = editedPromptText(message, text);

      if (nextText === null) {
        return;
      }

      // The list only offers Edit on eligible rows. The handler repeats the
      // check so an attachment or an unsent turn can never reach the branch.
      if (!isEditableUserMessage(message)) {
        setError("Editing is available for text-only messages already sent.");

        return;
      }

      await branchAndSendPrompt(message, nextText, message.id);
    },
    [branchAndSendPrompt, busy, profileId]
  );

  const shownTurn = useShownTurn({
    busy,
    messages,
    readOnly: readOnlySession,
    sessionId: routeSession?.sessionId,
    showThinking,
    turn,
  });

  const { isEmptyState } = shownTurn;

  const composerDisabled =
    !profileId || readOnlySession || updateSessionMutation.isPending;

  useEffect(() => {
    if (sessionChannel !== "code" || !session || busy) {
      return;
    }

    const refresh = () => {
      void refreshAgentPlan(session.id).catch((err) => {
        if (activeSessionIdRef.current === session.id) {
          setError(formatError(err));
        }
      });
    };

    window.addEventListener("focus", refresh);

    return () => window.removeEventListener("focus", refresh);
  }, [busy, refreshAgentPlan, session, sessionChannel]);

  const saveAgentPlan = useCallback(
    async (plan: string, revision?: number) => {
      if (!session) {
        throw new Error("The plan was not saved: no chat is open.");
      }

      try {
        await client.updateSessionPlan(session.id, plan, revision);
      } catch (err) {
        if (err instanceof NakamaApiError && err.status === 409) {
          await refreshAgentPlan(session.id);
        }

        throw err;
      }

      await refreshAgentPlan(session.id);
    },
    [refreshAgentPlan, session]
  );

  const enterPlanMode = useCallback(
    async (on: boolean) => {
      if (!session || busy || readOnlySession) {
        return;
      }

      try {
        if (!on) {
          if (!planReview) {
            return;
          }

          await client.enterSessionPlanMode(session.id, {
            action: "cancel",
            revision: planReview.revision,
          });
          await refreshAgentPlan(session.id);

          return;
        }

        const review = await client.enterSessionPlanMode(session.id);

        if (activeSessionIdRef.current === session.id) {
          applyPlanReview(review);
        }
      } catch (err) {
        if (activeSessionIdRef.current === session.id) {
          setError(formatError(err));
        }
      }
    },
    [
      applyPlanReview,
      busy,
      planReview,
      readOnlySession,
      refreshAgentPlan,
      session,
    ]
  );

  /** Runs `/plan …`. False when nothing started, so the text is kept. */
  const startPlan = useCallback(
    (task: string, files: FileUIPart[]): boolean => {
      if (task || files.length > 0) {
        void sendMessage(task, files, { planMode: true });

        return true;
      }

      if (busy) {
        toast("Wait for the reply to finish, then turn on plan mode.");

        return false;
      }

      void enterPlanMode(true);

      return true;
    },
    [busy, enterPlanMode, sendMessage]
  );

  const reviewAgentPlan = useCallback(
    async (revision: number) => {
      if (!session || busy || readOnlySession) {
        return;
      }

      try {
        await client.enterSessionPlanMode(session.id, {
          action: "review",
          revision,
        });
        await refreshAgentPlan(session.id);
      } catch (err) {
        if (activeSessionIdRef.current === session.id) {
          setError(formatError(err));
        }
      }
    },
    [busy, readOnlySession, refreshAgentPlan, session]
  );

  const approveAgentPlan = useCallback(
    (revision: number) => {
      if (busy || readOnlySession) {
        return;
      }

      void sendMessage(
        "Implement the approved plan, then verify the result.",
        [],
        {
          approvePlanRevision: revision,
        }
      );
    },
    [busy, readOnlySession, sendMessage]
  );

  const permissionActions = usePermissionActions({
    activeSessionIdRef,
    busy,
    permissionMode,
    permissionRequest,
    readOnly: readOnlySession,
    sendMessage,
    session,
    setError,
    setPermissionMode,
  });

  return {
    ...permissionActions,
    activeModelSupportsVision,
    activeProfile,
    agentCommands,
    agentPlan,
    agentPlanWrites,
    approveAgentPlan,
    agentQuestionnaire,
    agentTodos,
    availableSkills,
    branchingMessageId,
    busy,
    canStop,
    chatStatus,
    cognito,
    codeBrowserError,
    codeBrowserSessionId,
    codeBrowserUrl,
    composerDisabled,
    composerDraftKey,
    composerEntry,
    contextUsage: isEmptyState ? null : contextUsage,
    conversationKey: resolveConversationKey(
      session,
      draftChat,
      shownTurn.openingSessionId
    ),
    currentModelSelection,
    editQueuedMessage,
    error,
    handleBranchMessage,
    handleCognitoChange,
    handleEditMessage,
    handleModelChange,
    handleProfileSwitch,
    handleThinkingEffortChange,
    handleRetryWithModel,
    handleTryAgainMessage,
    isEmptyState,
    lastSuccessfulTurnAt,
    messages: shownTurn.messages,
    profileId,
    profiles,
    promptHistoryRef,
    providerConfigured,
    providerModelGroups,
    queuedMessages,
    readOnlySession,
    canPlan: sessionChannel === "code",
    planMode: planReview?.mode === "plan",
    planReview,
    removeQueuedMessage,
    renderModelLabel,
    reviewAgentPlan,
    saveAgentPlan,
    sendMessage,
    sendQueuedMessageNow,
    session,
    sessionChannel,
    setPlanMode: enterPlanMode,
    showOfflineHint,
    showThinking,
    startPlan,
    stopStreaming,
    thinkingEffort,
    thinkingEffortDisabled,
    thinkingEffortOptions,
    thinkingEffortVisible,
    turnStartedAt: shownTurn.turnStartedAt,
  };
}

export type ChatPageState = ReturnType<typeof useChatPage>;
