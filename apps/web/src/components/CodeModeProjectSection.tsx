import type {
  CodeProject,
  CodeSessionPullRequestState,
  ListSessionsResponse,
  SessionSummary,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { cn } from "@nakama/ui/utils";
import { keepPreviousData, useQueries, useQuery } from "@tanstack/react-query";
import { ArrowDown01Icon, PencilEdit02Icon } from "hugeicons-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { BranchesButton } from "@/components/CodeModeBranchesDialog";
import { CodeModeProjectMenu } from "@/components/CodeModeProjectMenu";
import { CodeModeSessionGroup } from "@/components/CodeModeSessionGroup";
import { SessionMenu, SessionRow } from "@/components/CodeModeSessionRow";
import {
  RecentChatsDialogs,
  type SessionTarget,
} from "@/components/sidebar-recents";
import { useFinishedSessionsStore } from "@/context/finished-sessions-store";
import { useRunningTurnsStore } from "@/context/running-turns-store";
import {
  useDeleteSessionMutation,
  useUpdateSessionMutation,
} from "@/hooks/use-resource-mutations";
import { useLocalStorageFlag } from "@/hooks/use-sidebar-collapsed";
import { buildChatPath } from "@/lib/chat-history";
import { client, formatError } from "@/lib/client";
import {
  matchesFilter,
  NO_SESSION_FILTER,
  type SessionFilter,
  selectCodeProject,
  useCodeGroups,
} from "@/lib/code-mode";
import { groupSessions } from "@/lib/code-worktrees";
import { PAGE_PATHS } from "@/lib/navigation";
import { queryKeys } from "@/lib/query-keys";

// AI titles come after a chat's first turn, so the list checks back now and then.
export const CODE_SESSIONS_REFRESH_MS = 15_000;

const NEW_SESSION_REFRESH_MS = 1000;

const NEW_SESSION_WAIT_MS = 10_000;

export const PULL_REQUESTS_REFRESH_MS = 60_000;

function useSessionGroups(
  project: CodeProject,
  shown: SessionSummary[],
  listsAll: boolean
) {
  const grouped = useCodeGroups();

  const trees = useQuery({
    enabled: grouped && project.isGit,
    queryFn: ({ signal }) =>
      client.listCodeWorktrees(project.absolutePath, signal),
    queryKey: queryKeys.codeWorktrees(project.absolutePath),
  });

  return grouped
    ? groupSessions(shown, listsAll ? trees.data?.worktrees : [])
    : [];
}

function emptyText(loading: boolean, listed: boolean) {
  if (listed) {
    return "No matching sessions";
  }

  return loading ? "Loading…" : "No sessions yet";
}

/** A section's chats, with their rename and delete dialogs. */
function SectionSessions({
  error,
  filter,
  loading,
  project,
  pullRequestStates,
  searching,
  sessions,
}: {
  error: Error | null;
  filter: SessionFilter;
  loading: boolean;
  project: CodeProject;
  pullRequestStates: Record<string, CodeSessionPullRequestState> | undefined;
  searching: boolean;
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

  const stateOf = (session: SessionSummary) =>
    pullRequestStates?.[session.pullRequestUrl ?? ""];

  const shown = sessions.filter((session) =>
    matchesFilter(session, stateOf(session), filter)
  );

  const finishedIds = useFinishedSessionsStore((state) => state.sessionIds);

  const groups = useSessionGroups(
    project,
    shown,
    !searching && shown.length === sessions.length
  );

  const row = (session: SessionSummary) => (
    <li className="group/row relative" key={session.id}>
      <SessionRow
        finished={finishedIds.includes(session.id)}
        open={isOpen(session)}
        pullRequestState={stateOf(session)}
        session={session}
      />
      {session.active ? null : (
        <SessionMenu
          onDelete={setDeleteTarget}
          onRename={setRenameTarget}
          session={session}
        />
      )}
    </li>
  );

  return (
    <>
      {error ? (
        <p className="px-2 py-1.5 text-destructive text-xs">
          {formatError(error)}
        </p>
      ) : shown.length === 0 && groups.length === 0 ? (
        <p className="px-2 py-1.5 text-muted-foreground text-xs">
          {emptyText(loading, sessions.length > 0)}
        </p>
      ) : (
        <ul className="flex flex-col gap-0.5">
          {groups.length > 0
            ? groups.map((group) => (
                <CodeModeSessionGroup
                  group={group}
                  key={group.worktree?.path ?? ""}
                  project={project}
                >
                  {row}
                </CodeModeSessionGroup>
              ))
            : shown.map(row)}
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

function useFinishedDots(sessions: SessionSummary[], pathname: string) {
  const localIds = useRunningTurnsStore((state) => state.sessionIds);
  const finish = useFinishedSessionsStore((state) => state.finish);
  const clear = useFinishedSessionsStore((state) => state.clear);
  const running = useRef(new Set<string>());

  useEffect(() => {
    const localRuns = new Set(localIds);

    for (const session of sessions) {
      const open = pathname === buildChatPath(session.profileId, session.id);
      const runs = session.active || localRuns.has(session.id);

      if (open || runs) {
        clear(session.id);
      } else if (running.current.has(session.id)) {
        finish(session.id);
      }

      if (runs) {
        running.current.add(session.id);
      } else {
        running.current.delete(session.id);
      }
    }
  }, [clear, finish, localIds, pathname, sessions]);
}

const NO_SESSIONS: SessionSummary[] = [];

const SECTION_COLLAPSED_KEY_PREFIX = "nakama-code-section-collapsed:";

/**
 * One project and its code chats, newest first. A search shows its matches,
 * also in a collapsed section, and hides a project that has none.
 */
function ProjectSection({
  active,
  filter,
  project,
  search,
}: {
  active: boolean;
  filter: SessionFilter;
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

  const listed = query.data?.sessions ?? NO_SESSIONS;
  useFinishedDots(listed, pathname);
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
          <BranchesButton project={project} />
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
          filter={filter}
          loading={query.isPending}
          project={project}
          pullRequestStates={pullRequests.data?.states}
          searching={search !== null}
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
  filter = NO_SESSION_FILTER,
  loading,
  projects,
  searchQuery = "",
}: {
  active: CodeProject | null;
  failed: boolean;
  filter?: SessionFilter;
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
          filter={filter}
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
