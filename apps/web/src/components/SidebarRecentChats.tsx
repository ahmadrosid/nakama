import { Button } from "@nakama/ui/button";
import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { SessionTarget } from "@/components/SidebarRecentChatRow";
import { useRecentChatTree } from "@/components/SidebarRecentChatTree";
import {
  PinnedChats,
  RecentChatSearch,
  RecentChatsDialogs,
  RecentsHeader,
  SessionRowSkeletons,
} from "@/components/sidebar-recents";
import { useActiveChatProfile } from "@/context/use-active-chat-profile";
import { useAuth } from "@/context/use-auth";
import { useProfilesQuery } from "@/hooks/use-app-queries";
import {
  useDeleteSessionMutation,
  useHistorySessionsQuery,
  useUpdateSessionMutation,
} from "@/hooks/use-resource-mutations";
import { useLocalStorageFlag } from "@/hooks/use-sidebar-collapsed";
import {
  buildChatPath,
  chatProfileIdFromPath,
  resolveRecentChatsProfileId,
} from "@/lib/chat-history";
import { navHrefForPage } from "@/lib/navigation";
import { useSessionSearch } from "@/lib/session-list";
import {
  getInitialRecentsCollapsed,
  SIDEBAR_RECENTS_COLLAPSED_KEY,
} from "@/lib/sidebar";

/** How many chats the phone drawer shows first, and adds each time. */
export const DRAWER_CHAT_PAGE = 6;

export function RecentChats({
  drawer = false,
}: {
  /** The list below the open agent in the phone drawer, with no headings. */
  drawer?: boolean;
} = {}) {
  const location = useLocation();
  const navigate = useNavigate();
  const { activeOrg } = useAuth();
  const { profileId: liveChatProfileId, orgId } = useActiveChatProfile();
  const { data: profiles = [] } = useProfilesQuery();

  const profileId =
    resolveRecentChatsProfileId({
      liveChatProfileId:
        chatProfileIdFromPath(location.pathname) ??
        (orgId === activeOrg?.id ? liveChatProfileId : null),
      orgId: activeOrg?.id,
      profiles,
      search: location.search,
    }) ?? "";

  const history = useHistorySessionsQuery(profileId, undefined, true);
  const { search, searchQuery, setSearch } = useSessionSearch();
  // Idle until there is a search, then its own paged list.
  const results = useHistorySessionsQuery(profileId, searchQuery);
  const list = searchQuery ? results : history;
  const { data: sessions } = history;
  const { fetchNextPage, hasNextPage, isFetchingNextPage } = list;
  const [limit, setLimit] = useState(DRAWER_CHAT_PAGE);
  const [pageEnd, setPageEnd] = useState<HTMLDivElement | null>(null);
  // Rebuilt after each page, because an observer reports only changes: a page
  // too short to push the sentinel out of view would otherwise be the last.
  useEffect(() => {
    if (!(pageEnd && hasNextPage) || isFetchingNextPage) {
      return;
    }

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          void fetchNextPage();
        }
      },
      // The list scrolls inside its own box, so that box is the root, and the
      // margin starts the next page a little before the end comes into view.
      { root: pageEnd.parentElement, rootMargin: "0px 0px 200px 0px" }
    );

    observer.observe(pageEnd);

    return () => observer.disconnect();
  }, [pageEnd, hasNextPage, isFetchingNextPage, fetchNextPage]);

  const updateSession = useUpdateSessionMutation();
  const deleteSession = useDeleteSessionMutation();
  const [deleteTarget, setDeleteTarget] = useState<SessionTarget | null>(null);
  const [renameTarget, setRenameTarget] = useState<SessionTarget | null>(null);

  const { collapsed, toggle } = useLocalStorageFlag(
    SIDEBAR_RECENTS_COLLAPSED_KEY,
    getInitialRecentsCollapsed
  );

  const pinnedSessions = sessions.filter((session) => session.pinned);

  const {
    orderedRecent,
    renderSession,
    renderTree,
    orderError,
    topLevelCount,
  } = useRecentChatTree(
    profileId,
    sessions,
    setRenameTarget,
    setDeleteTarget,
    drawer
  );

  const renderList = (rows: typeof sessions, emptyText: string) => (
    <div className="no-scrollbar min-h-0 overflow-y-auto">
      {list.isLoading && <SessionRowSkeletons />}
      {list.error && (
        <p className="px-3 py-2 text-muted-foreground text-xs" role="status">
          {searchQuery
            ? "Couldn’t search chats."
            : "Couldn’t load recent chats."}
        </p>
      )}
      {!(list.isLoading || list.error) && rows.length === 0 && (
        <p className="px-3 py-2 text-muted-foreground text-xs">{emptyText}</p>
      )}
      {rows === orderedRecent
        ? renderTree(null)
        : rows.map((session) => renderSession(session))}
      {orderError && (
        <p className="px-3 text-destructive text-xs" role="status">
          Couldn’t save chat order.
        </p>
      )}
      {isFetchingNextPage && <SessionRowSkeletons />}
      {hasNextPage && <div aria-hidden="true" ref={setPageEnd} />}
    </div>
  );

  const drawerList = () => (
    <>
      {history.isLoading ? <SessionRowSkeletons /> : null}
      {history.error || !(history.isLoading || sessions.length > 0) ? (
        <p className="px-3 py-3 text-base text-muted-foreground" role="status">
          {history.error ? "Couldn’t load recent chats." : "No chats yet"}
        </p>
      ) : null}
      {pinnedSessions.map((session) => renderSession(session))}
      {renderTree(null, 0, limit)}
      {topLevelCount > limit || hasNextPage ? (
        <Button
          className="h-11.5 w-full justify-start rounded-2xl px-3 font-normal text-base text-muted-foreground"
          disabled={isFetchingNextPage}
          onClick={() => {
            setLimit(limit + DRAWER_CHAT_PAGE);

            if (hasNextPage && topLevelCount <= limit + DRAWER_CHAT_PAGE) {
              void fetchNextPage();
            }
          }}
          type="button"
          variant="ghost"
        >
          Show more
        </Button>
      ) : null}
    </>
  );

  return (
    <div className={drawer ? undefined : "mt-5 flex min-h-0 flex-1 flex-col"}>
      {!drawer && (sessions.length > 0 || search) ? (
        <RecentChatSearch
          onChange={setSearch}
          search={search}
          searchQuery={searchQuery}
        />
      ) : null}
      {drawer ? (
        drawerList()
      ) : searchQuery ? (
        renderList(results.data, "No chats match")
      ) : (
        <>
          <PinnedChats renderRow={renderSession} rows={pinnedSessions} />
          <RecentsHeader
            collapsed={collapsed}
            newChatHref={navHrefForPage("chat", profileId)}
            onToggle={toggle}
          />
          {collapsed ? null : renderList(orderedRecent, "No recent chats")}
        </>
      )}
      <RecentChatsDialogs
        deleteTarget={deleteTarget}
        onDelete={async () => {
          if (!deleteTarget) {
            return;
          }

          await deleteSession.mutateAsync(deleteTarget.id);
          setDeleteTarget(null);

          if (location.pathname === buildChatPath(profileId, deleteTarget.id)) {
            navigate(navHrefForPage("chat", profileId), { replace: true });
          }
        }}
        onRename={async (event) => {
          event.preventDefault();

          if (!renameTarget || updateSession.isPending) {
            return;
          }

          const title = renameTarget.title.trim();

          if (!title) {
            return;
          }

          await updateSession.mutateAsync({
            input: { title },
            profileId,
            sessionId: renameTarget.id,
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
    </div>
  );
}
