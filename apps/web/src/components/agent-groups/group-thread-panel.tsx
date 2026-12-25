import type { ProfileSummary } from "@nakama/core";
import {
  type AgentGroup,
  type AgentGroupMessage,
  type GroupRoster,
  groupRoster,
} from "@nakama/core/agent-groups";
import type { WorkspaceEntry } from "@nakama/core/contract";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GroupComposer } from "@/components/agent-groups/group-composer";
import {
  markMentions,
  mentionMarkdownComponents,
} from "@/components/agent-groups/group-mentions";
import {
  GroupMessageArtifacts,
  GroupMessageMemoryChanges,
} from "@/components/agent-groups/group-message-files";
import {
  Message,
  MessageContent,
  MessageResponse,
} from "@/components/ai-elements/message";
import { AttachmentDetailPanel } from "@/components/chat/attachment-detail-panel";
import { ThinkingState } from "@/components/chat/ThinkingState";
import { GroupFileViewer } from "@/components/chat/workspace-file-preview";
import { ProfileAvatar } from "@/components/ProfileAvatar";
import type { ArtifactTypeFilter } from "@/components/soul-tools/artifacts-tab-filters";
import { useGroupConversation } from "@/hooks/use-agent-groups";
import { shortenSharedPaths } from "@/lib/agent-group-panels";
import { inferArtifactMimeType } from "@/lib/chat-artifacts";
import { client, formatError } from "@/lib/client";
import {
  type FilesViewMode,
  getStoredFilesViewMode,
} from "@/lib/files-page.shared";
import { queryKeys } from "@/lib/query-keys";
import { ArtifactFolderBreadcrumb } from "@/pages/files/files-artifact-folder-breadcrumb";
import {
  artifactBasename,
  filterWorkspaceEntries,
} from "@/pages/files/files-artifact-folders";
import {
  CompactFileEntry,
  FileEntriesLayout,
  FileEntry,
} from "@/pages/files/files-artifact-list-view";
import { WorkspaceFilesToolbar } from "@/pages/files/files-search-row";

/** A thread is with one agent, so nobody is @mentioned in it. */
const NO_ROSTER = groupRoster({ handles: {}, memberIds: [] }, []);

