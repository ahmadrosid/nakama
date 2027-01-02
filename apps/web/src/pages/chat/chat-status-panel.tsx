import type {
  AgentChannel,
  McpServerSummary,
  ProfileSummary,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { cn } from "@nakama/ui/utils";
import { useQuery } from "@tanstack/react-query";
import {
  AiBrain01Icon,
  ArrowDown01Icon,
  File01Icon,
  Message01Icon,
  Plug01Icon,
} from "hugeicons-react";
import {
  createContext,
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link } from "react-router-dom";
import { useArtifactAttachmentPreviewPanel } from "@/components/chat/use-artifact-attachment-preview-panel";
import { ProfileAvatar } from "@/components/ProfileAvatar";
import { CodeArtifactSessionContext } from "@/context/chat-attachment-panel-context-shared";
import { useAuth } from "@/context/use-auth";
import { useChatAttachmentPanel } from "@/context/use-chat-attachment-panel";
import { useProfileQuery } from "@/hooks/use-app-queries";
import {
  profileComposioToolkitsQueryOptions,
  useComposioToolkits,
} from "@/hooks/use-composio";
import {
  type ChatArtifactRef,
  extractTurnArtifacts,
} from "@/lib/chat-artifacts";
import {
  type ChatContextUsage,
  contextUsageRatio,
  contextUsageSegments,
  formatTokenCountDetailed,
} from "@/lib/chat-context-usage";
import {
  type ChatListItem,
  formatSessionChannelLabel,
} from "@/lib/chat-history";
import { groupMessagesIntoTurns } from "@/lib/chat-message-turns";
import { isMacPlatform, isPrimaryKey } from "@/lib/code-mode";
import { PAGE_PATHS } from "@/lib/navigation";
import { canManageAgent } from "@/lib/profiles";

// Only code chats have a pull request, so other chats do not load its code.
const ChatStatusPullRequest = lazy(async () => ({
  default: (await import("@/pages/chat/chat-status-pull-request"))
    .ChatStatusPullRequest,
}));

/** One card of the status panel. The title toggles the body. */
export function ChatStatusSection({
  aside,
  children,
  defaultOpen = true,
  title,
}: {
  aside?: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
  title: string;
}) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <section className="border-border/50 border-b py-4 last:border-b-0">
      <div className="flex items-center justify-between gap-2">
        <button
          aria-expanded={open}
          className="-mx-1 flex items-center gap-1 rounded-md px-1 font-medium text-sm hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => setOpen((current) => !current)}
          type="button"
        >
          {title}
          <ArrowDown01Icon
            aria-hidden
            className={cn(
              "size-3.5 text-muted-foreground transition-transform",
              !open && "-rotate-90"
            )}
          />
        </button>
        {aside}
      </div>
      {open ? <ul className="mt-2 flex flex-col gap-0.5">{children}</ul> : null}
    </section>
  );
}

export function ChatStatusRow({
  children,
  icon,
  trailing,
}: {
  children: ReactNode;
  icon: ReactNode;
  trailing?: ReactNode;
}) {
  return (
    <li className="flex min-h-7 items-center gap-2.5 text-sm">
      <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {trailing}
    </li>
  );
}

function mcpStatusDotClass(server: McpServerSummary) {
  if (!server.enabled) {
    return "bg-muted-foreground/40";
  }

  if (server.status === "connected") {
    return "bg-emerald-500";
  }

  return server.status === "error"
    ? "bg-destructive"
    : "bg-muted-foreground/40";
}

/** Chat state the status panel shows. */
export interface ChatStatusData {
  busy: boolean;
  channel: AgentChannel;
  contextUsage: ChatContextUsage | null;
  messages: ChatListItem[];
  modelLabel: ReactNode;
  profile: ProfileSummary | undefined;
  profileId: string;
}

interface ChatStatusSelection {
  artifact: ChatArtifactRef;
  /** Bumped on every click, so a second click on the same file opens it again. */
  nonce: number;
}

