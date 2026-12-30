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
  GitPullRequestIcon,
  MoreHorizontalIcon,
  PencilEdit02Icon,
} from "hugeicons-react";
import { Link } from "react-router-dom";
import { CodingAgentLogo } from "@/components/coding-agent-logos";
import type { SessionTarget } from "@/components/sidebar-recents";
import { useTheme } from "@/context/use-theme";
import { buildChatPath } from "@/lib/chat-history";
import { codeSessionTitle, PULL_REQUEST_STATES } from "@/lib/code-mode";
import { markLogoSrc } from "@/lib/theme";

/** Before GitHub answers, or when it cannot. */
const UNKNOWN_PULL_REQUEST = {
  className: undefined,
  icon: GitPullRequestIcon,
  label: "Has a pull request",
};

/** Lit pixels per column at 0%, 25%, 50% and 75% of the loop. */
const RUNNING_BAR_LEVELS = [
  [1, 3, 2, 1],
  [2, 1, 3, 2],
  [3, 2, 1, 3],
];

/** Three pixel bars that rise and fall while a chat runs. */
export function RunningBars() {
  return (
    <span
      aria-hidden
      className="grid grid-flow-col grid-rows-3 gap-[1.5px]"
      data-slot="running-bars"
    >
      {RUNNING_BAR_LEVELS.map((levels, column) =>
        [3, 2, 1].map((height) => (
          <span
            className="running-bars-pixel size-0.75 rounded-[1px] bg-primary"
            key={`${column}-${height}`}
            style={Object.fromEntries(
              levels.map((level, step) => [
                `--running-bars-${step}`,
                level >= height ? 1 : 0.18,
              ])
            )}
          />
        ))
      )}
    </span>
  );
}

/** The age of a chat's last change, short enough for a row: "now", "5m", "3d". */
function shortAge(value: string): string | null {
  const minutes = Math.floor((Date.now() - new Date(value).getTime()) / 60_000);

  if (Number.isNaN(minutes)) {
    return null;
  }

  if (minutes < 1) {
    return "now";
  }

  if (minutes < 60) {
    return `${minutes}m`;
  }

  const hours = Math.floor(minutes / 60);

  if (hours < 24) {
    return `${hours}h`;
  }

  const days = Math.floor(hours / 24);

  return days < 7 ? `${days}d` : `${Math.floor(days / 7)}w`;
}

function SessionStatus({
  finished,
  pullRequestState,
  session,
}: {
  finished: boolean;
  pullRequestState: CodeSessionPullRequestState | undefined;
  session: SessionSummary;
}) {
  const pullRequest = pullRequestState
    ? PULL_REQUEST_STATES[pullRequestState]
    : UNKNOWN_PULL_REQUEST;

  // A running chat has no menu, so its bars take the menu's place.
  if (session.active) {
    return (
      <span className="flex size-6 shrink-0 items-center justify-center">
        <RunningBars />
        <span className="sr-only">Running</span>
      </span>
    );
  }

  return (
    <>
      {session.pullRequestUrl ? (
        <span className="flex size-3.5 shrink-0 items-center justify-center">
          <pullRequest.icon
            aria-label={pullRequest.label}
            className={cn("size-3.5", pullRequest.className)}
            role="img"
            strokeWidth={1.75}
          />
        </span>
      ) : null}
      {finished ? (
        <span className="size-2 shrink-0 rounded-full bg-emerald-500">
          <span className="sr-only">Finished</span>
        </span>
      ) : null}
      {/* The row's menu shows in this place on hover and focus. */}
      <time
        className="shrink-0 text-muted-foreground text-xs tabular-nums group-focus-within/row:opacity-0 group-hover/row:opacity-0 group-has-data-popup-open/row:opacity-0"
        dateTime={session.updatedAt}
      >
        {shortAge(session.updatedAt)}
      </time>
    </>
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
  finished = false,
  open,
  pullRequestState,
  session,
}: {
  finished?: boolean;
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
          "flex h-8 min-w-0 items-center gap-2.5 rounded-md -outline-offset-2 bg-foreground/10 pl-2 text-muted-foreground",
          session.active ? "pr-1" : "pr-2"
        )}
        to={href}
      >
        <SessionAgentIcon session={session} />
        <span className="min-w-0 flex-1 truncate font-medium text-[13px] text-foreground">
          {codeSessionTitle(session)}
        </span>
        <SessionStatus
          finished={false}
          pullRequestState={pullRequestState}
          session={session}
        />
      </Link>
    );
  }

  return (
    <Link
      className={cn(
        "flex h-8 min-w-0 items-center gap-2.5 rounded-md -outline-offset-2 pl-2 text-[13px] text-muted-foreground group-focus-within/row:bg-muted/60 group-focus-within/row:text-foreground group-hover/row:bg-muted/60 group-hover/row:text-foreground",
        session.active ? "pr-1" : "pr-2"
      )}
      to={href}
    >
      <SessionAgentIcon session={session} />
      <span className="min-w-0 flex-1 truncate">
        {codeSessionTitle(session)}
      </span>
      <SessionStatus
        finished={finished}
        pullRequestState={pullRequestState}
        session={session}
      />
    </Link>
  );
}
