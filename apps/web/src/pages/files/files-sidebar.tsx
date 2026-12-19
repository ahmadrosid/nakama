import type { WorkspaceEntry } from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { cn } from "@nakama/ui/utils";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowDown01Icon,
  ArrowRight01Icon,
  BookOpen01Icon,
  CubeIcon,
  Files01Icon,
  Folder01Icon,
  FolderOpenIcon,
  PinOffIcon,
} from "hugeicons-react";
import { type ReactNode, useCallback, useContext, useState } from "react";
import { WorkspaceFilePreview } from "@/components/chat/workspace-file-preview";
import { useAuth } from "@/context/use-auth";
import { client, formatError } from "@/lib/client";
import { artifactBasename } from "@/pages/files/files-artifact-folders";
import { ArtifactIcon } from "@/pages/files/files-artifact-icon";
import {
  FILES_VIEW_LABELS,
  FilePinsContext,
  type FilesView,
} from "@/pages/files/files-shared";

const FILES_VIEW_ICONS: Record<FilesView, typeof Files01Icon> = {
  artifacts: CubeIcon,
  knowledge: BookOpen01Icon,
  workspace: Files01Icon,
};

/** One workspace folder. The list and the tree share this cache entry. */
export function useWorkspaceFolderQuery(
  profileId: string | null,
  folder: string
) {
  const { activeOrg } = useAuth();

  return useQuery({
    enabled: Boolean(profileId),
    queryFn: () => client.listProfileWorkspaceFiles(profileId!, folder),
    queryKey: ["workspace-files", activeOrg?.id, profileId, folder],
  });
}

function SidebarGroup({
  label,
  count,
  children,
}: {
  label: string;
  count?: number;
  children: ReactNode;
}) {
  return (
    <section aria-label={label} className="flex flex-col gap-0.5">
      <h2 className="flex items-center justify-between px-2 pb-1 font-semibold text-[11px] text-muted-foreground uppercase tracking-[0.1em]">
        {label}
        {count === undefined ? null : (
          <span className="font-mono font-normal tracking-normal">{count}</span>
        )}
      </h2>
      {children}
    </section>
  );
}

const rowClassName =
  "flex w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-[13px] hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function FilesSidebar({
  counts,
  folder,
  onNavigate,
  pinned,
  pinsError,
  profileId,
  view,
}: {
  counts: Partial<Record<FilesView, number>>;
  folder: string;
  onNavigate: (view: FilesView, folder?: string) => void;
  pinned: WorkspaceEntry[];
  pinsError: unknown;
  profileId: string | null;
  view: FilesView;
}) {
  return (
    <nav
      aria-label="File locations"
      className="no-scrollbar hidden w-[220px] shrink-0 flex-col gap-5 overflow-y-auto border-border border-r bg-muted/30 px-2 py-4 md:flex"
    >
      <SidebarGroup label="Sources">
        {(["workspace", "artifacts", "knowledge"] as const).map((source) => {
          const Icon = FILES_VIEW_ICONS[source];
          const active = view === source && !(source === "workspace" && folder);

          return (
            <button
              aria-current={active ? "page" : undefined}
              className={cn(
                rowClassName,
                "h-8",
                active
                  ? "bg-accent font-medium text-foreground"
                  : "text-muted-foreground hover:text-foreground"
              )}
              key={source}
              onClick={() => onNavigate(source)}
              type="button"
            >
              <Icon aria-hidden className="size-4 shrink-0" />
              <span className="min-w-0 flex-1 truncate">
                {FILES_VIEW_LABELS[source]}
              </span>
              {counts[source] === undefined ? null : (
                <span className="font-mono font-normal text-[11px] text-muted-foreground">
                  {counts[source]}
                </span>
              )}
            </button>
          );
        })}
      </SidebarGroup>
      {profileId ? (
        <PinnedGroup
          activeFolder={view === "workspace" ? folder : null}
          entries={pinned}
          error={pinsError}
          onOpenFolder={(path) => onNavigate("workspace", path)}
          profileId={profileId}
        />
      ) : null}
      {profileId ? (
        <SidebarGroup label="Workspace">
          <WorkspaceTreeLevel
            activeFolder={view === "workspace" ? folder : null}
            depth={0}
            folder=""
            onOpenFolder={(path) => onNavigate("workspace", path)}
            profileId={profileId}
          />
        </SidebarGroup>
      ) : null}
    </nav>
  );
}

