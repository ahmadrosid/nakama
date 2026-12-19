import type { ArtifactFile, WorkspaceEntry } from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { Spinner } from "@nakama/ui/spinner";
import { useQueryClient } from "@tanstack/react-query";
import { Refresh01Icon } from "hugeicons-react";
import { useCallback, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Navigate, useSearchParams } from "react-router-dom";
import { WorkspaceFilePreview } from "@/components/chat/workspace-file-preview";
import {
  ARTIFACT_TYPE_FILTER_LABELS,
  type ArtifactTypeFilter,
  artifactMatchesTypeFilter,
  availableArtifactTypeFilters,
} from "@/components/soul-tools/artifacts-tab-filters";
import { KnowledgeTab } from "@/components/soul-tools/KnowledgeTab";
import { ChatAttachmentPanelProvider } from "@/context/chat-attachment-panel-context";
import { useActiveChatProfile } from "@/context/use-active-chat-profile";
import { useAuth } from "@/context/use-auth";
import { useProfilesQuery } from "@/hooks/use-app-queries";
import {
  useArtifactsQuery,
  useDeleteArtifactMutation,
  useFilePins,
  useKnowledgeBaseQuery,
  useOrganizationKnowledgeBaseQuery,
} from "@/hooks/use-resource-mutations";
import { formatError } from "@/lib/client";
import {
  type FilesViewMode,
  getStoredFilesViewMode,
  resolveFilesProfileId,
  setStoredFilesViewMode,
} from "@/lib/files-page.shared";
import { formatBytes } from "@/lib/knowledge-base-files";
import { canAccessOrganizationPage } from "@/lib/navigation";
import { queryKeys } from "@/lib/query-keys";
import { ArtifactFolderBreadcrumb } from "@/pages/files/files-artifact-folder-breadcrumb";
import {
  artifactBasename,
  filterWorkspaceEntries,
  listArtifactsInFolder,
  normalizeArtifactFolderPrefix,
} from "@/pages/files/files-artifact-folders";
import {
  FileEntriesLayout,
  FileEntry,
} from "@/pages/files/files-artifact-list-view";
import { FilesArtifactViews } from "@/pages/files/files-artifact-views";
import {
  FilesDeleteDialog,
  FilesRename,
} from "@/pages/files/files-delete-dialog";
import {
  FilesSearchRow,
  WorkspaceFilesToolbar,
} from "@/pages/files/files-search-row";
import {
  FILES_VIEW_LABELS,
  FilePinsContext,
  type FilesView,
  getWorkspaceDownloadUrl,
} from "@/pages/files/files-shared";
import {
  FilesSidebar,
  FilesSourceTabs,
  useWorkspaceFolderQuery,
} from "@/pages/files/files-sidebar";
import { FilesPane, FilesToolbar } from "@/pages/files/files-toolbar";

const EMPTY_ARTIFACTS: ArtifactFile[] = [];

export function FilesPage() {
  const { profileId: activeProfileId } = useActiveChatProfile();
  const { data: profiles = [] } = useProfilesQuery();
  const profileId = resolveFilesProfileId({ activeProfileId, profiles });
  const { user, activeOrg } = useAuth();
  const canViewFiles = user?.isPlatformAdmin === true;
  // Everyone else in the org sees only the artifacts they made (#1816).
  const canViewOwnArtifacts = canAccessOrganizationPage(false, activeOrg?.role);
  const pins = useFilePins(profileId, canViewFiles);
  const [searchParams, setSearchParams] = useSearchParams();
  const view = parseFilesView(searchParams.get("view"));
  const folder = searchParams.get("folder") ?? "";

  function navigate(view: FilesView, folder = "") {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      next.set("view", view);
      next.delete("folder");

      if (folder) {
        next.set("folder", folder);
      }

      return next;
    });
  }

  if (!(canViewFiles || canViewOwnArtifacts)) {
    return <Navigate replace to="/chat" />;
  }

  return (
    <FilesRename
      key={`${activeOrg?.id}:${profileId}`}
      onRenamed={(oldPath, newPath) => {
        const prefix = view === "artifacts" ? "artifacts/" : "";
        const currentPath = `${prefix}${folder}`.replace(/\/$/, "");

        if (currentPath === oldPath || currentPath.startsWith(`${oldPath}/`)) {
          navigate(
            view,
            `${newPath}${currentPath.slice(oldPath.length)}`.slice(
              prefix.length
            )
          );
        }
      }}
      profileId={canViewFiles ? profileId : null}
    >
      <ChatAttachmentPanelProvider
        key={`${activeOrg?.id}:${profileId}`}
        presentation="overlay"
      >
        <FilePinsContext.Provider value={pins.controls}>
          <FilesHeaderRefresh profileId={profileId} />
          <div className="flex min-h-0 flex-1 bg-background">
            {canViewFiles ? (
              <FilesSidebarWithCounts
                folder={folder}
                onNavigate={navigate}
                pinned={pins.entries}
                pinsError={pins.error}
                profileId={profileId}
                view={view}
              />
            ) : null}
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              {canViewFiles ? (
                <FilesSourceTabs
                  folder={folder}
                  onNavigate={navigate}
                  pinned={pins.entries}
                  pinsError={pins.error}
                  profileId={profileId}
                  view={view}
                />
              ) : null}
              {!canViewFiles || view === "artifacts" ? (
                <FilesArtifactsPage
                  key={profileId}
                  pinnedCount={
                    pins.entries.filter((entry) =>
                      entry.path.startsWith("artifacts/")
                    ).length
                  }
                  profileId={profileId}
                />
              ) : view === "knowledge" ? (
                <KnowledgeTab key={profileId} profileId={profileId} />
              ) : (
                <WorkspaceFilesPage
                  folder={folder}
                  key={`${profileId}:${folder}`}
                  onNavigate={(next) => navigate("workspace", next)}
                  profileId={profileId}
                />
              )}
            </div>
          </div>
        </FilePinsContext.Provider>
      </ChatAttachmentPanelProvider>
    </FilesRename>
  );
}

