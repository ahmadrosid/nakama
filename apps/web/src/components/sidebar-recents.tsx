import { MAX_SESSION_SEARCH_LENGTH } from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import {
  ConfirmDialog,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@nakama/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@nakama/ui/dropdown-menu";
import { Input } from "@nakama/ui/input";
import { cn } from "@nakama/ui/utils";
import {
  ArrowDown01Icon,
  Cancel01Icon,
  Delete02Icon,
  MoreHorizontalIcon,
  PencilEdit02Icon,
  PinIcon,
  PinOffIcon,
  Search01Icon,
} from "hugeicons-react";
import type { ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import {
  RecentChatContextMenu,
  RecentChatMeta,
} from "@/components/SidebarRecentChatRow";
import { useLocalStorageFlag } from "@/hooks/use-sidebar-collapsed";
import {
  getInitialPinnedCollapsed,
  SIDEBAR_PINNED_COLLAPSED_KEY,
} from "@/lib/sidebar";

/**
 * The Recents building blocks the sidebar shares between an agent's chats and
 * a group's sessions.
 */
export type SessionTarget = { id: string; title: string };

export interface RecentRowItem {
  /** Still responding: the title shimmers. */
  active?: boolean;
  href: string;
  id: string;
  pinned: boolean;
  title: string;
  updatedAt: string;
}

const SKELETON_ROW_WIDTHS = ["w-3/4", "w-1/2", "w-2/3"] as const;

export function RecentChatsDialogs({
  deleteTarget,
  onDelete,
  onRename,
  onRenameTitleChange,
  renameTarget,
  setDeleteTarget,
  setRenameTarget,
}: {
  deleteTarget: SessionTarget | null;
  onDelete: () => Promise<void>;
  onRename: (event: React.FormEvent<HTMLFormElement>) => Promise<void>;
  onRenameTitleChange: (title: string) => void;
  renameTarget: SessionTarget | null;
  setDeleteTarget: (target: SessionTarget | null) => void;
  setRenameTarget: (target: SessionTarget | null) => void;
}) {
  return (
    <>
      {renameTarget ? (
        <Dialog
          onOpenChange={(open) => {
            if (!open) {
              setRenameTarget(null);
            }
          }}
          open
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Rename chat</DialogTitle>
              <DialogDescription>
                Choose a name that helps you find this chat later.
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={(event) => void onRename(event)}>
              <Input
                autoFocus
                onChange={(event) => onRenameTitleChange(event.target.value)}
                value={renameTarget.title}
              />
              <DialogFooter className="mt-4">
                <Button
                  onClick={() => setRenameTarget(null)}
                  type="button"
                  variant="outline"
                >
                  Cancel
                </Button>
                <Button disabled={!renameTarget.title.trim()} type="submit">
                  Save
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}
      {deleteTarget ? (
        <ConfirmDialog
          confirmLabel="Delete"
          description={`Delete "${deleteTarget.title}" permanently? This cannot be undone.`}
          onClose={() => setDeleteTarget(null)}
          onConfirm={async () => {
            await onDelete();
          }}
          title="Delete chat?"
        />
      ) : null}
    </>
  );
}

export function SessionRowSkeletons() {
  return (
    <div role="status">
      <span className="sr-only">Loading chats…</span>
      {SKELETON_ROW_WIDTHS.map((width) => (
        <div aria-hidden="true" className="px-2 py-2" key={width}>
          <div className={cn("skeleton-shimmer h-4 rounded", width)} />
        </div>
      ))}
    </div>
  );
}

export function RecentChatRow({
  drawer = false,
  item,
  onRename,
  onDelete,
  onTogglePin,
}: {
  /** The row in the phone drawer: a time instead of the action buttons. */
  drawer?: boolean;
  item: RecentRowItem;
  onRename: (target: SessionTarget) => void;
  onDelete: (target: SessionTarget) => void;
  onTogglePin: () => void;
}) {
  const location = useLocation();
  const { href, id, title } = item;
  const current = location.pathname === href;

  return (
    <RecentChatContextMenu
      className={cn(
        "relative flex min-w-0 items-center",
        drawer ? "sidebar-chat-row" : "group"
      )}
      href={href}
      id={id}
      onDelete={onDelete}
      onRename={onRename}
      onTogglePin={onTogglePin}
      pinned={item.pinned}
      title={title}
    >
      <Link
        aria-current={current ? "page" : undefined}
        className={cn(
          "sidebar-nav-link min-w-0 flex-1",
          !drawer &&
            "px-2 py-1.5 group-focus-within:pr-[60px] group-hover:pr-[60px]"
        )}
        data-active={current || undefined}
        title={item.active ? `${title} (still responding)` : title}
        to={href}
      >
        <span className="sidebar-chat-title-clip min-w-0 flex-1 overflow-hidden">
          <span
            className={cn(
              "sidebar-chat-title block w-max whitespace-nowrap",
              item.active && !drawer && "ai-rainbow-text"
            )}
          >
            {title}
          </span>
        </span>
      </Link>
      {drawer ? (
        <RecentChatMeta
          active={item.active === true}
          pinned={item.pinned}
          updatedAt={item.updatedAt}
        />
      ) : (
        <div className="absolute right-1 flex items-center opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  aria-label={`More actions for ${title}`}
                  className="size-7 text-muted-foreground hover:bg-black/10 dark:hover:bg-transparent"
                  size="icon-sm"
                  title="More actions"
                  variant="ghost"
                />
              }
            >
              <MoreHorizontalIcon aria-hidden="true" className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => onRename({ id, title })}>
                <PencilEdit02Icon aria-hidden="true" className="size-4" />
                Rename
              </DropdownMenuItem>
              <DropdownMenuItem
                className="text-destructive"
                onClick={() => onDelete({ id, title })}
              >
                <Delete02Icon aria-hidden="true" className="size-4" />
                Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            aria-label={item.pinned ? `Unpin ${title}` : `Pin ${title}`}
            className="size-7 text-muted-foreground hover:bg-black/10 dark:hover:bg-transparent"
            onClick={onTogglePin}
            size="icon-sm"
            title={item.pinned ? "Unpin" : "Pin"}
            variant="ghost"
          >
            {item.pinned ? (
              <PinOffIcon aria-hidden="true" className="size-4" />
            ) : (
              <PinIcon aria-hidden="true" className="size-4" />
            )}
          </Button>
        </div>
      )}
    </RecentChatContextMenu>
  );
}

/** Above Pinned and Recents, because it finds chats in both. */
export function RecentChatSearch({
  search,
  searchQuery,
  onChange,
}: {
  search: string;
  searchQuery: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className={cn("relative shrink-0", searchQuery ? "mb-2" : "mb-5")}>
      <Search01Icon
        aria-hidden
        className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
        strokeWidth={1.75}
      />
      <Input
        aria-label="Search chats"
        className="h-8.5 border-border/60 bg-background pr-8 pl-8 focus-visible:border-border focus-visible:ring-0 md:text-[13px] dark:bg-muted"
        maxLength={MAX_SESSION_SEARCH_LENGTH}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            onChange("");
          }
        }}
        placeholder="Search chats"
        type="text"
        value={search}
      />
      {search ? (
        <button
          aria-label="Clear search"
          className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground"
          onClick={() => onChange("")}
          type="button"
        >
          <Cancel01Icon aria-hidden className="size-4" />
        </button>
      ) : null}
    </div>
  );
}

