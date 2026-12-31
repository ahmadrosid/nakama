import { parseAgentQuestionnaireAnswersMessage } from "@nakama/core/agent-questionnaire";
import type {
  AgentChannel,
  AgentQuestionAnswer,
  ChatMessage,
  ChatUsage,
  SessionMessageMeta,
  SessionMessagesResponse,
} from "@nakama/core/contract";
import { AGENT_CHANNELS } from "@nakama/core/contract";
import { extractThinkingFromAssistantMessage } from "@nakama/core/thinking-content";
import { type QueryClient, replaceEqualDeep } from "@tanstack/react-query";
import {
  stripImageDescriptionsFromDisplayText,
  userContentToDisplayDocuments,
  userContentToDisplayImageAttachments,
  userContentToDisplayImages,
} from "@/lib/chat-images";
import {
  extractWebSearchBlocksFromProviderContent,
  WEB_SEARCH_TOOL_NAME,
} from "@/lib/chat-stream-web-search";
import { addChatUsage } from "@/lib/chat-usage";
import { createClientId } from "@/lib/client-id";
import { readRawString } from "@/lib/json-readers";
import type { DisplayDocument } from "@/lib/pasted-text";
import type { queryKeys } from "@/lib/query-keys";

export interface RequestedChatSession {
  profileId: string;
  sessionId: string;
}

export function buildChatBasePath(): string {
  return "/chat";
}

/**
 * Draft chat URL used when starting a new chat (or switching profiles while on a
 * session route). `/chat` and `/chat/:profileId/:sessionId` are separate routes,
 * so navigating between them remounts ChatPage — the profile must travel in the
 * query string or the remounted page falls back to the default profile.
 */
export function buildNewChatPath(profileId?: string | null): string {
  const params = new URLSearchParams({ new: "1" });

  if (profileId) {
    params.set("profile", profileId);
  }

  return `${buildChatBasePath()}?${params.toString()}`;
}

/** Profile id from `?new=1&profile=…` when opening a new chat (e.g. Super Nakama from Tools). */
export function readRequestedProfileFromNewChatSearch(
  search: string
): string | null {
  const params = new URLSearchParams(search);

  if (params.get("new") !== "1") {
    return null;
  }

  const profileId = params.get("profile")?.trim();

  return profileId || null;
}

/** Draft message from `?new=1&draft=…` when opening a new chat. */
export function readRequestedDraftFromNewChatSearch(
  search: string
): string | null {
  const params = new URLSearchParams(search);

  if (params.get("new") !== "1") {
    return null;
  }

  const draft = params.get("draft");

  return draft ?? null;
}

/** Session-storage draft key from `?new=1&draftKey=…`. */
export function readRequestedDraftKeyFromNewChatSearch(
  search: string
): string | null {
  const params = new URLSearchParams(search);

  if (params.get("new") !== "1") {
    return null;
  }

  const draftKey = params.get("draftKey")?.trim();

  return draftKey || null;
}

export const CHAT_DRAFT_STORAGE_PREFIX = "nakama:chat-draft:";

export function consumeStoredChatDraft(key: string): string | null {
  if (typeof sessionStorage === "undefined") {
    return null;
  }

  const value = sessionStorage.getItem(`${CHAT_DRAFT_STORAGE_PREFIX}${key}`);

  if (value !== null) {
    sessionStorage.removeItem(`${CHAT_DRAFT_STORAGE_PREFIX}${key}`);
  }

  return value;
}

export function storeChatDraft(draft: string): string {
  const key = createClientId();
  sessionStorage.setItem(`${CHAT_DRAFT_STORAGE_PREFIX}${key}`, draft);

  return key;
}

export function chatComposerDraftKey(
  userId: string | undefined,
  orgId: string | undefined,
  profileId: string,
  sessionId: string | null
): string | null {
  return userId && orgId && profileId
    ? `nakama:composer-draft:${JSON.stringify([userId, orgId, profileId, sessionId])}`
    : null;
}

export function readComposerDraft(key: string | null): string {
  try {
    return key ? (localStorage.getItem(key) ?? "") : "";
  } catch {
    return "";
  }
}

