import type { AgentChannel } from "@nakama/core";
import { NakamaApiError } from "@nakama/core/api-error";
import type {
  CodeSessionChangedFile,
  CodeSessionChangesResponse,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { cn } from "@nakama/ui/utils";
import { type Query, useQuery, useQueryClient } from "@tanstack/react-query";
import { GitBranchIcon, GitCompareIcon } from "hugeicons-react";
import {
  Fragment,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { FileDiff } from "@/components/file-diff";
import { parseGitDiffRows } from "@/components/file-diff.shared";
import { useChatAttachmentPanel } from "@/context/use-chat-attachment-panel";
import { client, formatError } from "@/lib/client";
import {
  isCodeModeAvailable,
  isMacPlatform,
  usePanelShortcut,
} from "@/lib/code-mode";
import { queryKeys } from "@/lib/query-keys";

const PANEL_ID = "code-changes";

/** The open panel follows the agent, the terminal and other editors. */
const REFRESH_MS = 5000;

/** More rows than this make the page slow. */
const MAX_FILES = 500;

const MAX_DIFF_ROWS = 2000;

const BINARY_DIFF = /^Binary files .* differ$/m;

/** Statuses below 500 that a later read can change. */
const PASSING_STATUSES = new Set([408, 425, 429]);

/** An answer that a later read does not change, such as a folder without Git. */
function isLastingError(error: Error | null) {
  return (
    error instanceof NakamaApiError &&
    error.status < 500 &&
    !PASSING_STATUSES.has(error.status)
  );
}

/** A timeout or a lost connection does not stop the refresh. */
function refreshUnlessRefused(query: Pick<Query, "state">) {
  return isLastingError(query.state.error) ? false : REFRESH_MS;
}

/** After one failed refresh, the panel keeps what it shows. */
function showsError(query: { data?: object; error: Error | null }) {
  return isLastingError(query.error) || !query.data;
}

/** Git lists a new folder as one entry, and it has no diff. */
function isFolder(file: CodeSessionChangedFile) {
  return file.path.endsWith("/");
}

/** A file removed only from the index is listed twice, once as untracked. */
function fileKey(file: CodeSessionChangedFile) {
  return `${file.untracked}:${file.path}`;
}

function splitPath(path: string) {
  const cut = path.replace(/\/$/, "").lastIndexOf("/") + 1;

  return { folder: path.slice(0, cut), name: path.slice(cut) };
}

/** All uncommitted changes in the chat's project, not only this chat's. */
function useCodeChanges(
  sessionId: string,
  options: { enabled?: boolean; refetchInterval?: typeof refreshUnlessRefused }
) {
  return useQuery({
    ...options,
    queryFn: () => client.getCodeSessionChanges(sessionId),
    queryKey: queryKeys.codeSessionChanges(sessionId),
  });
}

function LineCounts({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="shrink-0 text-muted-foreground tabular-nums">
      +{added} −{removed}
    </span>
  );
}

function LoadError({ error, onRetry }: { error: Error; onRetry: () => void }) {
  return (
    <div className="flex flex-col items-start gap-2 p-4">
      <p className="text-destructive text-sm">{formatError(error)}</p>
      <Button onClick={onRetry} size="sm" variant="outline">
        Try again
      </Button>
    </div>
  );
}

function DiffText({ diff }: { diff: string }) {
  const rows = useMemo(() => parseGitDiffRows(diff), [diff]);

  if (rows.length === 0 && BINARY_DIFF.test(diff)) {
    return <p className="p-4 text-muted-foreground text-sm">Binary file</p>;
  }

  return (
    <>
      <FileDiff
        className="min-h-0 flex-1 [--diff-ln:44px]"
        rows={rows.slice(0, MAX_DIFF_ROWS)}
      />
      {rows.length > MAX_DIFF_ROWS ? (
        <p className="shrink-0 border-border/50 border-t px-4 py-2 text-muted-foreground text-xs">
          First {MAX_DIFF_ROWS} of {rows.length} lines
        </p>
      ) : null}
    </>
  );
}

function ChangedFileDiff({
  path,
  sessionId,
}: {
  path: string;
  sessionId: string;
}) {
  const query = useQuery({
    queryFn: () => client.getCodeSessionDiff(sessionId, path),
    queryKey: queryKeys.codeSessionDiff(sessionId, path),
    refetchInterval: refreshUnlessRefused,
  });

  if (query.isError && showsError(query)) {
    return (
      <LoadError error={query.error} onRetry={() => void query.refetch()} />
    );
  }

  if (!query.data) {
    return <p className="p-4 text-muted-foreground text-sm">Loading…</p>;
  }

  return <DiffText diff={query.data.diff} />;
}

/** The files, and the diff of the picked one below them. */
function ChangedFiles<File extends CodeSessionChangedFile>({
  files,
  renderDiff,
}: {
  files: File[];
  renderDiff: (file: File) => ReactNode;
}) {
  const [picked, setPicked] = useState<string | null>(null);

  if (files.length === 0) {
    return <p className="p-4 text-muted-foreground text-sm">No changes</p>;
  }

  const shown = files.slice(0, MAX_FILES);

  // A picked file can go away, such as after a commit.
  const active =
    shown.find((file) => fileKey(file) === picked) ??
    shown.find((file) => !isFolder(file));

  return (
    <>
      <ul className="max-h-[40%] shrink-0 overflow-y-auto border-border/50 border-b p-2">
        {shown.map((file) => {
          const { folder, name } = splitPath(file.path);

          const selected =
            active !== undefined && fileKey(file) === fileKey(active);

          return (
            <li key={fileKey(file)}>
              <button
                aria-pressed={selected}
                className={cn(
                  "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] enabled:hover:bg-muted/60",
                  selected && "bg-muted"
                )}
                disabled={isFolder(file)}
                onClick={() => setPicked(fileKey(file))}
                title={file.path}
                type="button"
              >
                <span className="min-w-0 truncate">{name}</span>
                <span className="min-w-0 flex-1 truncate text-muted-foreground text-xs">
                  {folder}
                </span>
                {file.untracked ? (
                  <span className="shrink-0 text-muted-foreground">
                    {isFolder(file) ? "New folder" : "New"}
                  </span>
                ) : file.added === null || file.removed === null ? (
                  <span className="shrink-0 text-muted-foreground">Binary</span>
                ) : (
                  <LineCounts added={file.added} removed={file.removed} />
                )}
              </button>
            </li>
          );
        })}
        {files.length > MAX_FILES ? (
          <li className="px-2 py-1.5 text-muted-foreground text-xs">
            First {MAX_FILES} of {files.length} files
          </li>
        ) : null}
      </ul>
      {active ? (
        <>
          <p className="shrink-0 truncate border-border/50 border-b px-4 py-2 font-mono text-xs">
            {active.path}
          </p>
          <Fragment key={fileKey(active)}>{renderDiff(active)}</Fragment>
        </>
      ) : null}
    </>
  );
}

/** What the last turn changed, also when it is committed since. */
function TurnFiles({ sessionId }: { sessionId: string }) {
  const query = useQuery({
    // The next turn has other files, so none are kept after this closes.
    gcTime: 0,
    queryFn: () => client.getCodeSessionTurnFiles(sessionId),
    queryKey: queryKeys.codeSessionTurnFiles(sessionId),
  });

  const saved = query.data?.files;

  const files = useMemo(
    () => saved?.map((file) => ({ ...file, untracked: false })),
    [saved]
  );

  if (query.isError) {
    return (
      <LoadError error={query.error} onRetry={() => void query.refetch()} />
    );
  }

  if (!query.data) {
    return <p className="p-4 text-muted-foreground text-sm">Loading…</p>;
  }

  if (!files) {
    return (
      <p className="p-4 text-muted-foreground text-sm">
        These changes are no longer saved
      </p>
    );
  }

  return (
    <ChangedFiles
      files={files}
      renderDiff={(file) =>
        file.diff === null ? (
          <p className="p-4 text-muted-foreground text-sm">Too large to show</p>
        ) : (
          <DiffText diff={file.diff} />
        )
      }
    />
  );
}

type ChangesView = "turn" | "uncommitted";

const CHANGES_VIEWS: { label: string; view: ChangesView }[] = [
  { label: "Last turn", view: "turn" },
  { label: "Uncommitted", view: "uncommitted" },
];

function CodeChangesPanel({
  initialView,
  sessionId,
}: {
  initialView: ChangesView;
  sessionId: string;
}) {
  const [view, setView] = useState(initialView);

  const query = useCodeChanges(sessionId, {
    refetchInterval: refreshUnlessRefused,
  });

  if (query.isError && showsError(query)) {
    return (
      <LoadError error={query.error} onRetry={() => void query.refetch()} />
    );
  }

  if (!query.data) {
    return <p className="p-4 text-muted-foreground text-sm">Loading…</p>;
  }

  // None while a turn runs, or when it changed nothing.
  const hasTurn = Boolean(query.data.turn?.files);

  return (
    <>
      {hasTurn ? (
        <div className="flex shrink-0 gap-1 border-border/50 border-b p-2">
          {CHANGES_VIEWS.map((option) => (
            <Button
              aria-pressed={view === option.view}
              className={cn(view === option.view && "bg-muted")}
              key={option.view}
              onClick={() => setView(option.view)}
              size="sm"
              variant="ghost"
            >
              {option.label}
            </Button>
          ))}
        </div>
      ) : null}
      {hasTurn && view === "turn" ? (
        <TurnFiles sessionId={sessionId} />
      ) : (
        <ChangedFiles
          files={query.data.files}
          renderDiff={(file) => (
            <ChangedFileDiff path={file.path} sessionId={sessionId} />
          )}
        />
      )}
    </>
  );
}

function useShowChangesPanel(sessionId: string, initialView: ChangesView) {
  const { show } = useChatAttachmentPanel();
  const clicks = useRef(0);

  return () => {
    clicks.current += 1;

    show({
      bodyClassName: "flex min-h-0 flex-col overflow-hidden p-0",
      content: (
        <CodeChangesPanel
          initialView={initialView}
          // A new one for each click, so it opens on the view asked for.
          key={`${initialView}-${clicks.current}`}
          sessionId={sessionId}
        />
      ),
      id: PANEL_ID,
      title: "Changes",
    });
  };
}

/** The saved answer is about the turn before, and a failed read would keep it. */
function useDropLastTurn(sessionId: string, busy: boolean) {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (busy) {
      queryClient.setQueryData<CodeSessionChangesResponse>(
        queryKeys.codeSessionChanges(sessionId),
        (last) => last && { ...last, turn: null }
      );
    }
  }, [busy, queryClient, sessionId]);
}