export function PinnedChats<T>({
  rows,
  renderRow,
}: {
  rows: T[];
  renderRow: (row: T) => ReactNode;
}) {
  const { collapsed: pinnedCollapsed, toggle: togglePinned } =
    useLocalStorageFlag(
      SIDEBAR_PINNED_COLLAPSED_KEY,
      getInitialPinnedCollapsed
    );

  return rows.length > 0 ? (
    <div className="mb-5">
      <div className="group mb-1.5 flex shrink-0 items-center gap-1 px-2">
        <button
          aria-expanded={!pinnedCollapsed}
          className="sidebar-nav-group-label mb-0 w-auto gap-1.5 px-0 text-[13px]"
          onClick={togglePinned}
          type="button"
        >
          <span>Pinned</span>
          <ArrowDown01Icon
            aria-hidden="true"
            className={cn(
              "sidebar-nav-group-chevron size-3.5 opacity-0 transition-[opacity,transform] group-focus-within:opacity-100 group-hover:opacity-100",
              pinnedCollapsed && "-rotate-90"
            )}
            strokeWidth={1.75}
          />
        </button>
      </div>
      <div
        aria-hidden={pinnedCollapsed}
        className={cn(
          "grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none",
          pinnedCollapsed ? "grid-rows-[0fr]" : "grid-rows-[1fr]"
        )}
        inert={pinnedCollapsed}
      >
        <div className="min-h-0 overflow-hidden">
          {rows.map((row) => renderRow(row))}
        </div>
      </div>
    </div>
  ) : null;
}

/** "Recents" with its collapse chevron and a new-chat shortcut. */
export function RecentsHeader({
  collapsed,
  newChatHref,
  onToggle,
}: {
  collapsed: boolean;
  newChatHref: string;
  onToggle: () => void;
}) {
  return (
    <div className="group mb-1.5 flex shrink-0 items-center gap-1 px-2">
      <button
        aria-expanded={!collapsed}
        className="sidebar-nav-group-label mb-0 w-auto gap-1.5 px-0 text-[13px]"
        onClick={onToggle}
        type="button"
      >
        <span>Recents</span>
        <ArrowDown01Icon
          aria-hidden="true"
          className={cn(
            "sidebar-nav-group-chevron size-3.5 opacity-0 transition-[opacity,transform] group-focus-within:opacity-100 group-hover:opacity-100",
            collapsed && "-rotate-90"
          )}
          strokeWidth={1.75}
        />
      </button>
      <div className="ml-auto flex items-center gap-1">
        <Button
          aria-label="New chat"
          className="text-muted-foreground/55 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100"
          nativeButton={false}
          render={<Link to={newChatHref} />}
          size="icon-sm"
          title="New chat"
          variant="ghost"
        >
          <PencilEdit02Icon
            aria-hidden="true"
            className="size-4"
            strokeWidth={1.75}
          />
        </Button>
      </div>
    </div>
  );
}