function parseFilesView(value: string | null): FilesView {
  return value === "artifacts" || value === "knowledge" ? value : "workspace";
}

/** The sidebar with each source's count, from queries the lists share. */
function FilesSidebarWithCounts(
  props: Omit<Parameters<typeof FilesSidebar>[0], "counts">
) {
  const { activeOrg } = useAuth();
  const artifacts = useArtifactsQuery(props.profileId);
  const knowledge = useKnowledgeBaseQuery(props.profileId);
  const organization = useOrganizationKnowledgeBaseQuery(activeOrg?.id ?? null);

  const knowledgeIds = new Set([
    ...(knowledge.data?.documents ?? []).map((document) => document.id),
    ...(organization.data?.documents ?? []).map((document) => document.id),
  ]);

  return (
    <FilesSidebar
      {...props}
      counts={{
        artifacts: artifacts.data?.artifacts.length,
        knowledge: knowledge.data ? knowledgeIds.size : undefined,
      }}
    />
  );
}

/** Refreshes every Files query from the app header. */
function FilesHeaderRefresh({ profileId }: { profileId: string | null }) {
  const queryClient = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  // The shell header renders before the lazy page, so it is in the DOM here.
  const target = document.querySelector("[data-page-header-actions]");

  async function refresh() {
    setRefreshing(true);

    try {
      await Promise.all(
        [
          ["workspace-files"],
          ["file-pins"],
          queryKeys.artifacts.profile(profileId ?? ""),
          ["knowledgeBase"],
        ].map((queryKey) => queryClient.invalidateQueries({ queryKey }))
      );
    } finally {
      setRefreshing(false);
    }
  }

  return target
    ? createPortal(
        <Button
          aria-label="Refresh files"
          className="my-auto text-muted-foreground hover:text-foreground"
          disabled={refreshing}
          onClick={() => void refresh()}
          size="icon-sm"
          title="Refresh"
          type="button"
          variant="ghost"
        >
          {refreshing ? (
            <Spinner className="size-3.5" />
          ) : (
            <Refresh01Icon aria-hidden className="size-3.5" />
          )}
        </Button>,
        target
      )
    : null;
}

