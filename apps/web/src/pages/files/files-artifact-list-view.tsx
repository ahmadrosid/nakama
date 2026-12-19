import type { ArtifactFile } from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { cn } from "@nakama/ui/utils";
import { ArrowDown02Icon, Folder01Icon, PinIcon } from "hugeicons-react";
import { type ReactNode, useContext } from "react";
import { useArtifactAttachmentPreviewPanel } from "@/components/chat/use-artifact-attachment-preview-panel";
import { classifyArtifactType } from "@/components/soul-tools/artifacts-tab-filters";
import { type FilesViewMode, formatFileDay } from "@/lib/files-page.shared";
import { formatBytes } from "@/lib/knowledge-base-files";
import {
  type ArtifactFolderEntry,
  artifactBasename,
} from "@/pages/files/files-artifact-folders";
import { ArtifactIcon } from "@/pages/files/files-artifact-icon";
import {
  ArtifactRowMenu,
  FileRowMenu,
} from "@/pages/files/files-artifact-row-menu";
import {
  FilePinsContext,
  iconActionHitArea,
  toChatArtifactRef,
} from "@/pages/files/files-shared";

export function FileEntriesLayout({
  viewMode,
  children,
  compact = false,
  showCreatedBy = false,
  sortedBy,
}: {
  viewMode: FilesViewMode;
  children: ReactNode;
  /** A narrow side panel: name and modified date only. */
  compact?: boolean;
  /** Artifacts show who made them in place of the kind column. */
  showCreatedBy?: boolean;
  /** The column the server already sorts by. */
  sortedBy?: "name" | "modified";
}) {
  if (viewMode === "grid") {
    return (
      <ul
        className={cn(
          "grid grid-cols-[repeat(auto-fill,minmax(min(100%,14rem),1fr))] items-start gap-3",
          compact ? null : "p-5"
        )}
      >
        {children}
      </ul>
    );
  }

  if (compact) {
    return (
      <div className="overflow-x-auto rounded-xl border border-border bg-card">
        <table className="w-full table-fixed text-left text-sm">
          <thead className="border-border border-b bg-muted/30 text-muted-foreground text-xs">
            <tr>
              <th className="px-4 py-2 font-medium" scope="col">
                Name
              </th>
              <th className="w-28 px-4 py-2 font-medium" scope="col">
                Modified
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/60">{children}</tbody>
        </table>
      </div>
    );
  }

  return (
    <table className="w-full table-fixed text-left text-[13px]">
      <thead className="border-border border-b bg-muted/60 text-muted-foreground text-xs">
        <tr className="h-9">
          <SortableHeader
            className="pr-3 pl-5 text-foreground"
            sorted={sortedBy === "name" ? "ascending" : undefined}
          >
            Name
          </SortableHeader>
          {showCreatedBy ? (
            <th
              className="hidden w-40 px-3 font-medium lg:table-cell"
              scope="col"
            >
              Created by
            </th>
          ) : (
            <th
              className="hidden w-28 px-3 font-medium md:table-cell"
              scope="col"
            >
              Kind
            </th>
          )}
          <th
            className="hidden w-24 px-3 text-right font-medium sm:table-cell"
            scope="col"
          >
            Size
          </th>
          <SortableHeader
            className={cn(
              "hidden w-32 px-3 text-right lg:table-cell",
              sortedBy === "modified" && "text-foreground"
            )}
            sorted={sortedBy === "modified" ? "descending" : undefined}
          >
            Modified
          </SortableHeader>
          <th className="w-24 pr-5" scope="col">
            <span className="sr-only">Actions</span>
          </th>
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  );
}

function SortableHeader({
  children,
  className,
  sorted,
}: {
  children: ReactNode;
  className: string;
  sorted?: "ascending" | "descending";
}) {
  return (
    <th aria-sort={sorted} className={cn("font-medium", className)} scope="col">
      <span className="inline-flex items-center gap-1">
        {children}
        {sorted ? (
          <ArrowDown02Icon aria-hidden className="size-3" strokeWidth={2} />
        ) : null}
      </span>
    </th>
  );
}

