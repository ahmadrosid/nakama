import { ContextMenu } from "@base-ui/react/context-menu";
import type { ProfileSummary } from "@nakama/core";
import type { AgentGroup } from "@nakama/core/agent-groups";
import type { AcpAgentPresetSummary, ToolSummary } from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { ConfirmDialog } from "@nakama/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@nakama/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@nakama/ui/tooltip";
import { cn } from "@nakama/ui/utils";
import {
  Delete02Icon,
  FilterMailIcon,
  PanelLeftIcon,
  PencilEdit02Icon,
  PinIcon,
  PinOffIcon,
  PlusSignSquareIcon,
  Tick02Icon,
} from "hugeicons-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { GroupAvatar } from "@/components/agent-groups/GroupAvatar";
import { GroupDialog } from "@/components/agent-groups/group-dialog";
import { GroupRecents } from "@/components/agent-groups/group-recents";
import {
  MobileNavChatResults,
  MobileNavDivider,
  MobileNavEmpty,
  MobileNavFooter,
  MobileNavHeader,
  MobileNavLabel,
} from "@/components/mobile-agent-nav";
import { useOrgSwitcher } from "@/components/OrgSwitcher";
import { ProfileAdminPlusButton } from "@/components/ProfileAdminPlusButton";
import { ProfileAvatar } from "@/components/ProfileAvatar";
import { ProfileCreateDialog } from "@/components/ProfileCreateDialog";
import { ServiceWorkerUpdateRailButton } from "@/components/ServiceWorkerUpdatePrompt";
import { SidebarNotifications } from "@/components/SidebarNotifications";
import { RecentChats } from "@/components/SidebarRecentChats";
import { SidebarUserMenu } from "@/components/SidebarUserMenu";
import { useActiveChatProfile } from "@/context/use-active-chat-profile";
import { useAuth } from "@/context/use-auth";
import { useTheme } from "@/context/use-theme";
import {
  useAgentGroupsQuery,
  useDeleteGroup,
  useRailPinsQuery,
  useRailUsageQuery,
  useToggleRailPin,
} from "@/hooks/use-agent-groups";
import { useProfilesQuery } from "@/hooks/use-app-queries";
import { useSelectProfile } from "@/hooks/use-select-profile";
import { isChatSessionPath } from "@/lib/chat-history";
import {
  groupPath,
  groupRouteFromPath,
  navHrefForPage,
  PAGE_PATHS,
  profilePath,
} from "@/lib/navigation";
import { canAdministerAgent, hasOrgPermission } from "@/lib/org-roles";
import { useSessionSearch } from "@/lib/session-list";
import { markLogoSrc } from "@/lib/theme";

// Members create plain agents; tools and host-run agents stay with admins.
const NO_PRESETS: AcpAgentPresetSummary[] = [];

const NO_TOOLS: ToolSummary[] = [];

const RAIL_SORT_STORAGE_KEY = "rail-sort";

// A shorter rail shows every agent at a glance, so it has no sort button.
const RAIL_SORT_MIN_AGENTS = 4;

const RAIL_SORTS = [
  { label: "Name", value: "name" },
  { label: "Most used", value: "used" },
  { label: "Recently used", value: "recent" },
] as const;

type RailSort = (typeof RAIL_SORTS)[number]["value"];

type RailUsage = { chats: number; lastUsedAt: string } | undefined;

function readStoredRailSort(): RailSort {
  try {
    const stored = localStorage.getItem(RAIL_SORT_STORAGE_KEY);

    return RAIL_SORTS.find((sort) => sort.value === stored)?.value ?? "name";
  } catch {
    return "name";
  }
}

/** Puts the more used agent first; equal agents keep the order they came in. */
function compareRailUsage(
  left: RailUsage,
  right: RailUsage,
  sort: RailSort
): number {
  if (sort === "used") {
    return (right?.chats ?? 0) - (left?.chats ?? 0);
  }

  if (sort === "recent") {
    return (right?.lastUsedAt ?? "").localeCompare(left?.lastUsedAt ?? "");
  }

  return 0;
}