function FilesArtifactsPage({
  pinnedCount,
  profileId,
}: {
  pinnedCount: number;
  profileId: string | null;
}) {
  const [searchParams, setSearchParams] = useSearchParams();

  const folderPrefix = normalizeArtifactFolderPrefix(
    searchParams.get("folder") ?? ""
  );

  const [deleteTarget, setDeleteTarget] = useState<ArtifactFile | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState<ArtifactTypeFilter>("all");

  const [viewMode, setViewMode] = useState<FilesViewMode>(() =>
    getStoredFilesViewMode()
  );

  const { data, isLoading, isFetching, error } = useArtifactsQuery(
    profileId,
    searchQuery.trim() ? "" : folderPrefix
  );

  const deleteMutation = useDeleteArtifactMutation();
  const artifacts = data?.artifacts ?? EMPTY_ARTIFACTS;
  const totalCount = artifacts.length;

  const typeOptions = useMemo(
    () => availableArtifactTypeFilters(artifacts),
    [artifacts]
  );

  const effectiveTypeFilter: ArtifactTypeFilter = typeOptions.includes(
    typeFilter
  )
    ? typeFilter
    : "all";

  const filteredArtifacts = useMemo(() => {
    const trimmed = searchQuery.trim().toLowerCase();

    return artifacts.filter((artifact) => {
      if (!artifactMatchesTypeFilter(artifact, effectiveTypeFilter)) {
        return false;
      }

      if (!trimmed) {
        return true;
      }

      const haystack =
        `${artifact.filename} ${artifact.mimeType}`.toLowerCase();

      return haystack.includes(trimmed);
    });
  }, [artifacts, searchQuery, effectiveTypeFilter]);

  const isSearching = searchQuery.trim().length > 0;

  const listing = useMemo(() => {
    if (isSearching) {
      return { files: filteredArtifacts, folders: [] };
    }

    return listArtifactsInFolder(filteredArtifacts, folderPrefix);
  }, [filteredArtifacts, folderPrefix, isSearching]);

  const handleFolderChange = useCallback(
    (prefix: string) => {
      setSearchParams((current) => {
        const next = new URLSearchParams(current);
        const normalized = normalizeArtifactFolderPrefix(prefix);

        if (normalized) {
          next.set("folder", normalized);
        } else {
          next.delete("folder");
        }

        return next;
      });
    },
    [setSearchParams]
  );

  function handleViewModeChange(mode: FilesViewMode) {
    setViewMode(mode);
    setStoredFilesViewMode(mode);
  }

  if (!profileId) {
    return (
      <div className="p-4 sm:p-6">
        <div className="rounded-md border border-border bg-card px-4 py-10 text-center text-muted-foreground text-sm">
          No profiles available.
        </div>
      </div>
    );
  }

  async function handleDelete() {
    if (!(profileId && deleteTarget)) {
      return;
    }

    await deleteMutation.mutateAsync({
      filename: deleteTarget.filename,
      profileId,
    });
    setDeleteTarget(null);
  }

  const emptyFilterMessage = (() => {
    const parts: string[] = [];

    if (effectiveTypeFilter !== "all") {
      parts.push(
        ARTIFACT_TYPE_FILTER_LABELS[effectiveTypeFilter].toLowerCase()
      );
    }

    const trimmed = searchQuery.trim();

    if (trimmed) {
      parts.push(`“${trimmed}”`);
    }

    if (parts.length === 0) {
      if (folderPrefix && !isSearching) {
        return "This folder is empty.";
      }

      return "No artifacts match.";
    }

    return `No artifacts match ${parts.join(" · ")}.`;
  })();

  const totalBytes = artifacts.reduce(
    (sum, artifact) => sum + artifact.sizeBytes,
    0
  );

  return (
    <>
      <FilesPane
        statusEnd={`${plural(totalCount, "artifact")}${totalCount > 0 ? ` · ${formatBytes(totalBytes)}` : ""}`}
        statusStart={
          <>
            <span>
              {folderPrefix ? `artifacts/${folderPrefix}` : "Artifacts"}
            </span>
            {pinnedCount > 0 ? <span>{pinnedCount} pinned</span> : null}
          </>
        }
        toolbar={
          <FilesToolbar
            isFetching={isFetching}
            onViewModeChange={handleViewModeChange}
            showViewModeToggle={totalCount > 0}
            viewMode={viewMode}
          >
            <FilesSearchRow
              onSearchQueryChange={setSearchQuery}
              onTypeFilterChange={setTypeFilter}
              placeholder="Search artifacts…"
              searchLabel="Search artifacts"
              searchQuery={searchQuery}
              typeFilter={effectiveTypeFilter}
              typeOptions={typeOptions}
            />
          </FilesToolbar>
        }
      >
        {folderPrefix && !isSearching ? (
          <div className="border-border border-b px-4 py-1.5">
            <ArtifactFolderBreadcrumb
              onNavigate={handleFolderChange}
              prefix={folderPrefix}
            />
          </div>
        ) : null}

        <FilesArtifactViews
          artifacts={artifacts}
          deletePending={deleteMutation.isPending}
          emptyFilterMessage={emptyFilterMessage}
          error={error}
          folders={listing.folders}
          isLoading={isLoading}
          key={`${folderPrefix}:${searchQuery}:${effectiveTypeFilter}`}
          listingFiles={listing.files}
          onDelete={setDeleteTarget}
          onOpenFolder={handleFolderChange}
          profileId={profileId}
          showFullPath={isSearching}
          viewMode={viewMode}
        />
      </FilesPane>

      <FilesDeleteDialog
        deletePending={deleteMutation.isPending}
        deleteTarget={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => void handleDelete()}
      />
    </>
  );
}