interface ChatStatusContextValue {
  clear: () => void;
  data: ChatStatusData;
  select: (artifact: ChatArtifactRef) => void;
  selection: ChatStatusSelection | null;
}

const ChatStatusContext = createContext<ChatStatusContextValue | null>(null);

function useChatStatus(): ChatStatusContextValue {
  const context = useContext(ChatStatusContext);

  if (!context) {
    throw new Error("useChatStatus must be used within ChatStatusProvider");
  }

  return context;
}

/**
 * Gives the status panel live chat state. It wraps the attachment panel
 * provider, so the panel body reads it directly instead of being re-sent.
 */
export function ChatStatusProvider({
  children,
  data,
}: {
  children: ReactNode;
  data: ChatStatusData;
}) {
  const [selection, setSelection] = useState<ChatStatusSelection | null>(null);
  const clear = useCallback(() => setSelection(null), []);

  const select = useCallback(
    (artifact: ChatArtifactRef) =>
      setSelection((current) => ({
        artifact,
        nonce: (current?.nonce ?? 0) + 1,
      })),
    []
  );

  const value = useMemo(
    () => ({ clear, data, select, selection }),
    [clear, data, select, selection]
  );

  return (
    <ChatStatusContext.Provider value={value}>
      {children}
    </ChatStatusContext.Provider>
  );
}

function artifactKey(artifact: ChatArtifactRef) {
  return `${artifact.ownerProfileId ?? ""}:${artifact.path}`;
}

/** Newest first, one entry per file, read turn by turn like the transcript. */
function collectArtifacts(messages: ChatListItem[]) {
  const byKey = new Map<string, ChatArtifactRef>();

  for (const turn of groupMessagesIntoTurns(messages).reverse()) {
    if (turn.kind === "user") {
      continue;
    }

    const turnArtifacts = extractTurnArtifacts(
      turn.messages.map(({ message }) => message)
    );

    for (const artifact of turnArtifacts.reverse()) {
      const key = artifactKey(artifact);

      if (!byKey.has(key)) {
        byKey.set(key, artifact);
      }
    }
  }

  return [...byKey.values()];
}

/**
 * Owns the preview of a file picked in Outputs. It lives beside the chat, not
 * in the status panel, so it stays mounted (and keeps loading the file) after
 * the preview replaces the status panel.
 */
export function ChatStatusArtifactOpener() {
  const { clear, data, selection } = useChatStatus();

  if (!selection) {
    return null;
  }

  return (
    <ChatStatusArtifactPreview
      artifact={selection.artifact}
      key={`${artifactKey(selection.artifact)}:${selection.nonce}`}
      onClosed={clear}
      profileId={data.profileId}
    />
  );
}

function ChatStatusArtifactPreview({
  artifact,
  onClosed,
  profileId,
}: {
  artifact: ChatArtifactRef;
  onClosed: () => void;
  profileId: string;
}) {
  const { activeId } = useChatAttachmentPanel();
  const id = `chat-status:${artifactKey(artifact)}`;
  const requestedRef = useRef(false);
  const shownRef = useRef(false);

  const { openPanel } = useArtifactAttachmentPreviewPanel({
    artifact,
    id,
    profileId: artifact.ownerProfileId ?? profileId,
  });

  useEffect(() => {
    if (!requestedRef.current) {
      requestedRef.current = true;
      openPanel();
    }
  });

  // Unmount once the preview is closed or replaced.
  useEffect(() => {
    if (activeId === id) {
      shownRef.current = true;
    } else if (shownRef.current) {
      onClosed();
    }
  }, [activeId, id, onClosed]);

  return null;
}

