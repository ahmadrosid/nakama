import type { CodeProject, SessionSummary } from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@nakama/ui/dropdown-menu";
import {
  Delete02Icon,
  GitForkIcon,
  LaptopIcon,
  PencilEdit02Icon,
} from "hugeicons-react";
import { type ReactNode, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  FolderMenu,
  FolderMenuItem,
  FolderMenuItems,
} from "@/components/CodeModeProjectMenu";
import { RemoveWorktreeDialog } from "@/components/CodeModeWorktrees";
import { buildChatPath } from "@/lib/chat-history";
import { selectCodeProject, setCodeWorktree } from "@/lib/code-mode";
import type { CodeWorktreeStart, SessionGroup } from "@/lib/code-worktrees";
import { PAGE_PATHS } from "@/lib/navigation";

export function CodeModeSessionGroup({
  children,
  group,
  project,
}: {
  children: (session: SessionSummary) => ReactNode;
  group: SessionGroup;
  project: CodeProject;
}) {
  const navigate = useNavigate();
  const { sessions, worktree } = group;
  const label = worktree?.name ?? "Local";
  const Icon = worktree ? GitForkIcon : LaptopIcon;
  const { pathname } = useLocation();
  const [removing, setRemoving] = useState(false);

  const startSession = () => {
    selectCodeProject(project.path);

    if (!worktree) {
      setCodeWorktree(false);
    }

    const state: CodeWorktreeStart | null = worktree
      ? { worktree: { name: worktree.name, projectPath: project.path } }
      : null;

    navigate(PAGE_PATHS.chat, { state });
  };

  const title = (
    <span
      className="flex h-6 min-w-0 flex-1 items-center gap-1.5 text-muted-foreground text-xs"
      title={worktree?.path ?? project.path}
    >
      <Icon aria-hidden className="size-3.5 shrink-0" />
      <span className="truncate">{label}</span>
    </span>
  );

  return (
    <li>
      <div className="group/worktree flex h-7 items-center gap-1 px-2">
        {worktree ? (
          <FolderMenu trigger={title}>
            <FolderMenuItem icon={PencilEdit02Icon} onClick={startSession}>
              New session
            </FolderMenuItem>
            <FolderMenuItems path={worktree.path} />
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="h-8 gap-2.5 px-2"
              onClick={() => setRemoving(true)}
              variant="destructive"
            >
              <Delete02Icon aria-hidden strokeWidth={1.75} />
              Remove worktree
            </DropdownMenuItem>
          </FolderMenu>
        ) : (
          title
        )}
        <Button
          aria-label={`New session in ${label}`}
          className="pointer-coarse:opacity-100 -mr-0.5 size-5 rounded-sm text-muted-foreground opacity-0 hover:text-foreground focus-visible:opacity-100 group-hover/worktree:opacity-100 max-md:opacity-100"
          onClick={startSession}
          size="icon-xs"
          title={`New session in ${label}`}
          variant="ghost"
        >
          <PencilEdit02Icon
            aria-hidden
            className="size-3.5"
            strokeWidth={1.75}
          />
        </Button>
      </div>
      <ul aria-label={label} className="flex flex-col gap-0.5">
        {sessions.map(children)}
      </ul>
      {worktree && removing ? (
        <RemoveWorktreeDialog
          folder={project.absolutePath}
          name={worktree.name}
          onClose={() => setRemoving(false)}
          onRemove={() => {
            if (
              sessions.some(
                ({ id, profileId }) => pathname === buildChatPath(profileId, id)
              )
            ) {
              navigate(PAGE_PATHS.chat, { replace: true });
            }
          }}
        />
      ) : null}
    </li>
  );
}