/** "10:52 PM"; empty when the date does not parse. */
function replyTime(iso: string): string {
  const date = new Date(iso);

  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** The prompt without the @mentions it opens with, which only pick the agent. */
function withoutLeadingMentions(text: string, roster: GroupRoster): string {
  let start = 0;

  for (const range of roster.ranges(text)) {
    if (text.slice(start, range.start).trim()) {
      break;
    }

    start = range.end;
  }

  return text.slice(start).trim();
}

const THREAD_PANEL_WIDTH = 448;

// The side panel's width, shared by its views, so it stays the same when one closes and another opens.
let panelWidth = THREAD_PANEL_WIDTH;

export function useGroupPanelWidth() {
  const [width, setWidth] = useState(panelWidth);

  const changeWidth = useCallback((next: number) => {
    panelWidth = next;
    setWidth(next);
  }, []);

  return [width, changeWidth] as const;
}

// The folder and file the Files panel last showed, per group, for when it opens again.
const filesPanelState = new Map<
  string,
  { folder: string; selected: WorkspaceEntry | null }
>();

/** A private chat with the agent that wrote one message of the group chat. */
export function GroupThreadPanel({
  group,
  messageId,
  onClose,
  profiles,
  sessionId,
}: {
  group: AgentGroup;
  messageId: number;
  onClose: () => void;
  profiles: ProfileSummary[];
  sessionId: string;
}) {
  const bottomRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useGroupPanelWidth();

  const { data, error, send, stop } = useGroupConversation(
    group.id,
    sessionId,
    messageId
  );

  const agent = profiles.find((p) => p.id === data?.profileId);
  const parent = data?.messages[0];
  // The agent's own message is already in the group chat; show only the replies.
  const replies = data?.messages.slice(1) ?? [];

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [replies.length, data?.run]);

  return (
    <AttachmentDetailPanel
      bodyClassName="flex flex-col overflow-hidden p-0"
      className="max-sm:absolute max-sm:inset-0 max-sm:z-30"
      headerClassName="px-3"
      inlineSubtitle
      onClose={onClose}
      onWidthChange={setWidth}
      subtitle={group.name}
      title="Thread"
      width={width}
    >
      <div className="no-scrollbar flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 py-4">
        {error && !data ? (
          <p className="text-muted-foreground text-sm">{formatError(error)}</p>
        ) : null}
        {parent ? (
          <ThreadParent
            agent={agent}
            group={group}
            parent={parent}
            profiles={profiles}
            replyCount={replies.length}
            sessionId={sessionId}
          />
        ) : null}
        {replies.map((message) => (
          <ThreadReply agent={agent} key={message.id} message={message} />
        ))}
        {data?.run ? (
          <div className="flex items-start gap-3">
            {agent ? (
              <ProfileAvatar
                className="outline-none"
                profile={agent}
                size="sm"
              />
            ) : null}
            <div className="flex flex-col gap-1">
              <span className="font-medium text-13">{agent?.name}</span>
              <ThinkingState
                className="text-sm"
                label={
                  data.run.stopping
                    ? "Stopping after this reply"
                    : data.run.activity || "Working…"
                }
              />
            </div>
          </div>
        ) : null}
        <div ref={bottomRef} />
      </div>
      <div className="shrink-0 px-4 pt-2 pb-4">
        <GroupComposer
          allowDocuments
          busy={data?.run != null}
          onSend={send}
          onStop={stop}
          placeholder={`Reply to ${agent?.name ?? "agent"}`}
          roster={NO_ROSTER}
          stopping={data?.run?.stopping ?? false}
        />
      </div>
    </AttachmentDetailPanel>
  );
}

