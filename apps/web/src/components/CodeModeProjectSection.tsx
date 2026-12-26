import {
  CODING_AGENT_LABELS,
  type CodeProject,
  type CodeSessionPullRequestState,
  type ListSessionsResponse,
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
import { keepPreviousData, useQueries, useQuery } from "@tanstack/react-query";
import {
  ArrowDown01Icon,
  Delete02Icon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestIcon,
  MoreHorizontalIcon,
  PencilEdit02Icon,
} from "hugeicons-react";
import { useEffect, useEffectEvent, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { CodeModeProjectMenu } from "@/components/CodeModeProjectMenu";
import { CodingAgentLogo, ModelLogo } from "@/components/coding-agent-logos";
import {
  RecentChatsDialogs,
  type SessionTarget,
} from "@/components/sidebar-recents";
import { useRunningTurnsStore } from "@/context/running-turns-store";
import { useTheme } from "@/context/use-theme";
import {
  useDeleteSessionMutation,
  useUpdateSessionMutation,
} from "@/hooks/use-resource-mutations";
import { useLocalStorageFlag } from "@/hooks/use-sidebar-collapsed";
import { buildChatPath } from "@/lib/chat-history";
import { client, formatError } from "@/lib/client";
import { codeSessionTitle, selectCodeProject } from "@/lib/code-mode";
import { PAGE_PATHS } from "@/lib/navigation";
import { queryKeys } from "@/lib/query-keys";
import { markLogoSrc } from "@/lib/theme";

// AI titles come after a chat's first turn, so the list checks back now and then.
const CODE_SESSIONS_REFRESH_MS = 15_000;

const NEW_SESSION_REFRESH_MS = 1000;

const NEW_SESSION_WAIT_MS = 10_000;

const PULL_REQUESTS_REFRESH_MS = 60_000;

const PULL_REQUEST_STATES = {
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

  return (
    <span className="flex size-3.5 shrink-0 items-center justify-center">
      {session.active ? (
        <span className="size-2 rounded-full bg-primary">
          <span className="sr-only">Running</span>
        </span>
      ) : (
        <pullRequest.icon
          aria-label={pullRequest.label}
          className={cn("size-3.5", pullRequest.className)}
          role="img"
          strokeWidth={1.75}
        />
      )}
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
        ) : provider ? (
          <ModelLogo model={{ id: "", provider: provider.type }} />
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
function SessionMenu({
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

function SessionRow({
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
        className="flex h-8 min-w-0 items-center gap-2.5 rounded-md bg-foreground/10 pr-8 pl-2 text-muted-foreground"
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
      className="flex h-8 min-w-0 items-center gap-2.5 rounded-md pr-8 pl-2 text-[13px] text-muted-foreground group-focus-within/row:bg-muted/60 group-focus-within/row:text-foreground group-hover/row:bg-muted/60 group-hover/row:text-foreground"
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

/** A section's chats, with their rename and delete dialogs. */
function SectionSessions({
  error,
  loading,
  pullRequestStates,
  sessions,
}: {
  error: Error | null;
  loading: boolean;
  pullRequestStates: Record<string, CodeSessionPullRequestState> | undefined;
  sessions: SessionSummary[];
}) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const updateSession = useUpdateSessionMutation();
  const deleteSession = useDeleteSessionMutation();
  const [renameTarget, setRenameTarget] = useState<SessionTarget | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<SessionTarget | null>(null);

  const isOpen = (session: SessionSummary) =>
    pathname === buildChatPath(session.profileId, session.id);

  const findSession = (id: string) =>
    sessions.find((session) => session.id === id);

  return (
    <>
      {error ? (
        <p className="px-2 py-1.5 text-destructive text-xs">
          {formatError(error)}
        </p>
      ) : sessions.length === 0 ? (
        <p className="px-2 py-1.5 text-muted-foreground text-xs">
          {loading ? "Loading…" : "No sessions yet"}
        </p>
      ) : (
        <ul className="flex flex-col gap-0.5">
          {sessions.map((session) => (
            <li className="group/row relative" key={session.id}>
              <SessionRow
                open={isOpen(session)}
                pullRequestState={
                  pullRequestStates?.[session.pullRequestUrl ?? ""]
                }
                session={session}
              />
              <SessionMenu
                onDelete={setDeleteTarget}
                onRename={setRenameTarget}
                session={session}
              />
            </li>
          ))}
        </ul>
      )}
      <RecentChatsDialogs
        deleteTarget={deleteTarget}
        onDelete={async () => {
          const session = deleteTarget && findSession(deleteTarget.id);

          if (!session) {
            setDeleteTarget(null);

            return;
          }

          await deleteSession.mutateAsync(session.id);
          setDeleteTarget(null);

          if (isOpen(session)) {
            navigate(PAGE_PATHS.chat, { replace: true });
          }
        }}
        onRename={async (event) => {
          event.preventDefault();

          const session = renameTarget && findSession(renameTarget.id);
          const title = renameTarget?.title.trim();

          if (!(session && title) || updateSession.isPending) {
            return;
          }

          await updateSession.mutateAsync({
            input: { title },
            profileId: session.profileId,
            sessionId: session.id,
          });
          setRenameTarget(null);
        }}
        onRenameTitleChange={(title) =>
          setRenameTarget((current) =>
            current ? { ...current, title } : current
          )
        }
        renameTarget={renameTarget}
        setDeleteTarget={setDeleteTarget}
        setRenameTarget={setRenameTarget}
      />
    </>
  );
}

const SECTION_COLLAPSED_KEY_PREFIX = "nakama-code-section-collapsed:";

/**
 * One project and its code chats, newest first. A search shows its matches,
 * also in a collapsed section, and hides a project that has none.
 */
function ProjectSection({
  active,
  project,
  search,
}: {
  active: boolean;
  project: CodeProject;
  /** The project's answer to the search, or null without a search. */
  search: { error: Error | null; sessions: SessionSummary[] } | null;
}) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const collapsedKey = `${SECTION_COLLAPSED_KEY_PREFIX}${project.path}`;

  const { collapsed: savedCollapsed, toggle } = useLocalStorageFlag(
    collapsedKey,
    () => {
      try {
        return localStorage.getItem(collapsedKey) === "true";
      } catch {
        return false;
      }
    }
  );

  const collapsed = savedCollapsed && !search;

  const startingId = useRunningTurnsStore((state) =>
    state.sessionIds.find((id) => pathname.endsWith(`/${id}`))
  );

  const [waitingForRow, setWaitingForRow] = useState(false);

  useEffect(() => {
    if (!startingId) {
      return;
    }

    setWaitingForRow(true);

    const timer = setTimeout(
      () => setWaitingForRow(false),
      NEW_SESSION_WAIT_MS
    );

    return () => {
      clearTimeout(timer);
      setWaitingForRow(false);
    };
  }, [startingId]);

  const query = useQuery({
    queryFn: () => client.listCodeSessions(project.absolutePath),
    queryKey: queryKeys.codeSessions(project.absolutePath),
    // Only the project in use gets new titles often.
    refetchInterval: ({ state }) => {
      if (!active) {
        return false;
      }

      return waitingForRow &&
        state.data?.sessions.every((session) => session.id !== startingId)
        ? NEW_SESSION_REFRESH_MS
        : CODE_SESSIONS_REFRESH_MS;
    },
  });

  const listed = query.data?.sessions ?? [];
  const sessions = search ? search.sessions : listed;
  const error = search ? search.error : query.error;

  const pullRequestUrls = [
    ...new Set(listed.flatMap((session) => session.pullRequestUrl ?? [])),
  ].sort();

  const pullRequests = useQuery({
    enabled: !collapsed && pullRequestUrls.length > 0,
    placeholderData: keepPreviousData,
    queryFn: () => client.getCodeSessionPullRequests(project.absolutePath),
    queryKey: queryKeys.codeSessionPullRequests(
      project.absolutePath,
      pullRequestUrls
    ),
    // Each read runs `gh`, so only the project in use asks again, and only
    // until every pull request is merged: a closed one can open again, and one
    // with no answer yet can get it.
    refetchInterval: ({ state }) =>
      active &&
      pullRequestUrls.some((url) => state.data?.states[url] !== "merged")
        ? PULL_REQUESTS_REFRESH_MS
        : false,
    retry: false,
    staleTime: PULL_REQUESTS_REFRESH_MS,
  });

  // A project that was not in use can hold old states.
  const refreshPullRequests = useEffectEvent(() => {
    if (!collapsed && pullRequestUrls.length > 0 && pullRequests.isStale) {
      void pullRequests.refetch({ cancelRefetch: false });
    }
  });

  useEffect(() => {
    if (active) {
      refreshPullRequests();
    }
  }, [active]);

  const isOpen = (session: SessionSummary) =>
    pathname === buildChatPath(session.profileId, session.id);

  // A search can hide the open chat, or find one too old for the list.
  const hasOpenChat = listed.some(isOpen) || sessions.some(isOpen);

  // The open chat's project is the one in use: new sessions, pull requests
  // and the chat switcher follow it.
  useEffect(() => {
    if (hasOpenChat) {
      selectCodeProject(project.path);
    }
  }, [hasOpenChat, project.path]);

  if (search && !error && sessions.length === 0) {
    return null;
  }

  return (
    <section
      aria-label={project.name}
      className="group/section flex flex-col gap-0.5"
    >
      <div className="flex h-7 items-center gap-1 px-2">
        <CodeModeProjectMenu
          onRemoved={() => {
            // An open chat too old for the list belongs to the project in use.
            if (
              hasOpenChat ||
              (active && pathname.startsWith(`${PAGE_PATHS.chat}/`))
            ) {
              navigate(PAGE_PATHS.chat);
            }
          }}
          project={project}
        >
          <button
            aria-expanded={!collapsed}
            className="-ml-1 flex h-6 min-w-0 items-center gap-1 rounded-md px-1 text-left text-muted-foreground transition-colors hover:text-foreground data-popup-open:bg-muted data-popup-open:text-foreground"
            onClick={search ? undefined : toggle}
            title={project.path}
            type="button"
          >
            <span className="min-w-0 truncate font-medium text-xs">
              {project.name}
            </span>
            <ArrowDown01Icon
              aria-hidden
              className={cn(
                "size-3 shrink-0 transition-transform",
                collapsed && "-rotate-90"
              )}
            />
          </button>
        </CodeModeProjectMenu>
        <span className="-mr-0.5 ml-auto flex items-center gap-0.5">
          <Button
            aria-label={`New session in ${project.name}`}
            className={cn(
              "size-5 rounded-sm text-muted-foreground hover:text-foreground",
              !active &&
                "opacity-0 focus-visible:opacity-100 group-hover/section:opacity-100"
            )}
            nativeButton={false}
            onClick={() => selectCodeProject(project.path)}
            render={<Link to={PAGE_PATHS.chat} />}
            size="icon-xs"
            title={`New session in ${project.name}`}
            variant="ghost"
          >
            <PencilEdit02Icon
              aria-hidden
              className="size-3.5"
              strokeWidth={1.75}
            />
          </Button>
        </span>
      </div>
      {collapsed ? null : (
        <SectionSessions
          error={error}
          loading={query.isPending}
          pullRequestStates={pullRequests.data?.states}
          sessions={sessions}
        />
      )}
    </section>
  );
}

/** Every saved project, each with a section of its chats or search matches. */
export function ProjectSections({
  active,
  failed,
  loading,
  projects,
  searchQuery = "",
}: {
  active: CodeProject | null;
  failed: boolean;
  loading: boolean;
  projects: CodeProject[];
  searchQuery?: string;
}) {
  // The server searches, because a project's list holds only its newest chats.
  const results = useQueries({
    queries: projects.map((project) => ({
      enabled: searchQuery !== "",
      queryFn: () =>
        client.listCodeSessions(project.absolutePath, { query: searchQuery }),
      queryKey: queryKeys.codeSessionSearch(project.absolutePath, searchQuery),
      // As the list does, and also while a match still runs.
      refetchInterval: ({
        state,
      }: {
        state: { data?: ListSessionsResponse };
      }) =>
        project.path === active?.path ||
        state.data?.sessions.some((session) => session.active)
          ? CODE_SESSIONS_REFRESH_MS
          : false,
    })),
  });

  if (projects.length === 0) {
    let message = "No projects yet";

    if (failed) {
      message = "Projects did not load";
    } else if (loading) {
      message = "Loading…";
    }

    return (
      <p
        className={cn(
          "px-2 py-1.5 text-xs",
          failed ? "text-destructive" : "text-muted-foreground"
        )}
      >
        {message}
      </p>
    );
  }

  const noMatches =
    searchQuery !== "" &&
    results.every((result) => !(result.error || result.data?.sessions.length));

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pt-2 pb-2">
      {noMatches ? (
        <p className="px-2 py-1.5 text-muted-foreground text-xs" role="status">
          {results.some((result) => result.isPending)
            ? "Loading…"
            : "No sessions found"}
        </p>
      ) : null}
      {projects.map((project, index) => (
        <ProjectSection
          active={project.path === active?.path}
          key={project.path}
          project={project}
          search={
            searchQuery
              ? {
                  error: results[index]?.error ?? null,
                  sessions: results[index]?.data?.sessions ?? [],
                }
              : null
          }
        />
      ))}
    </div>
  );
}