/** Below md the sidebar does not fit, so the sources become tabs. */
export function FilesSourceTabs({
  folder,
  onNavigate,
  pinned,
  pinsError,
  profileId,
  view,
}: {
  folder: string;
  onNavigate: (view: FilesView, folder?: string) => void;
  pinned: WorkspaceEntry[];
  pinsError: unknown;
  profileId: string | null;
  view: FilesView;
}) {
  return (
    <>
      <nav
        aria-label="File sources"
        className="flex shrink-0 gap-6 border-border border-b px-5 md:hidden"
      >
        {(["workspace", "artifacts", "knowledge"] as const).map((source) => (
          <button
            aria-current={view === source ? "page" : undefined}
            className={`-mb-px border-b-2 py-3 text-sm ${view === source ? "border-foreground font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}
            key={source}
            onClick={() => onNavigate(source)}
            type="button"
          >
            {FILES_VIEW_LABELS[source]}
          </button>
        ))}
      </nav>
      {profileId && (pinsError || pinned.length > 0) ? (
        <div className="max-h-48 shrink-0 overflow-y-auto border-border border-b px-3 py-3 md:hidden">
          <PinnedGroup
            activeFolder={view === "workspace" ? folder : null}
            entries={pinned}
            error={pinsError}
            onOpenFolder={(path) => onNavigate("workspace", path)}
            profileId={profileId}
          />
        </div>
      ) : null}
    </>
  );
}

function PinnedGroup({
  activeFolder,
  entries,
  error,
  onOpenFolder,
  profileId,
}: {
  activeFolder: string | null;
  entries: WorkspaceEntry[];
  error: unknown;
  onOpenFolder: (path: string) => void;
  profileId: string;
}) {
  const pins = useContext(FilePinsContext);
  const [selected, setSelected] = useState<WorkspaceEntry | null>(null);
  const closePreview = useCallback(() => setSelected(null), []);

  if (!error && entries.length === 0) {
    return null;
  }

  return (
    <SidebarGroup count={entries.length} label="Pinned">
      {error ? (
        <p className="px-2 text-destructive text-xs" role="alert">
          {formatError(error)}
        </p>
      ) : null}
      {entries.map((entry) => {
        const directory = entry.kind === "directory";
        const parent = entry.path.split("/").slice(-2, -1)[0];
        const name = artifactBasename(entry.path);

        const active = directory
          ? activeFolder === entry.path
          : selected?.path === entry.path;

        return (
          <div
            className={cn(
              "group/pin flex h-8 items-center rounded-md pr-1 hover:bg-accent",
              active && "bg-accent"
            )}
            key={entry.path}
          >
            <button
              className={cn(rowClassName, "h-8 flex-1 hover:bg-transparent")}
              onClick={() => {
                if (directory) {
                  setSelected(null);
                  onOpenFolder(entry.path);
                } else {
                  setSelected(entry);
                }
              }}
              title={entry.path}
              type="button"
            >
              {directory ? (
                <Folder01Icon
                  aria-hidden
                  className="size-4 shrink-0 text-primary"
                />
              ) : (
                <ArtifactIcon
                  className="size-4 shrink-0"
                  filename={entry.filename}
                  mimeType={entry.mimeType}
                />
              )}
              <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
                <span className="truncate text-foreground">{name}</span>
                {parent ? (
                  <span className="truncate text-muted-foreground text-xs">
                    {parent}
                  </span>
                ) : null}
              </span>
            </button>
            {pins ? (
              <Button
                aria-label={`Unpin ${name}`}
                className="size-6 shrink-0 opacity-0 group-focus-within/pin:opacity-100 group-hover/pin:opacity-100 [@media(hover:none)]:opacity-100"
                disabled={pins.pending}
                onClick={() => pins.toggle(entry.path, false)}
                size="icon-xs"
                title="Unpin"
                type="button"
                variant="outline"
              >
                <PinOffIcon aria-hidden className="size-3.5" />
              </Button>
            ) : null}
          </div>
        );
      })}
      {selected ? (
        <WorkspaceFilePreview
          entry={selected}
          id={`pinned:${profileId}:${selected.path}`}
          key={selected.path}
          onClose={closePreview}
          profileId={profileId}
        />
      ) : null}
    </SidebarGroup>
  );
}

function WorkspaceTreeLevel({
  activeFolder,
  depth,
  folder,
  onOpenFolder,
  profileId,
}: {
  activeFolder: string | null;
  depth: number;
  folder: string;
  onOpenFolder: (path: string) => void;
  profileId: string;
}) {
  const { data, error, isLoading } = useWorkspaceFolderQuery(profileId, folder);

  if (error) {
    return (
      <p className="px-2 text-destructive text-xs" role="alert">
        {formatError(error)}
      </p>
    );
  }

  if (isLoading) {
    return null;
  }

  return (data?.entries ?? [])
    .filter((entry) => entry.kind === "directory")
    .map((entry) => (
      <WorkspaceTreeFolder
        activeFolder={activeFolder}
        depth={depth}
        entry={entry}
        key={entry.path}
        onOpenFolder={onOpenFolder}
        profileId={profileId}
      />
    ));
}

function WorkspaceTreeFolder({
  activeFolder,
  depth,
  entry,
  onOpenFolder,
  profileId,
}: {
  activeFolder: string | null;
  depth: number;
  entry: WorkspaceEntry;
  onOpenFolder: (path: string) => void;
  profileId: string;
}) {
  const onPath =
    activeFolder !== null &&
    (activeFolder === entry.path || activeFolder.startsWith(`${entry.path}/`));

  // Null follows the open folder until the user toggles this one.
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const open = expanded ?? onPath;
  const active = activeFolder === entry.path;
  const name = artifactBasename(entry.path);
  const Chevron = open ? ArrowDown01Icon : ArrowRight01Icon;
  const FolderIcon = open ? FolderOpenIcon : Folder01Icon;

  return (
    <>
      <div
        className={cn(
          "flex h-7 items-center rounded-md hover:bg-accent",
          active && "bg-accent"
        )}
        style={{ paddingLeft: `${depth * 16}px` }}
      >
        <button
          aria-expanded={open}
          aria-label={`${open ? "Collapse" : "Expand"} ${name}`}
          className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => setExpanded(!open)}
          type="button"
        >
          <Chevron aria-hidden className="size-3" strokeWidth={1.75} />
        </button>
        <button
          aria-current={active ? "page" : undefined}
          className={cn(
            rowClassName,
            "h-7 flex-1 gap-1.5 pl-0 hover:bg-transparent",
            active ? "font-medium text-foreground" : "text-foreground"
          )}
          onClick={() => {
            setExpanded(true);
            onOpenFolder(entry.path);
          }}
          title={entry.path}
          type="button"
        >
          <FolderIcon
            aria-hidden
            className={cn(
              "size-4 shrink-0",
              open || active ? "text-primary" : "text-muted-foreground"
            )}
          />
          <span className="truncate">{name}</span>
        </button>
      </div>
      {open ? (
        <WorkspaceTreeLevel
          activeFolder={activeFolder}
          depth={depth + 1}
          folder={entry.path}
          onOpenFolder={onOpenFolder}
          profileId={profileId}
        />
      ) : null}
    </>
  );
}