export function storeComposerDraft(key: string | null, text: string): void {
  if (!key) {
    return;
  }

  try {
    if (text) {
      localStorage.setItem(key, text);
    } else {
      localStorage.removeItem(key);
    }
  } catch {
    // Storage can be disabled or full; the composer must still work.
  }
}

export const MAX_URL_CHAT_DRAFT_LENGTH = 1500;

export function chatProfileIdFromPath(pathname: string): string | null {
  const match = pathname.match(/^\/chat\/([^/]+)\//);

  if (!match?.[1]) {
    return null;
  }

  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

export function isChatSessionPath(pathname: string): boolean {
  return chatProfileIdFromPath(pathname) !== null;
}

const ACTIVE_CHAT_PROFILE_STORAGE_KEY = "nakama:active-chat-profile";

export function activeChatProfileStorageKey(orgId: string): string {
  return `${ACTIVE_CHAT_PROFILE_STORAGE_KEY}:${orgId}`;
}

export function readStoredActiveChatProfileId(
  orgId?: string | null
): string | null {
  if (!orgId || typeof localStorage === "undefined") {
    return null;
  }

  // The unscoped key predates org scoping and may hold another org's profile id.
  localStorage.removeItem(ACTIVE_CHAT_PROFILE_STORAGE_KEY);

  const profileId = localStorage
    .getItem(activeChatProfileStorageKey(orgId))
    ?.trim();

  return profileId || null;
}

export function writeStoredActiveChatProfileId(
  profileId: string,
  orgId?: string | null
): void {
  if (!orgId || typeof localStorage === "undefined") {
    return;
  }

  localStorage.setItem(activeChatProfileStorageKey(orgId), profileId);
}

export function pickKnownProfileId(
  profiles: ReadonlyArray<{ id: string }>,
  ...candidates: Array<string | null | undefined>
): string | null {
  for (const candidate of candidates) {
    if (candidate && profiles.some((profile) => profile.id === candidate)) {
      return candidate;
    }
  }

  return null;
}

/** Initial profile for draft `/chat` before profiles list loads. */
export function readInitialDraftChatProfileId(input: {
  currentOrgId?: string | null;
  currentProfileId?: string | null;
  search: string;
  orgId?: string | null;
  routeProfileId?: string | null;
}): string {
  if (
    input.orgId &&
    input.currentOrgId !== undefined &&
    input.currentOrgId !== input.orgId
  ) {
    return "";
  }

  if (input.currentProfileId !== undefined && input.currentProfileId !== null) {
    return input.currentProfileId;
  }

  if (input.routeProfileId) {
    return input.routeProfileId;
  }

  return (
    readRequestedProfileFromNewChatSearch(input.search) ??
    readStoredActiveChatProfileId(input.orgId) ??
    ""
  );
}

/** Profile id for Recents — URL when present, else live chat state / storage / default. */
export function resolveRecentChatsProfileId(input: {
  search: string;
  profiles: ReadonlyArray<{ id: string }>;
  liveChatProfileId?: string | null;
  orgId?: string | null;
}): string | null {
  const fromUrl = new URLSearchParams(input.search).get("profile");

  return (
    pickKnownProfileId(
      input.profiles,
      fromUrl,
      input.liveChatProfileId,
      readStoredActiveChatProfileId(input.orgId)
    ) ?? resolveDefaultProfileId(input.profiles)
  );
}

export function resolveDefaultProfileId(
  profiles: ReadonlyArray<{ id: string }>
): string | null {
  if (profiles.length === 0) {
    return null;
  }

  return (
    profiles.find((profile) => profile.id === "default")?.id ?? profiles[0]!.id
  );
}

export function isProfilesPath(
  pathname: string,
  profilesPath = "/profiles"
): boolean {
  return pathname === profilesPath || pathname.startsWith(`${profilesPath}/`);
}

/** Profile id for `/profiles` — URL when present, else live chat state / storage / default. */
export function resolveProfilesPageProfileId(input: {
  search: string;
  profiles: ReadonlyArray<{ id: string }>;
  liveChatProfileId?: string | null;
}): string | null {
  const fromUrl = new URLSearchParams(input.search).get("profile");

  return (
    pickKnownProfileId(
      input.profiles,
      fromUrl,
      input.liveChatProfileId,
      readStoredActiveChatProfileId()
    ) ?? resolveDefaultProfileId(input.profiles)
  );
}

/** Profile id for sidebar rail highlight — URL when present, else live chat state / storage. */
export function resolveActiveProfileIdFromLocation(input: {
  pathname: string;
  search: string;
  profiles: ReadonlyArray<{ id: string }>;
  liveChatProfileId?: string | null;
  profilesPath?: string;
}): string | null {
  const {
    pathname,
    search,
    profiles,
    liveChatProfileId,
    profilesPath = "/profiles",
  } = input;

  const isKnownProfile = (
    profileId: string | null | undefined
  ): profileId is string =>
    Boolean(profileId && profiles.some((profile) => profile.id === profileId));

  if (isProfilesPath(pathname, profilesPath)) {
    return resolveProfilesPageProfileId({
      liveChatProfileId,
      profiles,
      search,
    });
  }

  const fromSessionPath = chatProfileIdFromPath(pathname);

  if (isKnownProfile(fromSessionPath)) {
    return fromSessionPath;
  }

  const fromNewChat = readRequestedProfileFromNewChatSearch(search);

  if (isKnownProfile(fromNewChat)) {
    return fromNewChat;
  }

  if (pathname === buildChatBasePath()) {
    if (isKnownProfile(liveChatProfileId)) {
      return liveChatProfileId;
    }

    const stored = readStoredActiveChatProfileId();

    if (isKnownProfile(stored)) {
      return stored;
    }

    return resolveDefaultProfileId(profiles);
  }

  if (isKnownProfile(liveChatProfileId)) {
    return liveChatProfileId;
  }

  const stored = readStoredActiveChatProfileId();

  if (isKnownProfile(stored)) {
    return stored;
  }

  return null;
}

export function buildChatPath(profileId: string, sessionId: string): string {
  return `/chat/${encodeURIComponent(profileId)}/${encodeURIComponent(sessionId)}`;
}

export function parseChatRouteParams(params: {
  profileId?: string;
  sessionId?: string;
}): RequestedChatSession | null {
  const { profileId, sessionId } = params;

  if (!(profileId && sessionId)) {
    return null;
  }

  return { profileId, sessionId };
}

export interface ChatListItem {
  artifactStreaming?: boolean;
  content: string;
  createdAt?: string;
  documents?: DisplayDocument[];
  /** Client-only: turn failed (e.g. upstream 429); not part of server history. */
  failed?: boolean;
  /** Client-only: the failed turn's error code, when the page can offer a fix. */
  failedCode?: string;
  /** Client-only: the model selection the failed turn ran on. */
  failedModel?: string;
  /** Client-only: the server ended the turn, so text saved after the prompt is cut off. */
  failedOnServer?: boolean;
  historyIndex?: number;
  id: string;
  imageAttachments?: Array<{
    url?: string;
    mediaType: string;
    description?: string | null;
  }>;
  images?: Array<{ url: string; mediaType: string }>;
  promptId?: string;
  /** Client-only: the model request after this message runs a second time. */
  providerRetrying?: boolean;
  questionnaireAnswers?: AgentQuestionAnswer[];
  role: "user" | "assistant" | "tool";
  streaming?: boolean;
  /** Live status from a running sub-agent child loop (e.g. "Reading SOUL.md"). */
  subAgentActivity?: string;
  /** The child chat a running sub_agent call goes to, before its result names it. */
  subAgentSessionId?: string;
  thinking?: string;
  thinkingDurationMs?: number;
  thinkingStreaming?: boolean;
  tool?: string;
  toolCallId?: string;
  toolCompletedAt?: number;
  toolGroupId?: string;
  /** Images the tool returned, as display URLs. */
  toolImages?: Array<{ mediaType: string; url: string }>;
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- This dictionary holds external JSON keys until the boundary parser validates each value.
  toolInput?: Record<string, unknown>;
  toolInputAccumulatedJson?: string;
  toolResult?: unknown;
  toolStartedAt?: number;
  toolStatus?: "running" | "done";
  /** Tokens and cost of the LLM call(s) behind this reply; tool-call-only messages fold into the next visible one. */
  usage?: ChatUsage;
}

/** Survives reload so a failed web turn keeps a Retry affordance. */
export interface FailedChatTurn {
  code?: string;
  error: string;
  failedOnServer?: boolean;
  /** The `provider::model` selection the turn ran on. */
  model?: string;
  /** Sent with `/plan`: a retry must plan too, not change files. */
  planMode?: boolean;
  promptId?: string;
  text: string;
}

const FAILED_CHAT_TURN_STORAGE_PREFIX = "nakama:failed-chat-turn:";

export function storeFailedChatTurn(
  sessionId: string,
  turn: FailedChatTurn
): void {
  if (typeof localStorage === "undefined") {
    return;
  }

  localStorage.setItem(
    `${FAILED_CHAT_TURN_STORAGE_PREFIX}${sessionId}`,
    JSON.stringify(turn)
  );
}

export function readFailedChatTurn(sessionId: string): FailedChatTurn | null {
  if (typeof localStorage === "undefined") {
    return null;
  }

  const raw = localStorage.getItem(
    `${FAILED_CHAT_TURN_STORAGE_PREFIX}${sessionId}`
  );

  if (!raw) {
    return null;
  }

  try {
    // SAFETY: JSON.parse returns the values checked by the validation that follows.
    const parsed = JSON.parse(raw) as Partial<FailedChatTurn>;
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- This guard validates decoded external data before the caller uses the domain value.
    const text = typeof parsed.text === "string" ? parsed.text : "";
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- This guard validates decoded external data before the caller uses the domain value.
    const error = typeof parsed.error === "string" ? parsed.error.trim() : "";
    const promptId = readRawString(parsed.promptId);

    if (!((text.trim() || promptId) && error)) {
      return null;
    }

    const turn: FailedChatTurn = {
      code: readRawString(parsed.code) ?? undefined,
      error,
      text,
    };

    if (promptId) {
      turn.promptId = promptId;
    }

    if (parsed.failedOnServer === true) {
      turn.failedOnServer = true;
    }

    const model = readRawString(parsed.model);

    if (model) {
      turn.model = model;
    }

    if (parsed.planMode === true) {
      turn.planMode = true;
    }

    return turn;
  } catch {
    return null;
  }
}

export function clearFailedChatTurn(sessionId: string): void {
  if (typeof localStorage === "undefined") {
    return;
  }

  localStorage.removeItem(`${FAILED_CHAT_TURN_STORAGE_PREFIX}${sessionId}`);
}

export function sessionStorageKey(profileId: string): string {
  return `nakama:session:${profileId}`;
}

export function lastChatModelStorageKey(profileId: string): string {
  return `nakama:last-model:${profileId}`;
}

/**
 * The model the user last picked by hand, per profile. A new chat resumes it
 * instead of snapping back to the profile default.
 */
export function readLastChatModel(profileId: string): string | null {
  if (typeof localStorage === "undefined" || !profileId) {
    return null;
  }

  return (
    localStorage.getItem(lastChatModelStorageKey(profileId))?.trim() || null
  );
}

/** A falsy selection forgets the pick. */
export function writeLastChatModel(
  profileId: string,
  selection: string | null
): void {
  if (typeof localStorage === "undefined" || !profileId) {
    return;
  }

  const key = lastChatModelStorageKey(profileId);

  if (selection) {
    localStorage.setItem(key, selection);
  } else {
    localStorage.removeItem(key);
  }
}

/**
 * Which channels the history panel lists. Total over `AgentChannel`, so a new
 * channel fails the typecheck here rather than dropping out of the list in
 * silence, and the list itself is derived so the two cannot disagree.
 */
const HISTORY_SESSION_CHANNEL = {
  automation: false,
  cli: false,
  code: false,
  discord: true,
  slack: true,
  subagent: false,
  task: false,
  teams: true,
  telegram: true,
  web: true,
  whatsapp: true,
} as const satisfies Record<AgentChannel, boolean>;

export const HISTORY_SESSION_CHANNELS: readonly AgentChannel[] =
  AGENT_CHANNELS.filter((channel) => HISTORY_SESSION_CHANNEL[channel]);

/**
 * Which listed channels are read only in the web UI. Separate from the list
 * above because it is a separate decision: `web` is listed and writable.
 */
const READ_ONLY_SESSION_CHANNEL = {
  automation: false,
  cli: false,
  code: false,
  discord: true,
  slack: true,
  subagent: false,
  task: false,
  teams: true,
  telegram: true,
  web: false,
  whatsapp: true,
} as const satisfies Record<AgentChannel, boolean>;

/**
 * Text-only prompts that already live in server history are the ones Edit can
 * branch and resend. Attachments and unsent/failed turns have no history index
 * to branch from.
 */
export function isEditableUserMessage(message: ChatListItem): boolean {
  return (
    message.role === "user" &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- This guard validates decoded external data before the caller uses the domain value.
    typeof message.historyIndex === "number" &&
    !message.failed &&
    !message.questionnaireAnswers?.length &&
    !message.images?.length &&
    !message.imageAttachments?.length &&
    !message.documents?.length &&
    message.content.trim().length > 0
  );
}

export function isReadOnlySessionChannel(channel: AgentChannel): boolean {
  return READ_ONLY_SESSION_CHANNEL[channel];
}

export function formatSessionChannelLabel(channel: AgentChannel): string {
  switch (channel) {
    case "telegram":
      return "Telegram";
    case "whatsapp":
      return "WhatsApp";
    case "discord":
      return "Discord";
    case "slack":
      return "Slack";
    case "teams":
      return "Microsoft Teams";
    case "web":
      return "Web";
    default:
      return channel;
  }
}

type JsonToolResult =
  | string
  | number
  | boolean
  | null
  | JsonToolResult[]
  | { [key: string]: JsonToolResult };

function parseToolResult(content: string): JsonToolResult {
  try {
    // SAFETY: JSON.parse returns the values checked by the validation that follows.
    return JSON.parse(content) as JsonToolResult;
  } catch {
    return content;
  }
}

export function chatMessagesToListItems(
  messages: ChatMessage[],
  messageMeta: SessionMessageMeta[] = []
): ChatListItem[] {
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- This dictionary holds external JSON keys until the boundary parser validates each value.
  const toolInputs = new Map<string, Record<string, unknown>>();

  for (const message of messages) {
    if (message.role !== "assistant") {
      continue;
    }

    for (const call of message.toolCalls ?? []) {
      toolInputs.set(call.id, call.arguments);
    }
  }

  const items: ChatListItem[] = [];
  const hydratedToolCallIds = new Set<string>();
  const persistedWebSearchToolIds = new Set<string>();
  // Tool-call-only assistant messages are not rendered, so their usage rides
  // along to the next rendered assistant message in the turn.
  let carriedUsage: ChatUsage | undefined;

  for (const message of messages) {
    if (message.role === "tool" && message.name === WEB_SEARCH_TOOL_NAME) {
      persistedWebSearchToolIds.add(message.toolCallId);
    }
  }

  for (const [index, message] of messages.entries()) {
    const meta = messageMeta[index];

    if (message.role === "user") {
      const content = message.content;
      const text = stripImageDescriptionsFromDisplayText(content);
      const images = userContentToDisplayImages(content);
      const imageAttachments = userContentToDisplayImageAttachments(content);
      const documents = userContentToDisplayDocuments(content);

      const questionnaireAnswers =
        // oxlint-disable-next-line anti-slop/no-runtime-typeof -- This guard validates decoded external data before the caller uses the domain value.
        typeof content === "string"
          ? parseAgentQuestionnaireAnswersMessage(content)
          : // oxlint-disable-next-line anti-slop/no-conditional-empty-object-spread -- This optional field must stay absent when no value exists to preserve the wire payload contract.
            null;

      // oxlint-disable-next-line anti-slop/no-conditional-empty-object-spread -- This optional field must stay absent when no value exists to preserve the wire payload contract.

      // oxlint-disable-next-line anti-slop/no-conditional-empty-object-spread -- This optional field must stay absent when no value exists to preserve the wire payload contract.
      const item: ChatListItem = {
        content: text,
        createdAt: meta?.createdAt,
        historyIndex: index,
        id: `history-${index}`,
        role: "user",
      };

      if (images.length > 0) {
        item.images = images;
      }

      if (imageAttachments.length > 0) {
        item.imageAttachments = imageAttachments;
      }

      if (documents.length > 0) {
        item.documents = documents;
      }

      if (message.promptId) {
        item.promptId = message.promptId;
      }

      if (questionnaireAnswers) {
        item.questionnaireAnswers = questionnaireAnswers;
      }

      items.push(item);
      continue;
    }

    if (message.role === "assistant") {
      // The steps it covers are still shown, so this summary is only for the
      // model. A summary at the start stands in for removed messages.
      if (message.summary && index > 0) {
        continue;
      }

      for (const block of extractWebSearchBlocksFromProviderContent(
        message.providerContent
      )) {
        if (
          hydratedToolCallIds.has(block.toolCallId) ||
          persistedWebSearchToolIds.has(block.toolCallId)
        ) {
          continue;
        }

        hydratedToolCallIds.add(block.toolCallId);
        items.push({
          content: `${WEB_SEARCH_TOOL_NAME} completed`,
          createdAt: meta?.createdAt,
          historyIndex: index,
          id: block.toolCallId,
          role: "tool",
          tool: WEB_SEARCH_TOOL_NAME,
          toolCallId: block.toolCallId,
          toolInput: block.query ? { query: block.query } : undefined,
          toolResult: block.result,
          toolStatus: "done",
        });
      }

      if (!message.content.trim() && message.toolCalls?.length) {
        carriedUsage = addChatUsage(carriedUsage, message.usage);
        continue;
      }

      const thinking = extractThinkingFromAssistantMessage(message);
      const usage = addChatUsage(carriedUsage, message.usage);
      // oxlint-disable-next-line anti-slop/no-conditional-empty-object-spread -- This optional field must stay absent when no value exists to preserve the wire payload contract.
      carriedUsage = undefined;

      const item: ChatListItem = {
        content: message.content,
        createdAt: meta?.createdAt,
        historyIndex: index,
        id: `history-${index}`,
        role: "assistant",
      };

      if (thinking) {
        item.thinking = thinking;

        if (message.thinkingDurationMs !== undefined) {
          item.thinkingDurationMs = message.thinkingDurationMs;
        }
      }

      if (usage) {
        item.usage = usage;
      }

      items.push(item);
      continue;
    }

    if (message.role === "tool") {
      hydratedToolCallIds.add(message.toolCallId);
      items.push({
        content: `${message.name} completed`,
        createdAt: meta?.createdAt,
        historyIndex: index,
        id: message.toolCallId,
        role: "tool",
        tool: message.name,
        toolCallId: message.toolCallId,
        toolCompletedAt: message.toolCompletedAt,
        toolGroupId: message.toolGroupId,
        toolImages: message.attachments?.flatMap((part) => {
          // Stored tool images are `image_ref`; inline `image` is the fallback.
          if (part.type === "image_ref") {
            return [
              {
                mediaType: part.mediaType,
                url: `/v1/attachments/${encodeURIComponent(part.attachmentId)}/content`,
              },
            ];
          }

          return part.type === "image"
            ? [
                {
                  mediaType: part.mediaType,
                  url: `data:${part.mediaType};base64,${part.data}`,
                },
              ]
            : [];
        }),
        toolInput: toolInputs.get(message.toolCallId),
        toolResult: parseToolResult(message.content),
        toolStartedAt: message.toolStartedAt,
        toolStatus: "done",
      });
    }
  }

  return items;
}

export function formatSessionTimestamp(value: string): string {
  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    // Never echo unparsed input into the UI (session startedAt is API-controlled).
    return "Unknown time";
  }

  return date.toLocaleString(undefined, {
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    month: "short",
  });
}

/** The time today, the weekday in the last week, else the date. */
export function formatChatListTime(value: string, now = new Date()): string {
  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return "";
  }

  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit",
    });
  }

  const daysAgo = (now.getTime() - date.getTime()) / 86_400_000;

  return date.toLocaleDateString(
    undefined,
    daysAgo < 6 ? { weekday: "short" } : { day: "numeric", month: "short" }
  );
}