export function FileEntry({
  filename,
  mimeType = "",
  sizeBytes = 0,
  updatedAt = "",
  directory = false,
  viewMode,
  onOpen,
  actions,
  pinPath,
  creatorLabel,
  downloadUrl,
  framedIcon = false,
  itemCount,
  selected = false,
}: {
  creatorLabel?: string | null;
  filename: string;
  mimeType?: string;
  sizeBytes?: number;
  updatedAt?: string;
  directory?: boolean;
  viewMode: FilesViewMode;
  onOpen: () => void;
  actions?: ReactNode;
  pinPath?: string;
  downloadUrl?: string;
  /** Files under a folder, when the listing knows it. */
  itemCount?: number;
  /** Artifacts frame their icon in a small tile. */
  framedIcon?: boolean;
  /** The file open in the preview panel. */
  selected?: boolean;
}) {
  const controls =
    actions || pinPath ? (
      <FileEntryActions
        actions={actions}
        downloadUrl={downloadUrl}
        filename={filename}
        onOpen={onOpen}
        pinPath={pinPath}
        viewMode={viewMode}
      />
    ) : null;

  const modified = formatFileDay(updatedAt);
  const icon = entryIcon({ directory, filename, mimeType, viewMode });

  if (viewMode === "list") {
    return (
      <tr
        className={cn(
          "group/file border-border/70 border-b hover:bg-muted/40",
          framedIcon ? "h-11" : "h-10",
          selected && "bg-primary/5 hover:bg-primary/5"
        )}
      >
        <FileNameCell
          directory={directory}
          filename={filename}
          icon={
            framedIcon && !directory ? (
              <FramedIcon filename={filename} mimeType={mimeType} />
            ) : (
              icon
            )
          }
          onOpen={onOpen}
          selected={selected}
        />
        <FileKindCell
          creatorLabel={creatorLabel}
          directory={directory}
          filename={filename}
          mimeType={mimeType}
        />
        <td className="hidden px-3 text-right font-mono text-muted-foreground text-xs tabular-nums sm:table-cell">
          {entrySizeLabel(directory, itemCount, sizeBytes)}
        </td>
        <td className="hidden px-3 text-right font-mono text-muted-foreground text-xs tabular-nums lg:table-cell">
          {modified}
        </td>
        <td className="pr-5">{controls}</td>
      </tr>
    );
  }

  return (
    <GridFileEntry
      actions={actions}
      controls={controls}
      directory={directory}
      filename={filename}
      icon={icon}
      modified={modified}
      onOpen={onOpen}
    />
  );
}

function FramedIcon({
  filename,
  mimeType,
}: {
  filename: string;
  mimeType: string;
}) {
  return (
    <span className="flex size-7 items-center justify-center rounded-md border border-border bg-background">
      <ArtifactIcon
        className="size-3.5"
        filename={filename}
        mimeType={mimeType}
      />
    </span>
  );
}

/** Kind for workspace files; who made it for artifacts. */
function FileKindCell({
  creatorLabel,
  directory,
  filename,
  mimeType,
}: {
  creatorLabel?: string | null;
  directory: boolean;
  filename: string;
  mimeType: string;
}) {
  if (creatorLabel !== undefined) {
    return (
      <td className="hidden px-3 text-muted-foreground lg:table-cell">
        <CreatorCell label={creatorLabel} />
      </td>
    );
  }

  return (
    <td className="hidden truncate px-3 text-muted-foreground md:table-cell">
      {directory ? "Folder" : fileKindLabel(filename, mimeType)}
    </td>
  );
}

function entrySizeLabel(
  directory: boolean,
  itemCount: number | undefined,
  sizeBytes: number
): string {
  if (!directory) {
    return formatBytes(sizeBytes);
  }

  if (itemCount === undefined) {
    return "—";
  }

  return `${itemCount} ${itemCount === 1 ? "item" : "items"}`;
}

const FILE_KIND_LABELS: Record<
  Exclude<ReturnType<typeof classifyArtifactType>, "other">,
  string
> = {
  document: "Document",
  html: "HTML",
  image: "Image",
  markdown: "Markdown",
  text: "Text",
  video: "Video",
};

function fileKindLabel(filename: string, mimeType: string): string {
  const kind = classifyArtifactType({
    filename,
    mimeType,
    path: filename,
    sizeBytes: 0,
    updatedAt: "",
  });

  return kind === "other"
    ? filename.split(".").slice(1).pop()?.toUpperCase() || "File"
    : FILE_KIND_LABELS[kind];
}

