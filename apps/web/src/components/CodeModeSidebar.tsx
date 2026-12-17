import { Button } from "@nakama/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@nakama/ui/tooltip";
import { cn } from "@nakama/ui/utils";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowLeft01Icon,
  ArrowRight01Icon,
  CommandIcon,
  FilterHorizontalIcon,
  Message01Icon,
  OptionIcon,
  PencilEdit02Icon,
  Search01Icon,
  SidebarLeftIcon,
  SourceCodeIcon,
} from "hugeicons-react";
import { type ReactElement, useEffect, useRef } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { AddProjectButton } from "@/components/CodeModeAddProject";
import { CodeModeProjectMenu } from "@/components/CodeModeProjectMenu";
import {
  CodeModeSessionSwitcher,
  codeSessionTitle,
} from "@/components/CodeModeSessionSwitcher";
import { SidebarUserMenu } from "@/components/SidebarUserMenu";
import { useTheme } from "@/context/use-theme";
import { useSidebarCollapsed } from "@/hooks/use-sidebar-collapsed";
import { buildChatPath } from "@/lib/chat-history";
import { client, formatError } from "@/lib/client";
import {
  isMacPlatform,
  MODE_SHORTCUT_KEYS,
  useAppMode,
  useSelectedCodeProject,
} from "@/lib/code-mode";
import {
  findNavItem,
  groupRouteFromPath,
  navHrefForPage,
  PAGE_PATHS,
  type PageId,
  pageIdFromPath,
} from "@/lib/navigation";
import { queryKeys } from "@/lib/query-keys";
import { markLogoSrc } from "@/lib/theme";

const MODES = [
  { icon: Message01Icon, label: "Agent mode", mode: "agent" },
  { icon: SourceCodeIcon, label: "Code mode", mode: "code" },
] as const;

const CODE_NAV_PAGES: PageId[] = ["pull-requests", "automations", "customize"];

/** The saved projects, and the picked one or else the first. */
export function useCodeProjects() {
  const query = useQuery({
    queryFn: () => client.listCodeProjects(),
    queryKey: queryKeys.codeProjects,
  });

  const selectedPath = useSelectedCodeProject();
  const projects = query.data?.projects ?? [];

  const active =
    projects.find((project) => project.path === selectedPath) ??
    projects[0] ??
    null;

  return {
    active,
    failed: query.isError,
    loading: query.isPending,
    projects,
    retry: query.refetch,
  };
}

// Titles come after a chat's first turn, so the list checks back now and then.
const CODE_SESSIONS_REFRESH_MS = 15_000;