export function RailMenu({
  canSort,
  children,
  onSort,
  sort,
}: {
  canSort: boolean;
  /** Text for the button in place of the icon; it stays when there is no menu. */
  children?: ReactNode;
  onSort: (sort: RailSort) => void;
  sort: RailSort;
}) {
  const orgSwitcher = useOrgSwitcher();

  if (!(canSort || orgSwitcher)) {
    return children;
  }

  const label = [
    canSort ? "Sort agents" : null,
    orgSwitcher ? "Switch organization" : null,
  ]
    .filter(Boolean)
    .join(" · ");

  function handleSort(next: RailSort) {
    onSort(next);

    try {
      localStorage.setItem(RAIL_SORT_STORAGE_KEY, next);
    } catch {
      // Private mode or a full quota: the sort then lasts for this visit only.
    }
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              aria-label={label}
              className={
                children
                  ? "h-11 max-w-full px-0 hover:bg-transparent"
                  : "shrink-0 text-muted-foreground hover:text-foreground"
              }
              size={children ? "default" : "icon-sm"}
              title={label}
              type="button"
              variant="ghost"
            >
              {children ?? <FilterMailIcon aria-hidden className="size-4" />}
            </Button>
          }
        />
        <DropdownMenuContent
          className={orgSwitcher ? "w-64" : "w-44"}
          side={children ? "top" : "right"}
          sideOffset={8}
        >
          {canSort ? (
            <>
              <div className="px-1.5 py-1 font-medium text-muted-foreground text-xs">
                Sort agents by
              </div>
              {RAIL_SORTS.map((option) => (
                <DropdownMenuCheckboxItem
                  checked={sort === option.value}
                  key={option.value}
                  onCheckedChange={() => handleSort(option.value)}
                >
                  <span className="flex-1">{option.label}</span>
                  {sort === option.value ? (
                    <Tick02Icon aria-hidden className="text-primary" />
                  ) : null}
                </DropdownMenuCheckboxItem>
              ))}
            </>
          ) : null}
          {canSort && orgSwitcher ? <DropdownMenuSeparator /> : null}
          {orgSwitcher?.menuGroup}
        </DropdownMenuContent>
      </DropdownMenu>
      {orgSwitcher?.dialogs}
    </>
  );
}

type RailItem =
  | { id: string; kind: "agent"; profile: ProfileSummary }
  | { id: string; kind: "group"; group: AgentGroup };

function RailDivider() {
  return (
    <div aria-hidden="true" className="my-0.5 h-px w-5 shrink-0 bg-border" />
  );
}

type ProfileRailProps = {
  /** Set while the sidebar is collapsed and nothing else can open it. */
  onExpand?: () => void;
  onNavigate?: () => void;
  /** `drawer` is the phone navigation: named rows, with the open agent's chats. */
  variant?: "drawer" | "rail";
};

function RailLogo() {
  const { resolvedTheme } = useTheme();

  return (
    <div className="flex size-7 shrink-0 items-center justify-center">
      <img
        alt="Nakama"
        className="size-5.5 -translate-y-px object-contain"
        src={markLogoSrc(resolvedTheme)}
      />
    </div>
  );
}

function RailExpandButton({ onExpand }: { onExpand: () => void }) {
  return (
    <Button
      aria-label="Expand sidebar"
      className="shrink-0 text-muted-foreground hover:text-foreground"
      onClick={onExpand}
      size="icon-sm"
      title="Expand sidebar"
      type="button"
      variant="ghost"
    >
      <PanelLeftIcon aria-hidden className="size-4" strokeWidth={1.75} />
    </Button>
  );
}

function RailFooter({ notifications }: { notifications: boolean }) {
  return (
    <div className="flex shrink-0 flex-col items-center gap-2">
      {notifications ? <SidebarNotifications collapsed /> : null}
      <ServiceWorkerUpdateRailButton />
      <SidebarUserMenu />
    </div>
  );
}