export function formatSessionRelativeTime(value: string): string {
  return formatRelativeTime(value, "past");
}

export function formatFutureRelativeTime(value: string): string {
  return formatRelativeTime(value, "future");
}

function formatRelativeTime(value: string, tense: "past" | "future"): string {
  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return "Unknown time";
  }

  const deltaMs =
    tense === "future"
      ? date.getTime() - Date.now()
      : Date.now() - date.getTime();

  if (tense === "future" && deltaMs <= 0) {
    return formatSessionTimestamp(value);
  }

  const seconds = Math.max(0, Math.round(deltaMs / 1000));

  if (seconds < 60) {
    return tense === "future" ? "in less than a minute" : "just now";
  }

  const minutes = Math.round(seconds / 60);

  if (minutes < 60) {
    return tense === "future" ? `in ${minutes}m` : `${minutes}m ago`;
  }

  const hours = Math.round(minutes / 60);

  if (hours < 24) {
    return tense === "future" ? `in ${hours}h` : `${hours}h ago`;
  }

  const days = Math.round(hours / 24);

  if (days < 7) {
    return tense === "future" ? `in ${days}d` : `${days}d ago`;
  }

  return formatSessionTimestamp(value);
}

const BROWSER_PATTERNS: [RegExp, string][] = [
  [/Edg\//, "Edge"],
  [/OPR\//, "Opera"],
  [/Firefox\//, "Firefox"],
  [/Chrome\//, "Chrome"],
  [/Safari\//, "Safari"],
];

const OS_PATTERNS: [RegExp, string][] = [
  [/iPhone|iPad/, "iOS"],
  [/Android/, "Android"],
  [/Mac OS X|Macintosh/, "macOS"],
  [/Windows/, "Windows"],
  [/CrOS/, "ChromeOS"],
  [/Linux/, "Linux"],
];

/** "Chrome on macOS" from a User-Agent, so two sessions can be told apart. */
export function describeDevice(userAgent: string | null): string {
  if (!userAgent) {
    return "Unknown browser";
  }

  const browser = BROWSER_PATTERNS.find(([pattern]) =>
    pattern.test(userAgent)
  )?.[1];

  const os = OS_PATTERNS.find(([pattern]) => pattern.test(userAgent))?.[1];

  if (browser && os) {
    return `${browser} on ${os}`;
  }

  return browser ?? os ?? "Unknown browser";
}

/** A chat opened again shows from memory first. Never written to disk. */
const CHAT_CACHE_MAX_CHATS = 10;

const CHAT_CACHE_MAX_CHARS = 16_000_000;

const CHAT_CACHE_TTL_MS = 5 * 60 * 1000;

export function readCachedChat(
  queryClient: QueryClient,
  queryKey: ReturnType<typeof queryKeys.chatMessages>
): SessionMessagesResponse | undefined {
  const cached = queryClient.getQueryState<SessionMessagesResponse>(queryKey);

  return cached && Date.now() - cached.dataUpdatedAt < CHAT_CACHE_TTL_MS
    ? cached.data
    : undefined;
}

/** Returns the cached object itself when the server sent the same chat again. */
export function cacheChat(
  queryClient: QueryClient,
  queryKey: ReturnType<typeof queryKeys.chatMessages>,
  stored: SessionMessagesResponse
): SessionMessagesResponse {
  const cache = queryClient.getQueryCache();
  const previous = cache.find<SessionMessagesResponse>({ queryKey });
  const chat = replaceEqualDeep(previous?.state.data, stored);

  const chars =
    previous && chat === previous.state.data
      ? previous.meta?.chars
      : JSON.stringify(chat).length;

  // A new entry starts its expiry again and goes to the end of the list.
  queryClient.removeQueries({ exact: true, queryKey });
  cache
    .build(queryClient, {
      gcTime: CHAT_CACHE_TTL_MS,
      meta: { chars },
      queryKey,
    })
    .setData(chat);

  let count = 0;
  let total = 0;

  for (const query of cache.findAll({ queryKey: [queryKey[0]] }).reverse()) {
    const size = Number(query.meta?.chars);

    if (count < CHAT_CACHE_MAX_CHATS && total + size <= CHAT_CACHE_MAX_CHARS) {
      count += 1;
      total += size;
    } else {
      cache.remove(query);
    }
  }

  return chat;
}

export function forgetChat(queryClient: QueryClient, sessionId: string): void {
  queryClient.removeQueries({
    predicate: ({ queryKey }) =>
      queryKey[0] === "chatMessages" && queryKey.at(-1) === sessionId,
  });
}