/**
 * The branch and the Changes button in the session bar of a desktop code chat.
 * Reads the changes when the chat opens and each time a turn ends.
 */
export function CodeChangesControl({
  busy,
  channel,
  sessionId,
  inPanel = false,
}: {
  busy: boolean;
  channel: AgentChannel;
  sessionId: string;
  inPanel?: boolean;
}) {
  const panel = useChatAttachmentPanel();
  const showPanel = useShowChangesPanel(sessionId, "uncommitted");
  useDropLastTurn(sessionId, busy);
  const enabled = channel === "code" && isCodeModeAvailable();

  const branch = useCodeChanges(sessionId, { enabled: enabled && !busy }).data
    ?.branch;

  const open = panel.activeId === PANEL_ID;
  const toggle = () => (open ? panel.hide(PANEL_ID) : showPanel());

  // Shift+Cmd+D (Ctrl+Shift+D off a Mac) opens and closes the panel.
  usePanelShortcut({
    enabled: enabled && !inPanel,
    key: "d",
    shift: true,
    toggle,
  });

  if (!enabled) {
    return null;
  }

  return (
    <>
      {branch && !inPanel ? (
        <span
          className="flex h-6 min-w-0 max-w-48 items-center gap-1 rounded-full bg-muted px-2 text-muted-foreground text-xs"
          title={branch}
        >
          <GitBranchIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate">{branch}</span>
        </span>
      ) : null}
      <Button
        aria-keyshortcuts={isMacPlatform() ? "Shift+Meta+D" : "Control+Shift+D"}
        aria-label="Changes"
        aria-pressed={open}
        className={cn(
          "text-muted-foreground",
          open && "bg-accent text-foreground"
        )}
        onClick={toggle}
        size="icon-sm"
        title={`Changes (${isMacPlatform() ? "⇧⌘D" : "Ctrl+Shift+D"})`}
        variant="ghost"
      >
        <GitCompareIcon aria-hidden className="size-4" />
      </Button>
    </>
  );
}

/** What the last turn changed, under the last reply of a desktop code chat. */
export function CodeChangesCard({
  busy,
  channel,
  session,
}: {
  busy: boolean;
  channel: AgentChannel;
  session: { id: string } | null | undefined;
}) {
  const sessionId = session?.id ?? "";
  const showPanel = useShowChangesPanel(sessionId, "turn");

  const enabled =
    Boolean(session) && channel === "code" && isCodeModeAvailable() && !busy;

  const query = useCodeChanges(sessionId, { enabled });
  const { data } = query;
  useDropLastTurn(sessionId, busy);

  const turn = data?.turn;

  if (!(enabled && turn) || showsError(query) || turn.files === 0) {
    return null;
  }

  return (
    <div className="flex w-full items-center gap-2 rounded-lg bg-muted/60 py-1.5 pr-1.5 pl-3 text-sm">
      <span className="font-medium">
        {turn.files} {turn.files === 1 ? "file" : "files"} changed
      </span>
      {turn.added + turn.removed > 0 ? (
        <LineCounts added={turn.added} removed={turn.removed} />
      ) : null}
      <Button className="ml-auto" onClick={showPanel} size="sm" variant="ghost">
        View changes
      </Button>
    </div>
  );
}