export function ProfileRail({
  onExpand,
  onNavigate,
  variant = "rail",
}: ProfileRailProps = {}) {
  const drawer = variant === "drawer";
  const { activeProfileId, profiles, selectProfile } = useSelectProfile();

  const { user, activeOrg } = useAuth();
  const { syncForOrg } = useActiveChatProfile();
  const navigate = useNavigate();
  const location = useLocation();
  const [createOpen, setCreateOpen] = useState(false);
  const { isSuccess: profilesLoaded } = useProfilesQuery();
  const { search, searchQuery, setSearch } = useSessionSearch();
  const [searchOpen, setSearchOpen] = useState(false);
  const [chatsOpen, setChatsOpen] = useState(true);
  const { data: groups = [] } = useAgentGroupsQuery();
  const { data: pins = [] } = useRailPinsQuery();
  const togglePin = useToggleRailPin();
  const [storedSort, setSort] = useState(readStoredRailSort);
  const canSort = profiles.length >= RAIL_SORT_MIN_AGENTS;
  // Without the button the user cannot leave a usage sort, so it does not apply.
  const sort = canSort ? storedSort : "name";
  const { data: usage = {} } = useRailUsageQuery(sort !== "name");
  // A long press opens the pin menu, and lifting the finger then fires a
  // click; for a moment that click neither navigates nor closes the menu.
  const menuOpenedAt = useRef(0);
  const [menuItemId, setMenuItemId] = useState<string | null>(null);
  const [editingGroup, setEditingGroup] = useState<AgentGroup | null>(null);
  const [deletingGroup, setDeletingGroup] = useState<AgentGroup | null>(null);
  const deleteGroup = useDeleteGroup();
  const openGroupId = groupRouteFromPath(location.pathname)?.groupId ?? null;

  useEffect(() => {
    if (profiles.length === 0) {
      return;
    }

    syncForOrg({ orgId: activeOrg?.id ?? null, profiles });
  }, [activeOrg?.id, profiles, syncForOrg]);

  const orderedProfiles = profiles.toSorted(
    (left, right) =>
      Number(right.isSuper) - Number(left.isSuper) ||
      compareRailUsage(usage[left.id], usage[right.id], sort)
  );

  function handleSelectProfile(profileId: string) {
    onNavigate?.();
    selectProfile(profileId);
  }

  /** Same rule as the server: admins edit any agent, members their own. */
  function canEditAgent(profile: ProfileSummary): boolean {
    return (
      user?.isPlatformAdmin === true ||
      canAdministerAgent(profile, activeOrg) ||
      (!profile.isSuper && profile.ownerUserId === user?.id)
    );
  }

  function openGroup(groupId: string) {
    onNavigate?.();
    navigate(groupPath(groupId));
  }

  const allItems: RailItem[] = [
    ...orderedProfiles.map((profile) => ({
      id: profile.id,
      kind: "agent" as const,
      profile,
    })),
    ...groups.map((group) => ({ group, id: group.id, kind: "group" as const })),
  ];

  // Pinned agents and groups lead the rail, latest pin first.
  const pinnedItems = pins.flatMap(
    (id) => allItems.find((item) => item.id === id) ?? []
  );

  const pinnedIds = new Set(pins);

  const agentItems = allItems.filter(
    (item) => item.kind === "agent" && !pinnedIds.has(item.id)
  );

  const groupItems = allItems.filter(
    (item) => item.kind === "group" && !pinnedIds.has(item.id)
  );

  function renderItem(item: RailItem) {
    const name = item.kind === "agent" ? item.profile.name : item.group.name;
    const pinned = pinnedIds.has(item.id);

    // An open group takes the highlight from the chat agent.
    const active =
      item.kind === "agent"
        ? !openGroupId && item.id === activeProfileId
        : item.id === openGroupId;

    const avatarClass = cn(
      "outline-none transition-all duration-150",
      drawer ? "size-9.5 rounded-lg" : "size-7 rounded-md",
      // Avatar colors identify agents, so inactive ones stay in color.
      active || drawer ? "opacity-100" : "opacity-80 group-hover:opacity-100"
    );

    // On the open chat a tap has nowhere to go, so it folds the chat list.
    const foldsChats =
      drawer &&
      active &&
      (item.kind === "group" || isChatSessionPath(location.pathname));

    const showsChats = drawer && active && chatsOpen && !searchOpen;

    const trigger = (
      <button
        aria-current={active ? "true" : undefined}
        aria-expanded={foldsChats ? showsChats : undefined}
        aria-label={name}
        className={
          drawer
            ? "flex h-14 min-w-0 flex-1 items-center gap-3.5 pl-3 text-left"
            : cn(
                "group relative flex size-7 shrink-0 items-center justify-center rounded-md transition-all duration-150",
                !active && "hover:bg-muted/40"
              )
        }
        onClick={() => {
          if (Date.now() - menuOpenedAt.current < 700) {
            return;
          }

          if (foldsChats && !searchOpen) {
            setChatsOpen(!chatsOpen);

            return;
          }

          setChatsOpen(true);

          if (item.kind === "agent") {
            handleSelectProfile(item.id);

            return;
          }

          // Like an agent: picking the open group keeps its current chat.
          if (item.id !== openGroupId) {
            openGroup(item.id);
          }
        }}
        title={drawer ? undefined : name}
        type="button"
      >
        {active && !drawer ? (
          <span
            aria-hidden="true"
            className="absolute top-1/2 -left-3.5 h-5 w-1 -translate-y-1/2 rounded-r-full bg-primary"
          />
        ) : null}
        {item.kind === "agent" ? (
          <ProfileAvatar
            active={
              active &&
              (location.pathname === PAGE_PATHS.chat ||
                location.pathname.startsWith(`${PAGE_PATHS.chat}/`))
            }
            className={avatarClass}
            profile={item.profile}
            size="sm"
          />
        ) : (
          <GroupAvatar
            className={avatarClass}
            group={item.group}
            profiles={profiles}
          />
        )}
        {drawer ? (
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-lg tracking-tight",
              active ? "font-semibold" : "font-medium"
            )}
          >
            {name}
          </span>
        ) : null}
      </button>
    );

    // Right-click, or a long press on touch, opens the item's menu.
    const row = (
      <ContextMenu.Root
        key={item.id}
        onOpenChange={(open) => {
          if (open) {
            menuOpenedAt.current = Date.now();
            setMenuItemId(item.id);
          } else if (Date.now() - menuOpenedAt.current > 700) {
            setMenuItemId(null);
          }
        }}
        open={menuItemId === item.id}
      >
        {drawer ? (
          <ContextMenu.Trigger className="flex shrink-0 items-center">
            {trigger}
            {active ? (
              <Button
                aria-label={`New chat with ${name}`}
                className="mr-1 size-11 rounded-full"
                nativeButton={false}
                render={
                  <Link
                    to={
                      item.kind === "agent"
                        ? navHrefForPage("chat", item.id)
                        : groupPath(item.id)
                    }
                  />
                }
                variant="ghost"
              >
                <PencilEdit02Icon aria-hidden className="size-5" />
              </Button>
            ) : null}
          </ContextMenu.Trigger>
        ) : (
          <ContextMenu.Trigger className="flex shrink-0">
            <Tooltip>
              <TooltipTrigger render={trigger} />
              <TooltipContent side="right" sideOffset={8}>
                {name}
              </TooltipContent>
            </Tooltip>
          </ContextMenu.Trigger>
        )}
        <ContextMenu.Portal>
          <ContextMenu.Positioner className="isolate z-50 outline-none">
            <ContextMenu.Popup className="z-50 min-w-36 rounded-lg bg-popover p-1 text-popover-foreground shadow-md outline-none ring-1 ring-foreground/10">
              <DropdownMenuItem
                onClick={() => togglePin({ itemId: item.id, pinned: !pinned })}
              >
                {pinned ? <PinOffIcon /> : <PinIcon />}
                {pinned ? "Unpin" : "Pin to top"}
              </DropdownMenuItem>
              {item.kind === "group" ? (
                <>
                  <DropdownMenuItem onClick={() => openGroup(item.id)}>
                    <PlusSignSquareIcon />
                    New chat
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setEditingGroup(item.group)}>
                    <PencilEdit02Icon />
                    Edit group
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => setDeletingGroup(item.group)}
                    variant="destructive"
                  >
                    <Delete02Icon />
                    Delete group
                  </DropdownMenuItem>
                </>
              ) : canEditAgent(item.profile) ? (
                <DropdownMenuItem
                  onClick={() => {
                    onNavigate?.();
                    navigate(profilePath(item.id));
                  }}
                >
                  <PencilEdit02Icon />
                  Edit agent
                </DropdownMenuItem>
              ) : null}
            </ContextMenu.Popup>
          </ContextMenu.Positioner>
        </ContextMenu.Portal>
      </ContextMenu.Root>
    );

    return drawer ? (
      <li
        className={cn("rounded-3xl", active && "bg-background")}
        key={item.id}
      >
        {row}
        {showsChats ? (
          <div className="px-2 pb-2">
            {item.kind === "agent" ? (
              <RecentChats drawer key={item.id} />
            ) : (
              <GroupRecents drawer groupId={item.id} key={item.id} />
            )}
          </div>
        ) : null}
      </li>
    ) : (
      row
    );
  }

  const canCreateAgent =
    user?.isPlatformAdmin === true ||
    hasOrgPermission(activeOrg, "agents.create");

  function createAgent() {
    if (!user?.isPlatformAdmin) {
      setCreateOpen(true);

      return;
    }

    // Admins create on the Agent page, which has the tools and host-run agents.
    onNavigate?.();

    const params = new URLSearchParams(
      location.pathname === PAGE_PATHS.profiles ? location.search : ""
    );

    params.set("create", "1");
    navigate(`${PAGE_PATHS.profiles}?${params.toString()}`);
  }

  const dialogs = (
    <>
      {user?.isPlatformAdmin ? null : (
        <ProfileCreateDialog
          agentPresets={NO_PRESETS}
          onCreated={(profileId) => {
            onNavigate?.();
            navigate(profilePath(profileId));
          }}
          onOpenChange={setCreateOpen}
          open={createOpen}
          tools={NO_TOOLS}
        />
      )}
      {editingGroup ? (
        <GroupDialog
          group={editingGroup}
          onClose={() => setEditingGroup(null)}
        />
      ) : null}
      {deletingGroup ? (
        <ConfirmDialog
          description={`Delete "${deletingGroup.name}" with all its chats? This cannot be undone.`}
          onClose={() => setDeletingGroup(null)}
          onConfirm={async () => {
            await deleteGroup.mutateAsync(deletingGroup.id);

            if (openGroupId === deletingGroup.id) {
              navigate(PAGE_PATHS.groups);
            }
          }}
          title="Delete group?"
        />
      ) : null}
    </>
  );

  if (drawer) {
    const onCreateAgent = canCreateAgent ? createAgent : undefined;
    const needle = search.trim().toLowerCase();
    const activeProfile = profiles.find(({ id }) => id === activeProfileId);

    const matches = allItems.filter((item) =>
      (item.kind === "agent" ? item.profile.name : item.group.name)
        .toLowerCase()
        .includes(needle)
    );

    return (
      <aside
        aria-label="Main navigation"
        className="mobile-agent-nav flex h-full w-full flex-col pb-2"
      >
        <MobileNavHeader
          onCreateAgent={onCreateAgent}
          onSearchChange={(next) => {
            setSearch(next ?? "");
            setSearchOpen(next !== null);
          }}
          search={searchOpen ? search : null}
        />
        <div className="no-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto px-3 pt-4 pb-3">
          {searchOpen && needle ? (
            <>
              {matches.length > 0 ? (
                <section>
                  <MobileNavLabel>Agents</MobileNavLabel>
                  <ul>{matches.map(renderItem)}</ul>
                  <MobileNavDivider />
                </section>
              ) : null}
              {activeProfile && searchQuery ? (
                <MobileNavChatResults
                  profile={activeProfile}
                  searchQuery={searchQuery}
                />
              ) : null}
            </>
          ) : profilesLoaded && allItems.length === 0 ? (
            <MobileNavEmpty onCreateAgent={onCreateAgent} />
          ) : (
            <>
              {pinnedItems.length > 0 ? (
                <>
                  <MobileNavLabel>Pinned</MobileNavLabel>
                  <ul>{pinnedItems.map(renderItem)}</ul>
                  {agentItems.length + groupItems.length > 0 ? (
                    <MobileNavDivider />
                  ) : null}
                </>
              ) : null}
              <ul>{agentItems.map(renderItem)}</ul>
              {groupItems.length > 0 && agentItems.length > 0 ? (
                <MobileNavDivider />
              ) : null}
              <ul>{groupItems.map(renderItem)}</ul>
            </>
          )}
        </div>
        <MobileNavFooter
          organization={
            <RailMenu canSort={canSort} onSort={setSort} sort={sort}>
              <span className="block truncate font-medium text-base">
                {activeOrg?.name}
              </span>
            </RailMenu>
          }
        />
        {dialogs}
      </aside>
    );
  }

  return (
    <div
      aria-label="Profiles"
      className="flex h-full w-14 shrink-0 flex-col items-center gap-2 border-border/50 border-r bg-sidebar/60 py-3"
      data-profile-rail=""
    >
      {onExpand ? <RailExpandButton onExpand={onExpand} /> : <RailLogo />}
      <RailMenu canSort={canSort} onSort={setSort} sort={sort} />

      <div className="no-scrollbar flex min-h-0 w-full flex-1 flex-col items-center gap-1.5 overflow-y-auto px-2 py-1">
        {pinnedItems.map(renderItem)}
        {pinnedItems.length > 0 && agentItems.length + groupItems.length > 0 ? (
          <RailDivider />
        ) : null}
        {agentItems.map(renderItem)}
        {groupItems.length > 0 && agentItems.length > 0 ? (
          <RailDivider />
        ) : null}
        {groupItems.map(renderItem)}

        {canCreateAgent ? (
          <ProfileAdminPlusButton label="New agent" onClick={createAgent} />
        ) : null}
      </div>

      <RailFooter notifications={onExpand !== undefined} />

      {dialogs}
    </div>
  );
}
