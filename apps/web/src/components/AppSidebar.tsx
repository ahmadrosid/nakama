import { Button } from "@nakama/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@nakama/ui/dropdown-menu";
import { cn } from "@nakama/ui/utils";
import { MoreHorizontalIcon, PanelLeftIcon } from "hugeicons-react";
import type { ElementType } from "react";
import { Link, useLocation } from "react-router-dom";
import { GroupRecents } from "@/components/agent-groups/group-recents";
import { ModeSwitch } from "@/components/CodeModeSidebar";
import { SidebarNotifications } from "@/components/SidebarNotifications";
import { RecentChats } from "@/components/SidebarRecentChats";
import { useAuth } from "@/context/use-auth";
import { usePrefetchAppData } from "@/hooks/use-app-queries";
import { useAutomationUnreadTotal } from "@/hooks/use-automations";
import { useOrgPlugins } from "@/hooks/use-plugins";
import {
  usePinnedPlugins,
  useSidebarCollapsed,
} from "@/hooks/use-sidebar-collapsed";
import { chatProfileIdFromPath } from "@/lib/chat-history";
import {
  isCodeModeAvailable,
  isDesktopApp,
  isMacDesktopApp,
} from "@/lib/code-mode";
import {
  enabledPluginNavEntries,
  groupPath,
  groupRouteFromPath,
  type NavItem,
  navHrefForPage,
  PAGE_PATHS,
  type PageId,
  pageIdFromPath,
  pluginIcon,
  pluginIdFromPath,
  SIDEBAR_PAGE_IDS,
  sidebarPageId,
  visibleNavGroups,
} from "@/lib/navigation";

/** The pages under More. */
const MORE_PAGE_IDS: readonly PageId[] = [
  "composio",
  "automations",
  "customize",
];

export function AppSidebar({
  variant = "shell",
}: {
  /** `drawer` is the copy inside the mobile navigation drawer, where
   * collapsing is pointless because the panel is dismissed instead. */
  variant?: "drawer" | "shell";
}) {
  const location = useLocation();
  const page = sidebarPageId(pageIdFromPath(location.pathname) ?? "chat");
  const groupRoute = groupRouteFromPath(location.pathname);
  const { user, activeOrg } = useAuth();
  const { data: automationUnreadTotal = 0 } = useAutomationUnreadTotal();

  const { collapsed, toggle } = useSidebarCollapsed({
    shortcut: variant === "shell",
  });

  const items = visibleNavGroups({
    isPlatformAdmin: user?.isPlatformAdmin === true,
    orgRole: activeOrg?.role,
  })
    .flatMap((group) => group.items)
    .filter((item) => SIDEBAR_PAGE_IDS.includes(item.id));

  const { data: orgPlugins = [] } = useOrgPlugins();
  const { pinned } = usePinnedPlugins();
  const pinnedIds = new Set(pinned);

  // Built from the enabled list, so a pin hides while its plugin is off.
  const pinnedPlugins = enabledPluginNavEntries(orgPlugins).filter((entry) =>
    pinnedIds.has(entry.pluginId)
  );

  const activePluginId = pluginIdFromPath(location.pathname);

  const onPinnedPlugin = pinnedPlugins.some(
    (entry) => entry.pluginId === activePluginId
  );

  const hrefFor = (id: PageId) =>
    navHrefForPage(id, chatProfileIdFromPath(location.pathname));

  const isActive = (id: PageId) => {
    switch (id) {
      case "customize":
        return (
          !onPinnedPlugin &&
          (page === "customize" || !SIDEBAR_PAGE_IDS.includes(page))
        );
      case "chat":
        return groupRoute
          ? !groupRoute.sessionId
          : page === "chat" && !chatProfileIdFromPath(location.pathname);
      case "groups":
        return location.pathname === PAGE_PATHS.groups;
      default:
        return id === page;
    }
  };

  // Hidden in full; the rail, or the desktop title bar, brings it back.
  if (variant === "shell" && collapsed) {
    return null;
  }

  return (
    <aside
      aria-label="Main navigation"
      className={cn(
        "sidebar-shell flex h-full shrink-0 flex-col overflow-hidden border-border/50 border-r",
        variant === "drawer" && "w-full border-r-0"
      )}
    >
      {/* On macOS the title bar on top of the sidebar takes the header's place. */}
      {variant === "shell" && isMacDesktopApp() ? null : (
        <SidebarHeader
          collapsible={variant === "shell" && !isDesktopApp()}
          onToggle={toggle}
        />
      )}
      <nav className="flex min-h-0 flex-1 flex-col">
        <div className="sidebar-nav-group-items shrink-0">
          {items
            .filter((item) => !MORE_PAGE_IDS.includes(item.id))
            .map((item) => (
              <SidebarNavLink
                active={isActive(item.id)}
                icon={item.icon}
                item={item}
                key={item.id}
                to={
                  item.id === "chat" && groupRoute
                    ? groupPath(groupRoute.groupId)
                    : hrefFor(item.id)
                }
              />
            ))}
          {pinnedPlugins.map((entry) => (
            <SidebarNavLink
              active={entry.pluginId === activePluginId}
              icon={pluginIcon(entry.pluginId)}
              item={{
                description: entry.label,
                icon: pluginIcon(entry.pluginId),
                id: "plugins",
                label: entry.label,
              }}
              key={entry.pluginId}
              to={entry.href}
            />
          ))}
          <SidebarMoreMenu
            automationUnreadTotal={automationUnreadTotal}
            hrefFor={hrefFor}
            isActive={isActive}
            items={items.filter((item) => MORE_PAGE_IDS.includes(item.id))}
          />
        </div>
        {groupRoute ? (
          <GroupRecents groupId={groupRoute.groupId} key={groupRoute.groupId} />
        ) : (
          <RecentChats />
        )}
      </nav>
      <SidebarNotifications collapsed={false} />
    </aside>
  );
}

