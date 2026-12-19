import type { ArtifactFile } from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@nakama/ui/dropdown-menu";
import {
  Delete02Icon,
  FileDownloadIcon,
  MoreHorizontalIcon,
  PencilEdit02Icon,
  PinIcon,
  PinOffIcon,
  ViewIcon,
} from "hugeicons-react";
import { useContext } from "react";
import {
  ArtifactShareMenuItem,
  ArtifactSharePublishDialogFromState,
} from "@/components/chat/artifact-share-controls";
import { useArtifactShareControls } from "@/components/chat/use-artifact-share-controls";
import {
  FilePinsContext,
  FileRenameContext,
  getArtifactDownloadUrl,
  iconActionHitArea,
} from "@/pages/files/files-shared";

export function ArtifactRowMenu({
  profileId,
  artifact,
  deletePending,
  onDelete,
}: {
  profileId: string;
  artifact: ArtifactFile;
  deletePending: boolean;
  onDelete: () => void;
}) {
  const artifactPath = artifact.path || artifact.filename;
  const share = useArtifactShareControls({ artifactPath, profileId });
  const downloadUrl = getArtifactDownloadUrl(profileId, artifactPath);

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              aria-label="Artifact actions"
              className={iconActionHitArea}
              size="icon-sm"
              type="button"
              variant="outline"
            />
          }
        >
          <MoreHorizontalIcon aria-hidden className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-44">
          <FileRenameMenuItem path={`artifacts/${artifact.filename}`} />
          <ArtifactShareMenuItem share={share} />
          <DropdownMenuItem
            className="cursor-pointer"
            onClick={() => downloadFile(downloadUrl, artifact.filename)}
          >
            <FileDownloadIcon aria-hidden />
            Download
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            className="cursor-pointer"
            disabled={deletePending}
            onClick={onDelete}
            variant="destructive"
          >
            <Delete02Icon aria-hidden />
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ArtifactSharePublishDialogFromState
        artifactPath={artifactPath}
        share={share}
      />
    </>
  );
}

function FileRenameMenuItem({ path }: { path: string }) {
  const rename = useContext(FileRenameContext);

  if (!rename) {
    return null;
  }

  return (
    <DropdownMenuItem onClick={() => rename(path)}>
      <PencilEdit02Icon aria-hidden />
      Rename
    </DropdownMenuItem>
  );
}

function downloadFile(url: string, filename: string) {
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.rel = "noopener";
  document.body.append(link);
  link.click();
  link.remove();
}

/** Open, rename, pin and download for one workspace entry. */
export function FileRowMenu({
  downloadUrl,
  filename,
  onOpen,
  path,
}: {
  downloadUrl?: string;
  filename: string;
  onOpen: () => void;
  path: string;
}) {
  const rename = useContext(FileRenameContext);
  const pins = useContext(FilePinsContext);

  if (!(rename || pins)) {
    return null;
  }

  const pinned = pins?.paths.has(path) ?? false;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label={`Actions for ${filename}`}
            className={`${iconActionHitArea} text-muted-foreground data-popup-open:bg-muted data-popup-open:text-foreground`}
            size="icon-sm"
            variant="ghost"
          />
        }
      >
        <MoreHorizontalIcon aria-hidden className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-44">
        <DropdownMenuItem onClick={onOpen}>
          <ViewIcon aria-hidden />
          Open
        </DropdownMenuItem>
        <FileRenameMenuItem path={path} />
        {pins ? (
          <DropdownMenuItem
            disabled={pins.pending}
            onClick={() => pins.toggle(path, !pinned)}
          >
            {pinned ? <PinOffIcon aria-hidden /> : <PinIcon aria-hidden />}
            {pinned ? "Unpin" : "Pin"}
          </DropdownMenuItem>
        ) : null}
        {downloadUrl ? (
          <DropdownMenuItem onClick={() => downloadFile(downloadUrl, filename)}>
            <FileDownloadIcon aria-hidden />
            Download
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
