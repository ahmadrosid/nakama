import type { AgentChannel } from "@nakama/core";
import { NakamaApiError } from "@nakama/core/api-error";
import type { CodeSessionChangedFile } from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { cn } from "@nakama/ui/utils";
import { type Query, useQuery } from "@tanstack/react-query";
import { GitBranchIcon, GitCompareIcon } from "hugeicons-react";
import { useEffect, useEffectEvent, useMemo, useState } from "react";
import { FileDiff } from "@/components/file-diff";
import { parseGitDiffRows } from "@/components/file-diff.shared";
import { useChatAttachmentPanel } from "@/context/use-chat-attachment-panel";
import { client, formatError } from "@/lib/client";
import {
  isCodeModeAvailable,
  isMacPlatform,
  isPrimaryKey,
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
export function useCodeChanges(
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

  const diff = query.data?.diff;
  const rows = useMemo(() => parseGitDiffRows(diff ?? ""), [diff]);

  if (query.isError && showsError(query)) {
    return (
      <LoadError error={query.error} onRetry={() => void query.refetch()} />
    );
  }

  if (diff === undefined) {
    return <p className="p-4 text-muted-foreground text-sm">Loading…</p>;
  }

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

function CodeChangesPanel({ sessionId }: { sessionId: string }) {
  const [picked, setPicked] = useState<string | null>(null);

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

  const { files } = query.data;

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
          <ChangedFileDiff
            key={fileKey(active)}
            path={active.path}
            sessionId={sessionId}
          />
        </>
      ) : null}
    </>
  );
}

function useShowChangesPanel(sessionId: string) {
  const { show } = useChatAttachmentPanel();

  return () =>
    show({
      bodyClassName: "flex min-h-0 flex-col overflow-hidden p-0",
      content: <CodeChangesPanel sessionId={sessionId} />,
      id: PANEL_ID,
      title: "Changes",
    });
}

/**
 * The branch and the Changes button in the session bar of a desktop code chat.
 * Reads the changes when the chat opens and each time a turn ends.
 */
export function CodeChangesControl({
  busy,
  channel,
  sessionId,
}: {
  busy: boolean;
  channel: AgentChannel;
  sessionId: string;
}) {
  const panel = useChatAttachmentPanel();
  const showPanel = useShowChangesPanel(sessionId);
  const enabled = channel === "code" && isCodeModeAvailable();

  const branch = useCodeChanges(sessionId, { enabled: enabled && !busy }).data
    ?.branch;

  const open = panel.activeId === PANEL_ID;
  const toggle = () => (open ? panel.hide(PANEL_ID) : showPanel());

  const onShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (
      !isPrimaryKey(event) ||
      event.altKey ||
      !event.shiftKey ||
      event.key.toLowerCase() !== "d"
    ) {
      return;
    }

    // Capture phase, so it works while the terminal has the keys.
    event.preventDefault();
    event.stopPropagation();
    toggle();
  });

  // Shift+Cmd+D (Ctrl+Shift+D off a Mac) opens and closes the panel.
  useEffect(() => {
    if (!enabled) {
      return;
    }

    const onKeyDown = (event: KeyboardEvent) => onShortcut(event);

    window.addEventListener("keydown", onKeyDown, true);

    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [enabled]);

  if (!enabled) {
    return null;
  }

  return (
    <>
      {branch ? (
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

/** The changes summary under the last reply of a desktop code chat. */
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
  const showPanel = useShowChangesPanel(sessionId);

  const enabled =
    Boolean(session) && channel === "code" && isCodeModeAvailable() && !busy;

  const query = useCodeChanges(sessionId, { enabled });
  const { data } = query;

  if (!(enabled && data) || showsError(query) || data.files.length === 0) {
    return null;
  }

  const paths = new Set(data.files.map((file) => file.path));
  const folders = [...paths].filter((path) => path.endsWith("/")).length;
  const count = paths.size - folders;

  const summary = [
    count > 0 ? `${count} ${count === 1 ? "file" : "files"} changed` : null,
    folders > 0
      ? `${folders} new ${folders === 1 ? "folder" : "folders"}`
      : null,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <div className="flex w-full items-center gap-2 rounded-lg bg-muted/60 py-1.5 pr-1.5 pl-3 text-sm">
      <span className="font-medium">{summary}</span>
      {data.added + data.removed > 0 ? (
        <LineCounts added={data.added} removed={data.removed} />
      ) : null}
      <Button className="ml-auto" onClick={showPanel} size="sm" variant="ghost">
        View changes
      </Button>
    </div>
  );
}
