import type { ProfileSummary } from "@nakama/core";
import { MAX_SESSION_SEARCH_LENGTH } from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@nakama/ui/dropdown-menu";
import { cn } from "@nakama/ui/utils";
import {
  Add01Icon,
  Cancel01Icon,
  MoreHorizontalIcon,
  Notification01Icon,
  Search01Icon,
} from "hugeicons-react";
import type { ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { ModeSwitch } from "@/components/CodeModeSidebar";
import { PluginLogo } from "@/components/PluginLogo";
import { ServiceWorkerUpdateRailButton } from "@/components/ServiceWorkerUpdatePrompt";
import { SidebarUserMenu } from "@/components/SidebarUserMenu";
import { SessionRowSkeletons } from "@/components/sidebar-recents";
import { useAuth } from "@/context/use-auth";
import { useAutomationUnreadTotal } from "@/hooks/use-automations";
import { useNotifications } from "@/hooks/use-notifications";
import { useOrgPlugins } from "@/hooks/use-plugins";
import { useHistorySessionsQuery } from "@/hooks/use-resource-mutations";
import { usePinnedPlugins } from "@/hooks/use-sidebar-collapsed";
import { buildChatPath } from "@/lib/chat-history";
import { isCodeModeAvailable } from "@/lib/code-mode";
import {
  enabledPluginNavEntries,
  navHrefForPage,
  PAGE_PATHS,
  type PageId,
  pageIdFromPath,
  SIDEBAR_PAGE_IDS,
  sidebarPageId,
  visibleNavGroups,
} from "@/lib/navigation";

const ROUND_BUTTON_CLASS =
  "size-12 shrink-0 rounded-full bg-background text-foreground hover:bg-background/70";

const PLACE_BUTTON_CLASS =
  "relative flex h-11 w-10 shrink-0 items-center justify-center rounded-full text-foreground aria-[current=page]:text-primary";

/** The pages with their own button in the footer; the rest are in its menu. */
const FOOTER_PAGE_IDS: readonly PageId[] = ["groups", "files", "automations"];

export function MobileNavHeader({
  onCreateAgent,
  onSearchChange,
  search,
}: {
  /** Absent when this user cannot create an agent. */
  onCreateAgent?: () => void;
  /** `null` closes the search. */
  onSearchChange: (search: string | null) => void;
  search: string | null;
}) {
  const { totalCount } = useNotifications();

  if (search !== null) {
    return (
      <div className="mx-3 my-1.5 flex h-12 shrink-0 items-center gap-2.5 rounded-full bg-background pr-1 pl-3.5">
        <Search01Icon aria-hidden className="size-5.5 shrink-0" />
        <input
          aria-label="Search agents and chats"
          autoFocus
          className="min-w-0 flex-1 bg-transparent caret-primary outline-none"
          maxLength={MAX_SESSION_SEARCH_LENGTH}
          onChange={(event) => onSearchChange(event.target.value)}
          type="text"
          value={search}
        />
        <Button
          aria-label="Close search"
          className="size-10 rounded-full"
          onClick={() => onSearchChange(null)}
          type="button"
          variant="ghost"
        >
          <Cancel01Icon aria-hidden className="size-5" />
        </Button>
      </div>
    );
  }

  return (
    <div className="flex h-15 shrink-0 items-center gap-2 px-4">
      <Button
        aria-label="Search agents and chats"
        className={cn(ROUND_BUTTON_CLASS, "mr-auto")}
        onClick={() => onSearchChange("")}
        type="button"
        variant="ghost"
      >
        <Search01Icon aria-hidden className="size-5.5" />
      </Button>
      {isCodeModeAvailable() ? <ModeSwitch className="bg-background" /> : null}
      <ServiceWorkerUpdateRailButton />
      <Button
        aria-label={
          totalCount > 0 ? `Notifications, ${totalCount} new` : "Notifications"
        }
        className={cn(ROUND_BUTTON_CLASS, "relative")}
        nativeButton={false}
        render={<Link to={PAGE_PATHS.notifications} />}
        variant="ghost"
      >
        <Notification01Icon aria-hidden className="size-5.5" />
        {totalCount > 0 ? (
          <span
            aria-hidden
            className="absolute top-2.5 right-3 size-2.5 rounded-full border-2 border-background bg-primary"
          />
        ) : null}
      </Button>
      {onCreateAgent ? (
        <Button
          aria-label="New agent"
          className={ROUND_BUTTON_CLASS}
          onClick={onCreateAgent}
          type="button"
          variant="ghost"
        >
          <Add01Icon aria-hidden className="size-5.5" />
        </Button>
      ) : null}
    </div>
  );
}

export function MobileNavLabel({ children }: { children: ReactNode }) {
  return (
    <h2 className="px-3 pb-2 font-medium text-[15px] text-muted-foreground">
      {children}
    </h2>
  );
}

export function MobileNavDivider() {
  return (
    <div aria-hidden className="mx-3 my-2.5 h-px shrink-0 bg-foreground/10" />
  );
}

export function MobileNavEmpty({
  onCreateAgent,
}: {
  onCreateAgent?: () => void;
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-5 pb-14">
      <div
        aria-hidden
        className="relative size-22 rounded-3xl bg-foreground/10 before:absolute before:top-[63%] before:left-[27%] before:h-1 before:w-3.5 before:rounded-full before:bg-background after:absolute after:top-[63%] after:right-[27%] after:h-1 after:w-3.5 after:rounded-full after:bg-background"
      />
      <h2 className="font-semibold text-2xl tracking-tight">No agents yet</h2>
      {onCreateAgent ? (
        <Button
          className="h-13 rounded-full px-7 text-[17px]"
          onClick={onCreateAgent}
          type="button"
        >
          New agent
        </Button>
      ) : null}
    </div>
  );
}

/** The open agent's chats that match the search. */
export function MobileNavChatResults({
  profile,
  searchQuery,
}: {
  profile: ProfileSummary;
  searchQuery: string;
}) {
  const { data, error, fetchNextPage, hasNextPage, isLoading } =
    useHistorySessionsQuery(profile.id, searchQuery);

  if (!(isLoading || error) && data.length === 0) {
    return null;
  }

  return (
    <section>
      <MobileNavLabel>Chats</MobileNavLabel>
      {isLoading ? <SessionRowSkeletons /> : null}
      {error ? (
        <p className="px-3 text-muted-foreground text-sm" role="status">
          Couldn’t search chats.
        </p>
      ) : null}
      {data.map((session) => (
        <Link
          className="flex h-11.5 items-center gap-2.5 px-3 text-base"
          key={session.id}
          to={buildChatPath(profile.id, session.id)}
        >
          <span className="min-w-0 flex-1 truncate">
            {session.title?.trim() || "Untitled chat"}
          </span>
          <span className="max-w-24 shrink-0 truncate text-muted-foreground text-sm">
            {profile.name}
          </span>
        </Link>
      ))}
      {hasNextPage ? (
        <Button
          className="h-11 px-3 text-muted-foreground"
          onClick={() => void fetchNextPage()}
          type="button"
          variant="ghost"
        >
          Show more
        </Button>
      ) : null}
    </section>
  );
}

export function MobileNavFooter({
  organization,
}: {
  /** The organization name, as the button for its menu when it has one. */
  organization: ReactNode;
}) {
  const { pathname } = useLocation();
  const { activeOrg, user } = useAuth();
  const { data: automationUnreadTotal = 0 } = useAutomationUnreadTotal();
  const { data: orgPlugins = [] } = useOrgPlugins();
  const { pinned } = usePinnedPlugins();
  const page = pageIdFromPath(pathname);

  const items = visibleNavGroups({
    isPlatformAdmin: user?.isPlatformAdmin === true,
    orgRole: activeOrg?.role,
    permissions: activeOrg?.permissions,
  }).flatMap((group) => group.items);

  // The agent rows already start a new chat.
  const menuItems = items.filter(
    (item) =>
      item.id !== "chat" &&
      SIDEBAR_PAGE_IDS.includes(item.id) &&
      !FOOTER_PAGE_IDS.includes(item.id)
  );

  const pinnedPlugins = enabledPluginNavEntries(orgPlugins).filter((entry) =>
    pinned.includes(entry.pluginId)
  );

  return (
    <div className="flex h-14 shrink-0 items-center gap-2.5 pr-3 pl-4">
      <SidebarUserMenu large />
      <div className="min-w-0 flex-1">{organization}</div>
      <nav
        aria-label="Places"
        className="flex h-12 shrink-0 items-center rounded-full bg-background px-1.5"
      >
        {FOOTER_PAGE_IDS.flatMap((id) => {
          const item = items.find((candidate) => candidate.id === id);

          if (!item) {
            return [];
          }

          const unread = id === "automations" ? automationUnreadTotal : 0;

          return (
            <Link
              aria-current={page === id ? "page" : undefined}
              aria-label={
                unread > 0 ? `${item.label}, ${unread} unread` : item.label
              }
              className={PLACE_BUTTON_CLASS}
              key={id}
              to={navHrefForPage(id)}
            >
              <item.icon aria-hidden className="size-5.5" />
              {unread > 0 ? (
                <span
                  aria-hidden
                  className="absolute top-2 right-1.5 size-2.5 rounded-full border-2 border-background bg-primary"
                />
              ) : null}
            </Link>
          );
        })}
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <button
                aria-label="More places"
                className={PLACE_BUTTON_CLASS}
                type="button"
              />
            }
          >
            <MoreHorizontalIcon aria-hidden className="size-5.5" />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="min-w-48"
            side="top"
            sideOffset={8}
          >
            {menuItems.map((item) => (
              <DropdownMenuItem
                className="min-h-11"
                key={item.id}
                render={
                  <Link
                    aria-current={
                      page && sidebarPageId(page) === item.id
                        ? "page"
                        : undefined
                    }
                    to={navHrefForPage(item.id)}
                  />
                }
              >
                <item.icon aria-hidden className="size-4" />
                {item.label}
              </DropdownMenuItem>
            ))}
            {pinnedPlugins.map((entry) => (
              <DropdownMenuItem
                className="min-h-11"
                key={entry.pluginId}
                render={<Link to={entry.href} />}
              >
                <PluginLogo className="size-4" plugin={entry.logo} />
                {entry.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </nav>
    </div>
  );
}