function ChatStatusArtifactRow({ artifact }: { artifact: ChatArtifactRef }) {
  const { select } = useChatStatus();
  const type = artifact.filename.split(".").pop()?.toUpperCase();

  return (
    <li>
      <button
        className="-mx-1.5 flex min-h-7 w-[calc(100%+0.75rem)] items-center gap-2.5 rounded-md px-1.5 text-left text-sm hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => select(artifact)}
        type="button"
      >
        <File01Icon
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground"
        />
        <span className="min-w-0 flex-1 truncate">{artifact.filename}</span>
        {type ? (
          <span className="shrink-0 text-muted-foreground text-xs">{type}</span>
        ) : null}
      </button>
    </li>
  );
}

const CHAT_STATUS_PANEL_ID = "chat-status";

function useChatStatusPanel() {
  const { activeId, hide, show } = useChatAttachmentPanel();
  const open = activeId === CHAT_STATUS_PANEL_ID;

  const toggle = () => {
    if (open) {
      hide(CHAT_STATUS_PANEL_ID);

      return;
    }

    show({
      bodyClassName: "flex flex-col px-4 py-0",
      content: <ChatStatusBody />,
      fixedWidth: 340,
      id: CHAT_STATUS_PANEL_ID,
      title: "Status",
    });
  };

  return { open, toggle };
}

/** Cmd+Shift+S (Ctrl+Shift+S off a Mac) opens and closes the status panel. */
export function ChatStatusShortcut() {
  const { toggle } = useChatStatusPanel();

  const onShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      !isPrimaryKey(event) ||
      event.altKey ||
      !event.shiftKey ||
      // The physical key, so other keyboard layouts work too.
      event.code !== "KeyS" ||
      (event.target instanceof Element &&
        event.target.closest('[role="dialog"], [role="alertdialog"]'))
    ) {
      return;
    }

    // Capture phase, so it works while the terminal has the keys.
    event.preventDefault();
    event.stopPropagation();

    // A held key repeats keydown; toggle once per press.
    if (!event.repeat) {
      toggle();
    }
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => onShortcut(event);

    window.addEventListener("keydown", onKeyDown, true);

    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  return null;
}

/** LayoutListIcon of Hugeicons 4, which `hugeicons-react` does not have. */
function LayoutListIcon() {
  return (
    <svg
      aria-hidden="true"
      className="size-4"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeWidth="1.5"
      viewBox="0 0 24 24"
    >
      <path d="M11.996 5H21.996" />
      <path d="M11.996 9H17.996" />
      <path d="M11.996 15H21.996" />
      <path d="M11.996 19H17.996" />
      <path d="M1.99603 7C1.99603 6.06812 1.99603 5.60218 2.14827 5.23463C2.35126 4.74458 2.74061 4.35523 3.23067 4.15224C3.59821 4 4.06415 4 4.99603 4C5.92792 4 6.39386 4 6.7614 4.15224C7.25146 4.35523 7.6408 4.74458 7.84379 5.23463C7.99603 5.60218 7.99603 6.06812 7.99603 7C7.99603 7.93188 7.99603 8.39782 7.84379 8.76537C7.6408 9.25542 7.25146 9.64477 6.7614 9.84776C6.39386 10 5.92792 10 4.99603 10C4.06415 10 3.59821 10 3.23067 9.84776C2.74061 9.64477 2.35126 9.25542 2.14827 8.76537C1.99603 8.39782 1.99603 7.93188 1.99603 7Z" />
      <path d="M1.99603 17C1.99603 16.0681 1.99603 15.6022 2.14827 15.2346C2.35126 14.7446 2.74061 14.3552 3.23067 14.1522C3.59821 14 4.06415 14 4.99603 14C5.92792 14 6.39386 14 6.7614 14.1522C7.25146 14.3552 7.6408 14.7446 7.84379 15.2346C7.99603 15.6022 7.99603 16.0681 7.99603 17C7.99603 17.9319 7.99603 18.3978 7.84379 18.7654C7.6408 19.2554 7.25146 19.6448 6.7614 19.8478C6.39386 20 5.92792 20 4.99603 20C4.06415 20 3.59821 20 3.23067 19.8478C2.74061 19.6448 2.35126 19.2554 2.14827 18.7654C1.99603 18.3978 1.99603 17.9319 1.99603 17Z" />
    </svg>
  );
}

