import { ContextMenu } from "@base-ui/react/context-menu";
import type { CodeProject } from "@nakama/core/contract";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@nakama/ui/dropdown-menu";
import { toast } from "@nakama/ui/toast";
import { useQueryClient } from "@tanstack/react-query";
import { Copy01Icon, Delete02Icon, Folder01Icon } from "hugeicons-react";
import type { ReactElement, ReactNode } from "react";
import { client, formatError } from "@/lib/client";
import { queryKeys } from "@/lib/query-keys";

/** The file manager's name on this computer, from the desktop preload. */
function showInFolderLabel() {
  const platform = document.documentElement.dataset.desktop;

  if (platform === "darwin") {
    return "Show in Finder";
  }

  return platform === "win32" ? "Show in File Explorer" : "Show in folder";
}

export function FolderMenuItem({
  children,
  icon: Icon,
  onClick,
}: {
  children: ReactNode;
  icon: typeof Folder01Icon;
  onClick: () => void;
}) {
  return (
    <DropdownMenuItem className="h-8 gap-2.5 px-2" onClick={onClick}>
      <Icon aria-hidden className="text-muted-foreground" strokeWidth={1.75} />
      {children}
    </DropdownMenuItem>
  );
}

export function FolderMenuItems({ path }: { path: string }) {
  const desktop = window.nakamaDesktop;

  async function showInFolder() {
    try {
      await desktop?.showInFolder(path);
    } catch (cause) {
      toast(formatError(cause));
    }
  }

  async function copyPath() {
    try {
      await navigator.clipboard.writeText(path);
      toast("Path copied");
    } catch {
      toast("Could not copy path");
    }
  }

  return (
    <>
      {desktop ? (
        <FolderMenuItem icon={Folder01Icon} onClick={() => void showInFolder()}>
          {showInFolderLabel()}
        </FolderMenuItem>
      ) : null}
      <FolderMenuItem icon={Copy01Icon} onClick={() => void copyPath()}>
        Copy path
      </FolderMenuItem>
    </>
  );
}

export function FolderMenu({
  children,
  trigger,
}: {
  children: ReactNode;
  trigger: ReactElement;
}) {
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger render={trigger} />
      <ContextMenu.Portal>
        <ContextMenu.Positioner className="isolate z-50 outline-none">
          <ContextMenu.Popup className="z-50 w-58 rounded-lg bg-popover p-1 text-popover-foreground shadow-md outline-none ring-1 ring-foreground/10">
            {children}
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}

/**
 * A project section's actions. Right-click, a long press on touch, or
 * Shift+F10 on `children` (the section title) opens them.
 */
export function CodeModeProjectMenu({
  children,
  onRemoved,
  project,
}: {
  children: ReactElement;
  onRemoved: () => void;
  project: CodeProject;
}) {
  const queryClient = useQueryClient();

  async function removeProject() {
    try {
      await client.removeCodeProject(project.absolutePath);
      void queryClient.invalidateQueries({ queryKey: queryKeys.codeProjects });
      onRemoved();
      toast(`Removed ${project.name}`);
    } catch (cause) {
      toast(formatError(cause));
    }
  }

  return (
    <FolderMenu trigger={children}>
      <FolderMenuItems path={project.absolutePath} />
      <DropdownMenuSeparator />
      <DropdownMenuItem
        className="h-8 gap-2.5 px-2"
        onClick={() => void removeProject()}
        variant="destructive"
      >
        <Delete02Icon aria-hidden strokeWidth={1.75} />
        Remove project
      </DropdownMenuItem>
    </FolderMenu>
  );
}