function SidebarHeader({
  collapsible,
  onToggle,
}: {
  collapsible: boolean;
  onToggle: () => void;
}) {
  const { activeOrg } = useAuth();
  const orgName = activeOrg?.name ?? "";

  return (
    <div className="app-shell-header">
      <span className="min-w-0 flex-1 truncate pl-[3px] text-sm">
        {orgName}
      </span>
      {isCodeModeAvailable() ? <ModeSwitch /> : null}
      {collapsible ? <SidebarCollapseButton onToggle={onToggle} /> : null}
    </div>
  );
}

function SidebarCollapseButton({ onToggle }: { onToggle: () => void }) {
  return (
    <Button
      aria-label="Collapse sidebar"
      className="shrink-0 self-center text-muted-foreground hover:text-foreground"
      onClick={onToggle}
      size="icon-sm"
      title="Collapse sidebar"
      type="button"
      variant="ghost"
    >
      <PanelLeftIcon aria-hidden className="size-4" strokeWidth={1.5} />
    </Button>
  );
}

function SidebarNavLink({
  item,
  icon: Icon,
  active,
  to,
}: {
  item: NavItem;
  icon: ElementType;
  active: boolean;
  to: string;
}) {
  return (
    <Link
      aria-current={active ? "page" : undefined}
      aria-label={item.label}
      className="sidebar-nav-link"
      data-active={active || undefined}
      title={item.description}
      to={to}
    >
      <Icon
        aria-hidden="true"
        className="sidebar-nav-icon"
        strokeWidth={1.75}
      />
      <span className="sidebar-nav-label truncate">{item.label}</span>
    </Link>
  );
}

/** Lights up for the pages in it, and carries the unread count of Automations. */
function SidebarMoreMenu({
  automationUnreadTotal,
  hrefFor,
  isActive,
  items,
}: {
  automationUnreadTotal: number;
  hrefFor: (id: PageId) => string;
  isActive: (id: PageId) => boolean;
  items: NavItem[];
}) {
  const prefetchAppData = usePrefetchAppData();

  const unreadLabel =
    automationUnreadTotal > 0
      ? `, ${automationUnreadTotal} unread automation run${automationUnreadTotal === 1 ? "" : "s"}`
      : "";

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`More${unreadLabel}`}
        className="sidebar-nav-link"
        data-active={items.some((item) => isActive(item.id)) || undefined}
      >
        <MoreHorizontalIcon
          aria-hidden="true"
          className="sidebar-nav-icon"
          strokeWidth={1.75}
        />
        <span className="sidebar-nav-label truncate">More</span>
        <UnreadBadge count={automationUnreadTotal} />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="min-w-48">
        {items.map((item) => {
          const active = isActive(item.id);
          const isAutomations = item.id === "automations";

          return (
            <DropdownMenuItem
              aria-label={`${item.label}${isAutomations ? unreadLabel : ""}`}
              className={cn(
                "h-8 gap-2.5 px-2 text-[13px]",
                active && "bg-muted font-medium"
              )}
              key={item.id}
              onFocus={isAutomations ? prefetchAppData : undefined}
              render={
                <Link
                  aria-current={active ? "page" : undefined}
                  to={hrefFor(item.id)}
                />
              }
            >
              <item.icon
                aria-hidden="true"
                className="size-3.5"
                strokeWidth={1.75}
              />
              {item.label}
              {isAutomations ? (
                <UnreadBadge count={automationUnreadTotal} />
              ) : null}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function UnreadBadge({ count }: { count: number }) {
  return count > 0 ? (
    <span
      aria-hidden
      className="ml-auto inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-primary px-1 font-medium text-[10px] text-primary-foreground tabular-nums leading-none"
    >
      {count > 99 ? "99+" : count}
    </span>
  ) : null;
}