/**
 * Opens the chat status in the right side panel: agent, model and channel,
 * context use, MCP servers and files the agent made.
 */
export function ChatStatusButton() {
  const { open, toggle } = useChatStatusPanel();

  return (
    <Button
      aria-keyshortcuts={isMacPlatform() ? "Shift+Meta+S" : "Control+Shift+S"}
      aria-label="Chat status"
      aria-pressed={open}
      className={cn(
        "text-muted-foreground",
        open && "bg-accent text-foreground"
      )}
      onClick={() => toggle()}
      size="icon-sm"
      title={`Status (${isMacPlatform() ? "⇧⌘S" : "Ctrl+Shift+S"})`}
      variant="ghost"
    >
      <LayoutListIcon />
    </Button>
  );
}

/**
 * The agent's Composio apps and whether this user has signed in to each.
 * Members who cannot manage the agent get no list, so they see only MCP.
 */
function useAgentComposioApps(profileId: string, canManage: boolean) {
  // The agent's app list is manager-only; members would get a 403.
  const assignments =
    useQuery({
      ...profileComposioToolkitsQueryOptions(profileId),
      enabled: canManage,
    }).data?.assignments ?? [];

  const composio = useComposioToolkits({
    enabled: assignments.length > 0,
  }).data;

  return assignments.map((assignment) => {
    const orgToolkit = composio?.orgToolkits.find(
      (item) => item.id === assignment.toolkitId
    );

    const catalogItem = composio?.catalog.find(
      (item) => item.slug === assignment.toolkitSlug
    );

    return {
      connected:
        composio?.userConnections.some(
          (item) =>
            item.toolkitId === assignment.toolkitId &&
            item.status === "connected"
        ) ?? false,
      id: assignment.toolkitId,
      logoUrl: catalogItem?.logoUrl,
      name:
        catalogItem?.name ?? orgToolkit?.displayName ?? assignment.toolkitSlug,
    };
  });
}

/** The agent's MCP servers and Composio apps. */
function ChatStatusConnectors({ profileId }: { profileId: string }) {
  const { activeOrg, user } = useAuth();
  const detail = useProfileQuery(profileId);
  const servers = detail.data?.mcpServers ?? [];

  const apps = useAgentComposioApps(
    profileId,
    canManageAgent(detail.data, user, activeOrg)
  );

  return (
    <ChatStatusSection title="Connectors">
      {servers.length === 0 && apps.length === 0 ? (
        <li className="text-muted-foreground text-sm">
          {detail.isPending ? "Loading…" : "No connectors"}
        </li>
      ) : null}
      {apps.map((app) => (
        <ChatStatusRow
          icon={
            app.logoUrl ? (
              <img
                alt=""
                className="size-4 object-contain"
                decoding="async"
                src={app.logoUrl}
              />
            ) : (
              <Plug01Icon aria-hidden className="size-4" />
            )
          }
          key={app.id}
          trailing={
            <span
              className={cn(
                "size-2 shrink-0 rounded-full",
                app.connected ? "bg-emerald-500" : "bg-muted-foreground/40"
              )}
              title={app.connected ? "connected" : "not connected"}
            />
          }
        >
          {app.name}
        </ChatStatusRow>
      ))}
      {servers.length === 0
        ? null
        : servers.map((server) => (
            <ChatStatusRow
              icon={<Plug01Icon aria-hidden className="size-4" />}
              key={server.id}
              trailing={
                <span
                  className={cn(
                    "size-2 shrink-0 rounded-full",
                    mcpStatusDotClass(server)
                  )}
                  title={server.enabled ? server.status : "disabled"}
                />
              }
            >
              {server.name}
            </ChatStatusRow>
          ))}
    </ChatStatusSection>
  );
}

