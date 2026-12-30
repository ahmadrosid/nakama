import type {
  CodeProject,
  CodeSessionWorktree,
  CodeWorktree,
  SessionSummary,
} from "@nakama/core/contract";
import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { client } from "@/lib/client";
import { setCodeWorktree } from "@/lib/code-mode";
import { PAGE_PATHS } from "@/lib/navigation";
import { queryKeys } from "@/lib/query-keys";

export interface SessionGroup {
  sessions: SessionSummary[];
  worktree: CodeSessionWorktree | null;
}

export function groupSessions(
  sessions: SessionSummary[],
  worktrees: CodeWorktree[] = []
): SessionGroup[] {
  const local: SessionGroup = { sessions: [], worktree: null };
  const groups = new Map<string, SessionGroup>();

  for (const session of sessions) {
    const { worktree } = session;

    if (!worktree) {
      local.sessions.push(session);
      continue;
    }

    const group = groups.get(worktree.path) ?? { sessions: [], worktree };
    group.sessions.push(session);
    groups.set(worktree.path, group);
  }

  for (const { absolutePath, name } of worktrees) {
    if (!groups.has(absolutePath)) {
      const worktree = { name, path: absolutePath };
      groups.set(absolutePath, { sessions: [], worktree });
    }
  }

  return groups.size === 0 ? [] : [local, ...groups.values()];
}

export function sessionsInSidebarOrder(
  sessions: SessionSummary[],
  grouped: boolean
): SessionSummary[] {
  const groups = grouped ? groupSessions(sessions) : [];

  return groups.length > 0
    ? groups.flatMap((group) => group.sessions)
    : sessions;
}

export interface CodeWorktreeStart {
  worktree: { name: string; projectPath: string };
}

export function useWorktreeStart(project: CodeProject | null) {
  const projectPath = project?.path;
  const folder = project?.absolutePath ?? "";
  const { state }: { state: Partial<CodeWorktreeStart> | null } = useLocation();
  const navigate = useNavigate();
  const start = state?.worktree;
  const named = start?.projectPath === projectPath ? start?.name : undefined;

  const trees = useQuery({
    enabled: Boolean(folder && named),
    queryFn: ({ signal }) => client.listCodeWorktrees(folder, signal),
    queryKey: queryKeys.codeWorktrees(folder),
    staleTime: 0,
  });

  // Removed here, in the sidebar or in a terminal: a task cannot start in it.
  const gone =
    named !== undefined &&
    trees.isSuccess &&
    !trees.isFetching &&
    !trees.data.worktrees.some((tree) => tree.name === named && !tree.missing);

  const picked = gone ? undefined : named;

  useEffect(() => {
    if (gone) {
      navigate(PAGE_PATHS.chat, { replace: true });
    }
  }, [gone, navigate]);

  const pickWorktree = (name: string | null) => {
    if (name && projectPath) {
      const next: CodeWorktreeStart = { worktree: { name, projectPath } };
      navigate(PAGE_PATHS.chat, { replace: true, state: next });

      return;
    }

    setCodeWorktree(false);

    if (picked) {
      navigate(PAGE_PATHS.chat, { replace: true });
    }
  };

  return { picked, pickWorktree };
}