function CreatorCell({ label }: { label: string | null }) {
  if (!label) {
    return "—";
  }

  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <span
        aria-hidden
        className="flex size-4 shrink-0 items-center justify-center rounded-full bg-muted font-semibold text-[9px] text-foreground"
      >
        {label[0]?.toUpperCase()}
      </span>
      <span className="truncate">{label}</span>
    </span>
  );
}

function entryIcon({
  directory,
  filename,
  mimeType,
  viewMode,
}: {
  directory: boolean;
  filename: string;
  mimeType: string;
  viewMode: FilesViewMode;
}): ReactNode {
  return directory ? (
    <Folder01Icon
      aria-hidden
      className={
        viewMode === "grid"
          ? "size-10 fill-muted-foreground/10 text-muted-foreground"
          : "size-4 text-primary"
      }
    />
  ) : (
    <ArtifactIcon
      className={viewMode === "grid" ? "size-5" : "size-4"}
      filename={filename}
      mimeType={mimeType}
    />
  );
}

/** A row of a narrow side panel: name and modified date only. */
export function CompactFileEntry({
  directory = false,
  filename,
  mimeType = "",
  onOpen,
  updatedAt = "",
}: {
  directory?: boolean;
  filename: string;
  mimeType?: string;
  onOpen: () => void;
  updatedAt?: string;
}) {
  return (
    <tr className="group/file hover:bg-muted/30">
      <FileNameCell
        directory={directory}
        filename={filename}
        icon={entryIcon({ directory, filename, mimeType, viewMode: "list" })}
        onOpen={onOpen}
      />
      <td className="px-4 py-3 text-muted-foreground tabular-nums">
        {formatFileDay(updatedAt)}
      </td>
    </tr>
  );
}

function FileNameCell({
  directory,
  filename,
  icon,
  onOpen,
  selected = false,
}: {
  directory: boolean;
  filename: string;
  icon: ReactNode;
  onOpen: () => void;
  selected?: boolean;
}) {
  return (
    <td
      className={cn(
        "p-0",
        selected && "shadow-[inset_2px_0_0_var(--color-primary)]"
      )}
    >
      <button
        aria-current={selected ? "true" : undefined}
        className="flex min-h-10 w-full min-w-0 items-center gap-2.5 pr-3 pl-5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        onClick={onOpen}
        title={filename}
        type="button"
      >
        <span className="flex shrink-0">{icon}</span>
        <span
          className={cn(
            "min-w-0 truncate text-foreground",
            selected ? "font-semibold" : "font-medium"
          )}
          data-directory={directory}
        >
          {filename}
        </span>
      </button>
    </td>
  );
}

function GridFileEntry({
  actions,
  controls,
  directory,
  filename,
  icon,
  modified,
  onOpen,
}: {
  actions: ReactNode;
  controls: ReactNode;
  directory: boolean;
  filename: string;
  icon: ReactNode;
  modified: string;
  onOpen: () => void;
}) {
  return (
    <li className="group/file relative min-w-0 rounded-xl border border-border bg-card transition-colors hover:border-foreground/20">
      <button
        className={`flex w-full gap-3 rounded-xl p-4 text-left hover:bg-muted/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${directory ? "min-h-36 flex-col items-start" : actions ? "min-h-24 items-center" : "min-h-20 items-center"} ${controls ? "pr-12" : ""}`}
        onClick={onOpen}
        title={filename}
        type="button"
      >
        <span
          className={`flex shrink-0 items-center justify-center rounded-lg bg-muted/60 ${directory ? "mb-1 h-12 w-16" : "size-11"}`}
        >
          {icon}
        </span>
        <span className="min-w-0 max-w-full space-y-1">
          <span
            className={`font-medium text-sm ${directory ? "line-clamp-3 break-all" : "block truncate"}`}
          >
            {filename}
          </span>
          {directory ? null : (
            <span className="block text-muted-foreground text-xs tabular-nums">
              {modified}
            </span>
          )}
        </span>
      </button>
      {controls ? (
        <div className="absolute top-3 right-3">{controls}</div>
      ) : null}
    </li>
  );
}

