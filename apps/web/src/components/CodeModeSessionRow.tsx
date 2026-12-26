import {
  CODING_AGENT_LABELS,
  type CodeSessionPullRequestState,
  type SessionSummary,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@nakama/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@nakama/ui/tooltip";
import { cn } from "@nakama/ui/utils";
import {
  Delete02Icon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestIcon,
  MoreHorizontalIcon,
  PencilEdit02Icon,
} from "hugeicons-react";
import { Link } from "react-router-dom";
import { CodingAgentLogo } from "@/components/coding-agent-logos";
import type { SessionTarget } from "@/components/sidebar-recents";
import { useTheme } from "@/context/use-theme";
import { buildChatPath } from "@/lib/chat-history";
import { codeSessionTitle } from "@/lib/code-mode";
import { markLogoSrc } from "@/lib/theme";

export const PULL_REQUEST_STATES = {
  closed: {
    className: "text-destructive",
    icon: GitPullRequestClosedIcon,
    label: "Pull request closed",
  },
  failing: {
    className: "text-destructive",
    icon: GitPullRequestIcon,
    label: "Pull request checks failed",
  },
  merged: {
    className: "text-violet-600 dark:text-violet-400",
    icon: GitMergeIcon,
    label: "Pull request merged",
  },
  open: {
    className: "text-emerald-600 dark:text-emerald-400",
    icon: GitPullRequestIcon,
    label: "Pull request open",
  },
} as const;

/** Before GitHub answers, or when it cannot. */
const UNKNOWN_PULL_REQUEST = {
  className: undefined,
  icon: GitPullRequestIcon,
  label: "Has a pull request",
};

function SessionStatus({
  pullRequestState,
  session,
}: {
  pullRequestState: CodeSessionPullRequestState | undefined;
  session: SessionSummary;
}) {
  if (!(session.active || session.pullRequestUrl)) {
    return null;
  }

  const pullRequest = pullRequestState
    ? PULL_REQUEST_STATES[pullRequestState]
    : UNKNOWN_PULL_REQUEST;

  // A running chat has no menu, so its dot takes the menu's place.
  if (session.active) {
    return (
      <span className="flex size-6 shrink-0 items-center justify-center">
        <span className="size-2 rounded-full bg-primary">
          <span className="sr-only">Running</span>
        </span>
      </span>
    );
  }

  return (
    <span className="flex size-3.5 shrink-0 items-center justify-center">
      <pullRequest.icon
        aria-label={pullRequest.label}
        className={cn("size-3.5", pullRequest.className)}
        role="img"
        strokeWidth={1.75}
      />
    </span>
  );
}

function SessionAgentIcon({ session }: { session: SessionSummary }) {
  const { resolvedTheme } = useTheme();
  const agent = session.codingAgent;

  const provider =
    session.provider?.type === "nakama_cloud" ? null : session.provider;

  const label = agent
    ? CODING_AGENT_LABELS[agent]
    : (provider?.label ?? "Nakama");

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            aria-label={label}
            className="flex size-4 shrink-0 items-center justify-center"
            role="img"
          />
        }
      >
        {agent ? (
          <CodingAgentLogo agent={agent} className="size-3.5" />
        ) : (
          <img
            alt=""
            className="size-3.5 object-contain"
            src={markLogoSrc(resolvedTheme)}
          />
        )}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/** Rename and delete, on hover or focus. */
export function SessionMenu({
  onDelete,
  onRename,
  session,
}: {
  onDelete: (target: SessionTarget) => void;
  onRename: (target: SessionTarget) => void;
  session: SessionSummary;
}) {
  const target = { id: session.id, title: codeSessionTitle(session) };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label={`More actions for ${target.title}`}
            className="absolute top-1 right-1 size-6 rounded-md text-muted-foreground opacity-0 hover:bg-foreground/10 hover:text-foreground data-popup-open:bg-foreground/10 data-popup-open:text-foreground focus-visible:opacity-100 group-focus-within/row:opacity-100 group-hover/row:opacity-100 data-popup-open:opacity-100"
            size="icon-xs"
            title="More actions"
            variant="ghost"
          />
        }
      >
        <MoreHorizontalIcon
          aria-hidden
          className="size-3.5"
          strokeWidth={1.75}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={() => onRename(target)}>
          <PencilEdit02Icon aria-hidden className="size-4" />
          Rename
        </DropdownMenuItem>
        <DropdownMenuItem
          className="text-destructive"
          onClick={() => onDelete(target)}
        >
          <Delete02Icon aria-hidden className="size-4" />
          Delete
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** One chat in a project section. */
export function SessionRow({
  open,
  pullRequestState,
  session,
}: {
  open: boolean;
  pullRequestState: CodeSessionPullRequestState | undefined;
  session: SessionSummary;
}) {
  const href = buildChatPath(session.profileId, session.id);

  if (open) {
    return (
      <Link
        aria-current="page"
        className={cn(
          "flex h-8 min-w-0 items-center gap-2.5 rounded-md bg-foreground/10 pl-2 text-muted-foreground",
          session.active ? "pr-1" : "pr-8"
        )}
        to={href}
      >
        <SessionAgentIcon session={session} />
        <span className="min-w-0 flex-1 truncate font-medium text-[13px] text-foreground">
          {codeSessionTitle(session)}
        </span>
        <SessionStatus pullRequestState={pullRequestState} session={session} />
      </Link>
    );
  }

  return (
    <Link
      className={cn(
        "flex h-8 min-w-0 items-center gap-2.5 rounded-md pl-2 text-[13px] text-muted-foreground group-focus-within/row:bg-muted/60 group-focus-within/row:text-foreground group-hover/row:bg-muted/60 group-hover/row:text-foreground",
        session.active ? "pr-1" : "pr-8"
      )}
      to={href}
    >
      <SessionAgentIcon session={session} />
      <span className="min-w-0 flex-1 truncate">
        {codeSessionTitle(session)}
      </span>
      <SessionStatus pullRequestState={pullRequestState} session={session} />
    </Link>
  );
}