/** The project's code chats, newest first. */
function CodeSessionList({ projectPath }: { projectPath: string }) {
  const { pathname } = useLocation();

  const query = useQuery({
    queryFn: () => client.listCodeSessions(projectPath),
    queryKey: queryKeys.codeSessions(projectPath),
    refetchInterval: CODE_SESSIONS_REFRESH_MS,
  });

  if (query.isError) {
    return (
      <p className="px-2 py-1.5 text-destructive text-xs">
        {formatError(query.error)}
      </p>
    );
  }

  const sessions = query.data?.sessions ?? [];

  if (sessions.length === 0) {
    return (
      <p className="px-2 py-1.5 text-muted-foreground text-xs">
        {query.isPending ? "Loading…" : "No sessions yet"}
      </p>
    );
  }

  return (
    <ul className="flex min-h-0 flex-1 flex-col gap-px overflow-y-auto px-2">
      {sessions.map((session) => {
        const href = buildChatPath(session.profileId, session.id);

        return (
          <li key={session.id}>
            <Link
              aria-current={pathname === href ? "page" : undefined}
              className={cn(
                "block truncate rounded-md px-2 py-1.5 text-[13px] text-foreground hover:bg-muted/60",
                pathname === href && "bg-muted"
              )}
              to={href}
            >
              {codeSessionTitle(session)}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

const SHORTCUT_KEY_CLASS =
  "flex h-4 min-w-4 items-center justify-center rounded-sm bg-background/20 px-1 font-sans text-2xs text-background";

/** Option+Cmd+arrow on a Mac, Ctrl+Alt+arrow elsewhere. */
function ModeShortcutKeys({ mode }: { mode: "agent" | "code" }) {
  const Arrow = mode === "agent" ? ArrowLeft01Icon : ArrowRight01Icon;

  return (
    <span className="flex items-center gap-0.5">
      <kbd className={SHORTCUT_KEY_CLASS} data-slot="kbd">
        {isMacPlatform() ? (
          <OptionIcon aria-label="Option" className="size-3" />
        ) : (
          "Ctrl"
        )}
      </kbd>
      <kbd className={SHORTCUT_KEY_CLASS} data-slot="kbd">
        {isMacPlatform() ? (
          <CommandIcon aria-label="Command" className="size-3" />
        ) : (
          "Alt"
        )}
      </kbd>
      <kbd className={SHORTCUT_KEY_CLASS} data-slot="kbd">
        <Arrow
          aria-label={mode === "agent" ? "Left arrow" : "Right arrow"}
          className="size-3"
        />
      </kbd>
    </span>
  );
}

/**
 * Switches the sidebar between agent and code mode. `vertical` is for the
 * collapsed sidebar, which is too narrow for both buttons in a row.
 */
export function ModeSwitch({ vertical = false }: { vertical?: boolean }) {
  const { mode, setMode } = useAppMode();

  return (
    <div
      className={cn(
        "flex shrink-0 gap-0.5 rounded-lg bg-muted p-0.5",
        vertical && "flex-col"
      )}
    >
      {MODES.map((option) => {
        const active = option.mode === mode;

        return (
          <Tooltip key={option.mode}>
            <TooltipTrigger
              render={
                <button
                  aria-keyshortcuts={`${isMacPlatform() ? "Alt+Meta" : "Control+Alt"}+${MODE_SHORTCUT_KEYS[option.mode]}`}
                  aria-label={option.label}
                  aria-pressed={active}
                  className={cn(
                    "flex h-6 w-7 items-center justify-center rounded-md transition-colors",
                    vertical && "h-7",
                    active
                      ? "bg-background text-foreground shadow"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                  onClick={() => setMode(option.mode)}
                  type="button"
                >
                  <option.icon
                    aria-hidden
                    className="size-3.5"
                    strokeWidth={1.75}
                  />
                </button>
              }
            />
            <TooltipContent
              side={vertical ? "right" : "bottom"}
              sideOffset={vertical ? 8 : 6}
            >
              {option.label}
              {active ? null : <ModeShortcutKeys mode={option.mode} />}
            </TooltipContent>
          </Tooltip>
        );
      })}
    </div>
  );
}

/** An icon button with a tooltip, for the footer and the collapsed sidebar. */
function IconAction({
  children,
  label,
  side,
}: {
  children: ReactElement;
  label: string;
  side: "right" | "top";
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent side={side} sideOffset={8}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * An open chat belongs to one mode. When the mode changes, the page goes to a
 * new chat in that mode. Pages that both modes have stay open.
 */
export function useLeaveChatOnModeChange() {
  const { mode } = useAppMode();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const shownMode = useRef(mode);

  useEffect(() => {
    if (shownMode.current === mode) {
      return;
    }

    shownMode.current = mode;

    if (
      pathname.startsWith(`${PAGE_PATHS.chat}/`) ||
      groupRouteFromPath(pathname)
    ) {
      navigate(mode === "code" ? PAGE_PATHS.chat : navHrefForPage("chat"));
    }
  }, [mode, navigate, pathname]);
}

/**
 * An open chat belongs to one project. When the project changes (picked, added
 * or removed), the page goes to a new session in the project now shown. The
 * drawer copy mounts beside the shell one, so only the shell one does this.
 */
function useLeaveChatOnProjectChange(
  projectPath: string | null,
  loading: boolean,
  variant: "drawer" | "shell"
) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const shownPath = useRef<string | null>(null);

  useEffect(() => {
    if (variant === "drawer" || loading || shownPath.current === projectPath) {
      return;
    }

    const changed = shownPath.current !== null;

    shownPath.current = projectPath;

    if (changed && pathname.startsWith(`${PAGE_PATHS.chat}/`)) {
      navigate(PAGE_PATHS.chat);
    }
  }, [loading, navigate, pathname, projectPath, variant]);
}

function CollapseButton({ onClick }: { onClick: () => void }) {
  return (
    <Button
      aria-label="Collapse sidebar"
      className="-mr-1 shrink-0 bg-muted text-muted-foreground hover:text-foreground"
      onClick={onClick}
      size="icon-sm"
      title="Collapse sidebar"
      type="button"
      variant="ghost"
    >
      <SidebarLeftIcon aria-hidden className="size-4" strokeWidth={1.75} />
    </Button>
  );
}

function NewSessionButton({ collapsed }: { collapsed: boolean }) {
  return (
    <IconAction
      label={`New session (${isMacPlatform() ? "⌘N" : "Ctrl+N"})`}
      side={collapsed ? "right" : "top"}
    >
      <Button
        aria-keyshortcuts={isMacPlatform() ? "Meta+N" : "Control+N"}
        aria-label="New session"
        className="text-muted-foreground hover:text-foreground"
        nativeButton={false}
        render={<Link to={PAGE_PATHS.chat} />}
        size={collapsed ? "icon-sm" : "icon-xs"}
        variant="ghost"
      >
        <PencilEdit02Icon
          aria-hidden
          className={collapsed ? "size-4" : "size-3.5"}
          strokeWidth={1.75}
        />
      </Button>
    </IconAction>
  );
}

/**
 * Code mode sidebar. It has no organization switcher or rail: code work is
 * local, and the header picks the project.
 */
export function CodeModeSidebar({
  variant = "shell",
}: {
  /** `drawer` is the copy inside MobileNavDrawer, as in AppSidebar. */
  variant?: "drawer" | "shell";
}) {
  const location = useLocation();
  const page = pageIdFromPath(location.pathname);
  const { resolvedTheme } = useTheme();

  // Same stored state and Ctrl/Cmd+B shortcut as the agent sidebar.
  const { collapsed: shellCollapsed, toggle } = useSidebarCollapsed({
    shortcut: variant === "shell",
  });

  const collapsed = variant === "shell" && shellCollapsed;
  const { active, failed, loading, projects } = useCodeProjects();

  useLeaveChatOnProjectChange(active?.path ?? null, loading, variant);
  const tooltipSide = collapsed ? "right" : "top";

  return (
    <aside
      aria-label="Code navigation"
      className={cn(
        "sidebar-shell flex h-full shrink-0 flex-col overflow-hidden border-border/50 border-r",
        variant === "drawer" ? "w-full border-r-0" : "sidebar-shell--wide"
      )}
      data-collapsed={collapsed || undefined}
    >
      {/* The drawer copy mounts beside the shell one: one set of keys only. */}
      {variant === "shell" ? (
        <CodeModeSessionSwitcher projectPath={active?.absolutePath ?? null} />
      ) : null}
      <div className="app-shell-header">
        {collapsed ? (
          <Button
            aria-label="Expand sidebar"
            className="text-muted-foreground hover:text-foreground"
            onClick={toggle}
            size="icon-sm"
            title="Expand sidebar"
            type="button"
            variant="ghost"
          >
            <ArrowRight01Icon aria-hidden className="size-4" />
          </Button>
        ) : (
          <>
            <img
              alt="Nakama"
              className="ml-1 size-5 shrink-0 object-contain"
              src={markLogoSrc(resolvedTheme)}
            />
            <CodeModeProjectMenu
              active={active}
              failed={failed}
              projects={projects}
            />
            <ModeSwitch />
            {variant === "shell" ? <CollapseButton onClick={toggle} /> : null}
          </>
        )}
      </div>
      <nav className="flex min-h-0 flex-1 flex-col">
        {collapsed ? (
          <>
            <ModeSwitch vertical />
            <NewSessionButton collapsed={collapsed} />
          </>
        ) : (
          <>
            {/* Search and filter are not built yet, so they stay off. */}
            <div className="flex shrink-0 items-center gap-1.5 px-2 pb-1">
              <label className="flex h-7 min-w-0 flex-1 items-center gap-2 text-muted-foreground">
                <Search01Icon
                  aria-hidden
                  className="size-3.5 shrink-0"
                  strokeWidth={1.75}
                />
                <input
                  aria-label="Search sessions"
                  className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground"
                  disabled
                  placeholder="Search"
                  type="text"
                />
              </label>
              <div className="-mr-1 flex shrink-0 items-center gap-0.5">
                <Button
                  aria-label="Filter sessions"
                  className="text-muted-foreground"
                  disabled
                  size="icon-xs"
                  title="Filter sessions"
                  type="button"
                  variant="ghost"
                >
                  <FilterHorizontalIcon
                    aria-hidden
                    className="size-3.5"
                    strokeWidth={1.75}
                  />
                </Button>
                <AddProjectButton />
                <NewSessionButton collapsed={collapsed} />
              </div>
            </div>
            {active ? (
              <CodeSessionList projectPath={active.absolutePath} />
            ) : (
              <p className="px-2 py-1.5 text-muted-foreground text-xs">
                No sessions yet
              </p>
            )}
          </>
        )}
      </nav>
      <div
        className={cn(
          "flex shrink-0 items-center gap-0.5",
          collapsed ? "flex-col-reverse gap-1.5 py-3" : "px-3 pt-2 pb-3"
        )}
      >
        <SidebarUserMenu />
        <div
          className={cn(
            "flex items-center gap-0.5 text-muted-foreground",
            collapsed ? "flex-col" : "ml-auto"
          )}
        >
          {CODE_NAV_PAGES.map((pageId) => {
            const item = findNavItem(pageId);

            if (!item) {
              return null;
            }

            return (
              <IconAction key={pageId} label={item.label} side={tooltipSide}>
                <Button
                  aria-current={page === pageId ? "page" : undefined}
                  aria-label={item.label}
                  className={cn(
                    "text-muted-foreground hover:text-foreground",
                    page === pageId && "bg-muted text-foreground"
                  )}
                  nativeButton={false}
                  render={<Link to={PAGE_PATHS[pageId]} />}
                  size="icon-sm"
                  variant="ghost"
                >
                  <item.icon
                    aria-hidden
                    className="size-4"
                    strokeWidth={1.75}
                  />
                </Button>
              </IconAction>
            );
          })}
        </div>
      </div>
    </aside>
  );
}