/** The chat's agent. Opens the agent page for a user who can manage the agent. */
function ChatStatusAgentRow({
  profile,
}: {
  profile: ProfileSummary | undefined;
}) {
  const { activeOrg, user } = useAuth();
  const icon = profile ? <ProfileAvatar profile={profile} size="xxs" /> : null;

  if (!(profile && canManageAgent(profile, user, activeOrg))) {
    return (
      <ChatStatusRow icon={icon}>{profile?.name ?? "Agent"}</ChatStatusRow>
    );
  }

  return (
    <li>
      <Link
        className="-mx-1.5 flex min-h-7 items-center gap-2.5 rounded-md px-1.5 text-sm hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        to={`${PAGE_PATHS.profiles}?profile=${encodeURIComponent(profile.id)}`}
      >
        <span className="flex size-4 shrink-0 items-center justify-center">
          {icon}
        </span>
        <span className="min-w-0 flex-1 truncate">{profile.name}</span>
      </Link>
    </li>
  );
}

function ChatStatusBody() {
  const {
    data: {
      busy,
      channel,
      contextUsage,
      messages,
      modelLabel,
      profile,
      profileId,
    },
  } = useChatStatus();

  // Files are listed from finished turns only, so a streaming reply does not
  // re-scan the whole chat on every token.
  const [settledMessages, setSettledMessages] = useState(messages);

  useEffect(() => {
    if (!busy) {
      setSettledMessages(messages);
    }
  }, [busy, messages]);

  const artifacts = useMemo(
    () => collectArtifacts(settledMessages),
    [settledMessages]
  );

  const ratio = contextUsage ? contextUsageRatio(contextUsage) : 0;
  const codeSessionId = useContext(CodeArtifactSessionContext);

  return (
    <>
      {codeSessionId ? (
        <Suspense fallback={null}>
          <ChatStatusPullRequest sessionId={codeSessionId} />
        </Suspense>
      ) : null}

      <ChatStatusSection title="Environment">
        <ChatStatusAgentRow profile={profile} />
        <ChatStatusRow icon={<AiBrain01Icon aria-hidden className="size-4" />}>
          {modelLabel}
        </ChatStatusRow>
        <ChatStatusRow icon={<Message01Icon aria-hidden className="size-4" />}>
          {formatSessionChannelLabel(channel)}
        </ChatStatusRow>
      </ChatStatusSection>

      {contextUsage ? (
        <ChatStatusSection
          aside={
            <span className="flex items-center gap-2 text-muted-foreground text-xs tabular-nums">
              {Math.round(ratio * 100)}%
              <span
                aria-hidden
                className="h-1.5 w-10 overflow-hidden rounded-full bg-muted"
              >
                <span
                  className={cn(
                    "block h-full rounded-full",
                    ratio >= 0.9
                      ? "bg-destructive"
                      : ratio >= 0.75
                        ? "bg-amber-500"
                        : "bg-primary"
                  )}
                  style={{ width: `${Math.max(ratio * 100, 4)}%` }}
                />
              </span>
            </span>
          }
          defaultOpen={false}
          title="Context"
        >
          {contextUsageSegments(contextUsage).map((segment) => (
            <ChatStatusRow
              icon={
                <span
                  aria-hidden
                  className={cn("size-2.5 rounded-[3px]", segment.colorClass)}
                />
              }
              key={segment.id}
              trailing={
                <span className="text-muted-foreground text-xs tabular-nums">
                  {formatTokenCountDetailed(segment.tokens)}
                </span>
              }
            >
              {segment.label}
            </ChatStatusRow>
          ))}
        </ChatStatusSection>
      ) : null}

      <ChatStatusConnectors profileId={profileId} />

      <ChatStatusSection title="Outputs">
        {artifacts.length === 0 ? (
          <li className="text-muted-foreground text-sm">No files yet</li>
        ) : (
          artifacts.map((artifact) => (
            <ChatStatusArtifactRow
              artifact={artifact}
              key={artifactKey(artifact)}
            />
          ))
        )}
      </ChatStatusSection>
    </>
  );
}