function WorkspaceFilesPage({
  profileId,
  folder,
  onNavigate,
}: {
  profileId: string | null;
  folder: string;
  onNavigate: (folder: string) => void;
}) {
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<ArtifactTypeFilter>("all");
  const [selected, setSelected] = useState<WorkspaceEntry | null>(null);
  const closePreview = useCallback(() => setSelected(null), []);

  const [viewMode, setViewMode] = useState<FilesViewMode>(
    getStoredFilesViewMode
  );

  const { data, isLoading, isFetching, error } = useWorkspaceFolderQuery(
    profileId,
    folder
  );

  const { entries, typeOptions } = filterWorkspaceEntries(
    data?.entries ?? [],
    search,
    typeFilter
  );

  function openFolder(next: string) {
    setSearch("");
    setSelected(null);
    onNavigate(next);
  }

  if (!profileId) {
    return (
      <p className="p-5 text-muted-foreground text-sm">
        No profiles available.
      </p>
    );
  }

  return (
    <FilesPane
      statusEnd={workspaceTotals(entries)}
      statusStart={
        <>
          <span className="truncate">
            {folder || FILES_VIEW_LABELS.workspace}
          </span>
          {selected ? (
            <span>1 selected · {formatBytes(selected.sizeBytes)}</span>
          ) : null}
        </>
      }
      toolbar={
        <WorkspaceFilesToolbar
          isFetching={isFetching}
          onSearchChange={setSearch}
          onTypeFilterChange={setTypeFilter}
          onViewModeChange={setViewMode}
          search={search}
          typeFilter={typeFilter}
          typeOptions={typeOptions}
          viewMode={viewMode}
        />
      }
    >
      {folder ? (
        <div className="border-border border-b px-4 py-1.5">
          <ArtifactFolderBreadcrumb onNavigate={openFolder} prefix={folder} />
        </div>
      ) : null}
      <WorkspaceListing
        emptyMessage={search ? "No matching files." : "This folder is empty."}
        entries={entries}
        error={error}
        isLoading={isLoading}
        onOpenFolder={openFolder}
        onSelect={setSelected}
        profileId={profileId}
        selectedPath={selected?.path ?? null}
        viewMode={viewMode}
      />
      {selected ? (
        <WorkspaceFilePreview
          entry={selected}
          key={selected.path}
          onClose={closePreview}
          profileId={profileId}
        />
      ) : null}
    </FilesPane>
  );
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** "4 folders · 4 files · 5.6 KB" for the status bar. */
function workspaceTotals(entries: WorkspaceEntry[]): string {
  const files = entries.filter((entry) => entry.kind !== "directory");
  const fileBytes = files.reduce((sum, entry) => sum + entry.sizeBytes, 0);
  const totals = `${plural(entries.length - files.length, "folder")} · ${plural(files.length, "file")}`;

  return files.length > 0 ? `${totals} · ${formatBytes(fileBytes)}` : totals;
}

function WorkspaceListing({
  emptyMessage,
  entries,
  error,
  isLoading,
  onOpenFolder,
  onSelect,
  profileId,
  selectedPath,
  viewMode,
}: {
  emptyMessage: string;
  entries: WorkspaceEntry[];
  error: unknown;
  isLoading: boolean;
  onOpenFolder: (folder: string) => void;
  onSelect: (entry: WorkspaceEntry) => void;
  profileId: string;
  selectedPath: string | null;
  viewMode: FilesViewMode;
}) {
  if (isLoading) {
    return (
      <p className="px-5 py-6 text-muted-foreground text-sm">Loading files…</p>
    );
  }

  if (error) {
    return (
      <p className="px-5 py-6 text-destructive text-sm" role="alert">
        {formatError(error)}
      </p>
    );
  }

  if (entries.length === 0) {
    return (
      <p className="px-5 py-6 text-muted-foreground text-sm">{emptyMessage}</p>
    );
  }

  return (
    <FileEntriesLayout sortedBy="name" viewMode={viewMode}>
      {entries.map((entry) => (
        <WorkspaceEntryRow
          entry={entry}
          key={entry.path}
          onOpenFolder={onOpenFolder}
          onSelect={onSelect}
          profileId={profileId}
          selected={selectedPath === entry.path}
          viewMode={viewMode}
        />
      ))}
    </FileEntriesLayout>
  );
}

function WorkspaceEntryRow({
  entry,
  profileId,
  selected,
  viewMode,
  onOpenFolder,
  onSelect,
}: {
  entry: WorkspaceEntry;
  profileId: string;
  selected: boolean;
  viewMode: FilesViewMode;
  onOpenFolder: (folder: string) => void;
  onSelect: (entry: WorkspaceEntry) => void;
}) {
  const directory = entry.kind === "directory";

  return (
    <FileEntry
      {...entry}
      directory={directory}
      downloadUrl={
        directory ? undefined : getWorkspaceDownloadUrl(profileId, entry.path)
      }
      filename={artifactBasename(entry.filename)}
      onOpen={() => (directory ? onOpenFolder(entry.path) : onSelect(entry))}
      pinPath={entry.path}
      selected={selected}
      viewMode={viewMode}
    />
  );
}
