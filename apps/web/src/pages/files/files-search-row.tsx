import type { WorkspaceEntry } from "@nakama/core/contract";
import { Input } from "@nakama/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@nakama/ui/select";
import { Search01Icon } from "hugeicons-react";
import {
  ARTIFACT_TYPE_FILTER_LABELS,
  type ArtifactTypeFilter,
  artifactMatchesTypeFilter,
  availableArtifactTypeFilters,
} from "@/components/soul-tools/artifacts-tab-filters";
import {
  type FilesViewMode,
  setStoredFilesViewMode,
} from "@/lib/files-page.shared";
import { artifactBasename } from "@/pages/files/files-artifact-folders";
import { FilesToolbar } from "@/pages/files/files-toolbar";

export function FilesSearchRow({
  searchLabel = "Search files",
  searchQuery,
  onSearchQueryChange,
  typeOptions,
  typeFilter,
  onTypeFilterChange,
}: {
  searchLabel?: string;
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  typeOptions: ArtifactTypeFilter[];
  typeFilter: ArtifactTypeFilter;
  onTypeFilterChange: (value: ArtifactTypeFilter) => void;
}) {
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
      <div className="relative min-w-0 flex-1">
        <Search01Icon
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          aria-label={searchLabel}
          className="h-9 border-border bg-card pl-8 text-sm shadow-none focus-visible:border-foreground/20 focus-visible:bg-background focus-visible:ring-1 focus-visible:ring-foreground/10 dark:bg-muted/15 dark:focus-visible:bg-background/60"
          onChange={(event) => onSearchQueryChange(event.target.value)}
          placeholder="Search files…"
          value={searchQuery}
        />
      </div>
      <Select
        onValueChange={(value) => {
          if (value != null) {
            const selectedFilter = typeOptions.find(
              (option) => option === value
            );

            if (selectedFilter) {
              onTypeFilterChange(selectedFilter);
            }
          }
        }}
        value={typeFilter}
      >
        <SelectTrigger
          aria-label="Filter by file type"
          className="h-9 w-full shrink-0 border-border bg-card shadow-none sm:w-40 dark:bg-muted/15"
        >
          <SelectValue>{ARTIFACT_TYPE_FILTER_LABELS[typeFilter]}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {typeOptions.map((option) => (
            <SelectItem key={option} value={option}>
              {ARTIFACT_TYPE_FILTER_LABELS[option]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

/** A workspace folder's entries that match the search and the type filter. */
export function filterWorkspaceEntries(
  all: WorkspaceEntry[],
  search: string,
  typeFilter: ArtifactTypeFilter
) {
  const typeOptions = availableArtifactTypeFilters(
    all.filter((entry) => entry.kind !== "directory")
  );

  const entries = all.filter(
    (entry) =>
      artifactBasename(entry.filename)
        .toLowerCase()
        .includes(search.trim().toLowerCase()) &&
      (entry.kind === "directory" ||
        artifactMatchesTypeFilter(entry, typeFilter))
  );

  return { entries, typeOptions };
}

/** Search, type filter, view mode and refresh for one workspace folder. */
export function WorkspaceFilesToolbar({
  isFetching,
  onRefresh,
  onSearchChange,
  onTypeFilterChange,
  onViewModeChange,
  search,
  typeFilter,
  typeOptions,
  viewMode,
}: {
  isFetching: boolean;
  onRefresh: () => void;
  onSearchChange: (value: string) => void;
  onTypeFilterChange: (value: ArtifactTypeFilter) => void;
  onViewModeChange: (mode: FilesViewMode) => void;
  search: string;
  typeFilter: ArtifactTypeFilter;
  typeOptions: ArtifactTypeFilter[];
  viewMode: FilesViewMode;
}) {
  return (
    <FilesToolbar
      isFetching={isFetching}
      onRefresh={onRefresh}
      onViewModeChange={(mode) => {
        onViewModeChange(mode);
        setStoredFilesViewMode(mode);
      }}
      showViewModeToggle
      viewMode={viewMode}
    >
      <FilesSearchRow
        onSearchQueryChange={onSearchChange}
        onTypeFilterChange={onTypeFilterChange}
        searchLabel="Search current folder"
        searchQuery={search}
        typeFilter={typeFilter}
        typeOptions={typeOptions}
      />
    </FilesToolbar>
  );
}