function ArtifactListFile({
  artifact,
  profileId,
  deletePending,
  onDelete,
  showFullPath,
}: {
  artifact: ArtifactFile;
  profileId: string;
  deletePending: boolean;
  onDelete: () => void;
  showFullPath: boolean;
}) {
  const { openPanel } = useArtifactAttachmentPreviewPanel({
    artifact: toChatArtifactRef(artifact),
    id: `files-page:${artifact.path || artifact.filename}`,
    profileId,
  });

  return (
    <FileEntry
      {...artifact}
      actions={
        <ArtifactRowMenu
          artifact={artifact}
          deletePending={deletePending}
          onDelete={onDelete}
          profileId={profileId}
        />
      }
      creatorLabel={artifactCreatorLabel(artifact)}
      filename={
        showFullPath ? artifact.filename : artifactBasename(artifact.filename)
      }
      framedIcon
      onOpen={openPanel}
      pinPath={`artifacts/${artifact.filename}`}
      viewMode="list"
    />
  );
}

export function ArtifactListView({
  profileId,
  folders,
  artifacts,
  deletePending,
  showFullPath,
  onDelete,
  onOpenFolder,
}: {
  profileId: string;
  folders: ArtifactFolderEntry[];
  artifacts: ArtifactFile[];
  deletePending: boolean;
  showFullPath: boolean;
  onDelete: (artifact: ArtifactFile) => void;
  onOpenFolder: (prefix: string) => void;
}) {
  return (
    <FileEntriesLayout showCreatedBy sortedBy="modified" viewMode="list">
      {folders.map((folder) => (
        <FileEntry
          creatorLabel={null}
          directory
          filename={folder.name}
          itemCount={folder.fileCount}
          key={folder.prefix}
          onOpen={() => onOpenFolder(folder.prefix)}
          pinPath={`artifacts/${folder.prefix}`}
          updatedAt={folder.latestUpdatedAt}
          viewMode="list"
        />
      ))}
      {artifacts.map((artifact) => (
        <ArtifactListFile
          artifact={artifact}
          deletePending={deletePending}
          key={artifact.filename}
          onDelete={() => onDelete(artifact)}
          profileId={profileId}
          showFullPath={showFullPath}
        />
      ))}
    </FileEntriesLayout>
  );
}

function artifactCreatorLabel(artifact: ArtifactFile): string | null {
  const creator = artifact.createdBy;

  if (!creator) {
    return null;
  }

  if (creator.userName) {
    return creator.userName;
  }

  const channel = creator.channel;

  return channel
    ? `${channel[0]?.toUpperCase()}${channel.slice(1)} user`
    : null;
}

function FilePinButton({
  filename,
  path,
  pins,
}: {
  filename: string;
  path: string;
  pins: NonNullable<React.ContextType<typeof FilePinsContext>>;
}) {
  const pinned = pins.paths.has(path);

  return (
    <Button
      aria-label={`${pinned ? "Unpin" : "Pin"} ${filename}`}
      aria-pressed={pinned}
      className={cn(
        iconActionHitArea,
        pinned
          ? "text-primary hover:text-primary"
          : "text-muted-foreground opacity-0 group-focus-within/file:opacity-100 group-hover/file:opacity-100 [@media(hover:none)]:opacity-100"
      )}
      disabled={pins.pending}
      onClick={() => pins.toggle(path, !pinned)}
      size="icon-sm"
      title={pinned ? "Unpin" : "Pin"}
      type="button"
      variant="ghost"
    >
      <PinIcon aria-hidden className="size-3.5" />
    </Button>
  );
}

function FileEntryActions({
  actions,
  downloadUrl,
  filename,
  onOpen,
  pinPath,
  viewMode,
}: {
  actions: ReactNode;
  downloadUrl?: string;
  filename: string;
  onOpen: () => void;
  pinPath?: string;
  viewMode: FilesViewMode;
}) {
  const pins = useContext(FilePinsContext);

  // A workspace entry keeps pin in its menu; an artifact shows it on the row.
  const entryActions =
    actions ??
    (pinPath && (
      <FileRowMenu
        downloadUrl={downloadUrl}
        filename={filename}
        onOpen={onOpen}
        path={pinPath}
      />
    ));

  const pinAction =
    actions && pinPath && pins ? (
      <FilePinButton filename={filename} path={pinPath} pins={pins} />
    ) : null;

  return entryActions || pinAction ? (
    <div
      className={`flex gap-1 ${viewMode === "grid" ? "flex-col" : "items-center justify-end"}`}
    >
      {pinAction}
      {entryActions}
    </div>
  ) : null;
}