/** One reply in a thread: the user's bubble, or the agent's answer. */
function ThreadReply({
  agent,
  message,
}: {
  agent: ProfileSummary | undefined;
  message: AgentGroupMessage;
}) {
  return message.authorProfileId === null ? (
    <div className="flex justify-end">
      <p className="max-w-[85%] whitespace-pre-wrap rounded-[1.25rem] rounded-br-md bg-[#0b84fe] px-3.5 py-2 text-sm text-white">
        {message.content}
      </p>
    </div>
  ) : (
    <div className="flex items-start gap-3">
      {agent ? (
        <ProfileAvatar className="outline-none" profile={agent} size="sm" />
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex items-center gap-2">
          <span className="font-medium text-13">{agent?.name}</span>
          <span className="text-muted-foreground text-xs">
            {replyTime(message.createdAt)}
          </span>
        </div>
        <MessageResponse>{shortenSharedPaths(message.content)}</MessageResponse>
        <GroupMessageMemoryChanges changes={message.memoryChanges} />
        <GroupMessageArtifacts
          content={message.content}
          messageId={message.id}
          profileId={message.authorProfileId}
        />
      </div>
    </div>
  );
}

/** What the user asked and the agent's message the thread hangs from. */
function ThreadParent({
  agent,
  group,
  parent,
  profiles,
  replyCount,
  sessionId,
}: {
  agent: ProfileSummary | undefined;
  group: AgentGroup;
  parent: AgentGroupMessage;
  profiles: ProfileSummary[];
  replyCount: number;
  sessionId: string;
}) {
  // The group chat is open beside the thread, so its messages are in the cache.
  const { data: session } = useQuery({
    queryFn: () => client.getAgentGroupSession(group.id, sessionId),
    queryKey: queryKeys.agentGroups.session(group.id, sessionId),
  });

  const roster = useMemo(() => groupRoster(group, profiles), [group, profiles]);

  const markdownComponents = useMemo(
    () => mentionMarkdownComponents(roster, profiles),
    [roster, profiles]
  );

  const asked = session?.messages.findLast(
    (message) => message.authorProfileId === null && message.id < parent.id
  );

  return (
    <>
      <div className="flex flex-col gap-3 border-border border-b pb-4">
        {asked?.content ? (
          <p className="truncate text-13 text-muted-foreground">
            You asked: {withoutLeadingMentions(asked.content, roster)}
          </p>
        ) : null}
        <div className="flex items-end gap-2">
          {agent ? (
            <ProfileAvatar
              className="outline-none"
              profile={agent}
              size="sm"
              squareMoodstone
            />
          ) : null}
          <div className="flex min-w-0 max-w-[85%] flex-col items-start gap-1">
            <span className="px-3.5 text-muted-foreground text-xs">
              {agent?.name ?? "Unavailable agent"}
            </span>
            <div className="max-w-full rounded-[1.25rem] rounded-bl-md bg-muted px-3.5 py-2">
              <Message
                className="mr-0 ml-0 max-w-full items-start justify-start"
                from="assistant"
              >
                <MessageContent className="ml-0 w-full max-w-full gap-1 group-[.is-user]:ml-0">
                  <MessageResponse components={markdownComponents}>
                    {markMentions(shortenSharedPaths(parent.content), roster)}
                  </MessageResponse>
                </MessageContent>
              </Message>
            </div>
          </div>
        </div>
      </div>
      {replyCount > 0 ? (
        <div className="-mt-2 flex items-center gap-3">
          <span className="font-medium text-muted-foreground text-xs">
            {replyCount} {replyCount === 1 ? "reply" : "replies"}
          </span>
          <div className="h-px flex-1 bg-border" />
        </div>
      ) : null}
    </>
  );
}

/** The working agent's steps and answer as it writes them. */
export function GroupLivePanel({
  group,
  onClose,
  profiles,
  sessionId,
}: {
  group: AgentGroup;
  onClose: () => void;
  profiles: ProfileSummary[];
  sessionId: string;
}) {
  const [width, setWidth] = useGroupPanelWidth();
  const bottomRef = useRef<HTMLDivElement>(null);

  const { data } = useQuery({
    queryFn: () => client.getAgentGroupSession(group.id, sessionId),
    queryKey: queryKeys.agentGroups.session(group.id, sessionId),
  });

  const run = data?.run ?? null;
  const agent = profiles.find((p) => p.id === run?.speakerProfileId);
  const text = run?.text ?? "";
  const stepCount = run?.steps?.length ?? 0;

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [text, stepCount]);

  return (
    <AttachmentDetailPanel
      bodyClassName="flex flex-col overflow-hidden p-0"
      className="max-sm:absolute max-sm:inset-0 max-sm:z-30"
      headerClassName="px-3"
      onClose={onClose}
      onWidthChange={setWidth}
      title={agent ? `${agent.name} live` : "Live"}
      width={width}
    >
      <div className="no-scrollbar flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4">
        {run?.steps?.map((step, index) => (
          <p
            className="text-muted-foreground text-sm"
            // Steps repeat and only ever append.
            key={`${index}-${step}`}
          >
            {step}
          </p>
        ))}
        {text ? <MessageResponse>{text}</MessageResponse> : null}
        {run ? (
          <ThinkingState
            className="text-sm"
            label={run.stopping ? "Stopping after this reply" : "Working…"}
          />
        ) : (
          <p className="text-muted-foreground text-sm">Done</p>
        )}
        <div ref={bottomRef} />
      </div>
    </AttachmentDetailPanel>
  );
}

/** The group's shared folder, which its agents write to; `file` opens on that file. */
export function GroupFilesPanel({
  file,
  group,
  onClose,
}: {
  file: string | null;
  group: AgentGroup;
  onClose: () => void;
}) {
  const [width, setWidth] = useGroupPanelWidth();

  const [state, setState] = useState(() => {
    const cached = filesPanelState.get(group.id);
    const filename = file?.split("/").pop();

    if (!(file && filename)) {
      return cached ?? { folder: "", selected: null };
    }

    // A file link opens that file; the cached one is kept if it is the same file.
    const selected: WorkspaceEntry =
      cached?.selected?.path === file
        ? cached.selected
        : {
            filename,
            kind: "file",
            mimeType: inferArtifactMimeType(filename),
            path: file,
            sizeBytes: 0,
            updatedAt: "",
          };

    const next = { folder: cached?.folder ?? "", selected };
    filesPanelState.set(group.id, next);

    return next;
  });

  const { folder, selected } = state;

  function update(next: typeof state) {
    filesPanelState.set(group.id, next);
    setState(next);
  }

  const setFolder = (next: string) => update({ ...state, folder: next });

  const setSelected = (next: WorkspaceEntry | null) =>
    update({ ...state, selected: next });

  return (
    <AttachmentDetailPanel
      bodyClassName="flex flex-col overflow-hidden p-0"
      className="max-sm:absolute max-sm:inset-0 max-sm:z-30"
      headerClassName="px-3"
      onClose={onClose}
      onWidthChange={setWidth}
      title="Files"
      width={width}
    >
      {selected ? (
        <GroupFileViewer
          entry={selected}
          groupId={group.id}
          key={selected.path}
          onBack={() => setSelected(null)}
        />
      ) : (
        <GroupFilesList
          folder={folder}
          groupId={group.id}
          onFolder={setFolder}
          onSelect={setSelected}
        />
      )}
    </AttachmentDetailPanel>
  );
}

/** One folder of the group's shared files, with the Browse Files toolbar. */
function GroupFilesList({
  folder,
  groupId,
  onFolder,
  onSelect,
}: {
  folder: string;
  groupId: string;
  onFolder: (folder: string) => void;
  onSelect: (entry: WorkspaceEntry) => void;
}) {
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<ArtifactTypeFilter>("all");

  const [viewMode, setViewMode] = useState<FilesViewMode>(
    getStoredFilesViewMode
  );

  const { data, error, isFetching, isLoading, refetch } = useQuery({
    queryFn: () => client.listAgentGroupFiles(groupId, folder),
    queryKey: queryKeys.agentGroups.files(groupId, folder),
    // Agents add files while they reply.
    refetchInterval: 4000,
  });

  const { entries, typeOptions } = filterWorkspaceEntries(
    data?.entries ?? [],
    search,
    typeFilter
  );

  function openFolder(next: string) {
    setSearch("");
    onFolder(next);
  }

  return (
    <div className="no-scrollbar flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4">
      <WorkspaceFilesToolbar
        isFetching={isFetching}
        onRefresh={() => void refetch()}
        onSearchChange={setSearch}
        onTypeFilterChange={setTypeFilter}
        onViewModeChange={setViewMode}
        search={search}
        typeFilter={typeFilter}
        typeOptions={typeOptions}
        viewMode={viewMode}
      />
      <ArtifactFolderBreadcrumb onNavigate={openFolder} prefix={folder} />
      {error ? (
        <p className="text-destructive text-sm">{formatError(error)}</p>
      ) : isLoading ? null : entries.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          {search ? "No matching files." : "No files yet."}
        </p>
      ) : (
        <FileEntriesLayout compact viewMode={viewMode}>
          {entries.map((entry) => {
            const directory = entry.kind === "directory";

            const open = () =>
              directory ? openFolder(entry.path) : onSelect(entry);

            const filename = artifactBasename(entry.filename);

            return viewMode === "list" ? (
              <CompactFileEntry
                {...entry}
                directory={directory}
                filename={filename}
                key={entry.path}
                onOpen={open}
              />
            ) : (
              <FileEntry
                {...entry}
                directory={directory}
                filename={filename}
                key={entry.path}
                onOpen={open}
                viewMode={viewMode}
              />
            );
          })}
        </FileEntriesLayout>
      )}
    </div>
  );
}
