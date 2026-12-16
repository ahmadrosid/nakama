import type { CodeProject } from "@nakama/core/contract";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@nakama/ui/dropdown-menu";
import { toast } from "@nakama/ui/toast";
import { cn } from "@nakama/ui/utils";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown01Icon,
  Copy01Icon,
  Delete02Icon,
  Folder01Icon,
  Tick02Icon,
} from "hugeicons-react";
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

/** The sidebar title: it names the project and switches between projects. */
export function CodeModeProjectMenu({
  active,
  failed,
  projects,
}: {
  active: CodeProject | null;
  failed: boolean;
  projects: CodeProject[];
}) {
  const queryClient = useQueryClient();
  const desktop = window.nakamaDesktop;

  if (!active) {
    return (
      <span
        className={cn(
          "min-w-0 flex-1 truncate px-1.5 font-medium text-sm",
          failed ? "text-destructive" : "text-muted-foreground"
        )}
      >
        {failed ? "Projects did not load" : "No repository"}
      </span>
    );
  }

  const project = active;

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
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            className="group -ml-1 flex h-7 min-w-0 flex-1 items-center gap-1 rounded-md px-1.5 text-left transition-colors hover:bg-muted/60 data-popup-open:bg-muted/60"
            title={project.path}
            type="button"
          />
        }
      >
        <span className="min-w-0 truncate font-medium text-foreground text-sm">
          {project.name}
        </span>
        <ArrowDown01Icon
          aria-hidden
          className="size-3 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-data-popup-open:opacity-100"
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-58">
        {projects.map((item) => (
          <DropdownMenuItem
            className="h-8 gap-2.5 px-2"
            key={item.path}
            onClick={() => selectCodeProject(item.path)}
          >
            <span className="min-w-0 flex-1 truncate">{item.name}</span>
            {item.path === project.path ? (
              <Tick02Icon aria-hidden className="text-muted-foreground" />
            ) : null}
          </DropdownMenuItem>
        ))}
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
          Remove {project.name}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
