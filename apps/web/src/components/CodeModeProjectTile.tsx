import { ContextMenu } from "@base-ui/react/context-menu";
import type { CodeProject } from "@nakama/core/contract";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@nakama/ui/dropdown-menu";
import { toast } from "@nakama/ui/toast";
import { Tooltip, TooltipContent, TooltipTrigger } from "@nakama/ui/tooltip";
import { cn } from "@nakama/ui/utils";
import { useQueryClient } from "@tanstack/react-query";
import { Copy01Icon, Delete02Icon, Folder01Icon } from "hugeicons-react";
import { useState } from "react";
import { client, formatError } from "@/lib/client";
import { selectCodeProject } from "@/lib/code-mode";
import { queryKeys } from "@/lib/query-keys";

/** The file manager's name on this computer, from the desktop preload. */
function showInFolderLabel() {
  const platform = document.documentElement.dataset.desktop;

  if (platform === "darwin") {
    return "Show in Finder";
  }

  return platform === "win32" ? "Show in File Explorer" : "Show in folder";
}

/** A rail tile: a click selects the project, a right-click opens its menu. */
export function CodeModeProjectTile({
  current,
  project,
}: {
  current: boolean;
  project: CodeProject;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const queryClient = useQueryClient();
  const desktop = window.nakamaDesktop;

  async function showInFolder() {
    try {
      await desktop?.showInFolder(project.absolutePath);
    } catch (cause) {
      toast(formatError(cause));
    }
  }

  async function copyPath() {
    try {
      await navigator.clipboard.writeText(project.absolutePath);
      toast("Path copied");
    } catch {
      toast("Could not copy path");
    }
  }

  async function removeProject() {
    try {
      await client.removeCodeProject(project.absolutePath);
      void queryClient.invalidateQueries({ queryKey: queryKeys.codeProjects });
      toast(`Removed ${project.name}`);
    } catch (cause) {
      toast(formatError(cause));
    }
  }

  return (
    <ContextMenu.Root onOpenChange={setMenuOpen} open={menuOpen}>
      <ContextMenu.Trigger className="flex shrink-0">
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                aria-label={project.name}
                aria-pressed={current}
                className={cn(
                  "relative flex size-8 shrink-0 items-center justify-center rounded-md font-semibold text-xs transition-colors",
                  current
                    ? "bg-sidebar-accent text-sidebar-accent-foreground before:absolute before:-left-2 before:h-4 before:w-0.5 before:rounded-full before:bg-primary"
                    : "bg-muted text-muted-foreground hover:text-foreground",
                  menuOpen &&
                    "ring-2 ring-primary/45 ring-offset-2 ring-offset-sidebar"
                )}
                onClick={() => selectCodeProject(project.path)}
                type="button"
              >
                {project.name.slice(0, 1).toUpperCase()}
              </button>
            }
          />
          <TooltipContent side="right" sideOffset={8}>
            {project.name}
          </TooltipContent>
        </Tooltip>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Positioner className="isolate z-50 outline-none">
          <ContextMenu.Popup className="z-50 w-58 rounded-lg bg-popover p-1 text-popover-foreground shadow-md outline-none ring-1 ring-foreground/10">
            <div className="flex flex-col gap-0.5 px-2 py-1.5">
              <span className="truncate font-medium text-sm">
                {project.name}
              </span>
              <span className="truncate text-muted-foreground text-xs">
                {project.path}
              </span>
            </div>
            <DropdownMenuSeparator />
            {desktop ? (
              <DropdownMenuItem
                className="h-8 gap-2.5 px-2"
                onClick={() => void showInFolder()}
              >
                <Folder01Icon
                  aria-hidden
                  className="text-muted-foreground"
                  strokeWidth={1.75}
                />
                {showInFolderLabel()}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem
              className="h-8 gap-2.5 px-2"
              onClick={() => void copyPath()}
            >
              <Copy01Icon
                aria-hidden
                className="text-muted-foreground"
                strokeWidth={1.75}
              />
              Copy path
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="h-8 gap-2.5 px-2"
              onClick={() => void removeProject()}
              variant="destructive"
            >
              <Delete02Icon aria-hidden strokeWidth={1.75} />
              Remove
            </DropdownMenuItem>
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
