import { MAX_SESSION_SEARCH_LENGTH } from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@nakama/ui/tooltip";
import { cn } from "@nakama/ui/utils";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowLeft01Icon,
  ArrowRight01Icon,
  Cancel01Icon,
  CommandIcon,
  FilterHorizontalIcon,
  Message01Icon,
  OptionIcon,
  Search01Icon,
  SourceCodeIcon,
} from "hugeicons-react";
import { type ReactElement, useEffect, useRef } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { AddProjectButton } from "@/components/CodeModeAddProject";
import { ProjectSections } from "@/components/CodeModeProjectSection";
import { CodeModeSessionSwitcher } from "@/components/CodeModeSessionSwitcher";
import { SidebarUserMenu } from "@/components/SidebarUserMenu";
import { useTheme } from "@/context/use-theme";
import { useSidebarCollapsed } from "@/hooks/use-sidebar-collapsed";
import { client } from "@/lib/client";
import {
  isMacDesktopApp,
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
import { useSessionSearch } from "@/lib/session-list";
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
export function ModeSwitch({
  className,
  vertical = false,
}: {
  className?: string;
  vertical?: boolean;
}) {
  const { mode, setMode } = useAppMode();

  return (
    <div
      className={cn(
        "flex shrink-0 gap-0.5 rounded-lg bg-muted p-0.5",
        vertical && "flex-col",
        className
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

/** An icon button with a tooltip above it. */
function IconAction({
  children,
  label,
}: {
  children: ReactElement;
  label: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent side="top" sideOffset={8}>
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
 * Pull requests, Automations and Customize, in the footer. Issues is a tab of
 * the pull requests page, so it has no button of its own.
 */
function CodeNavButtons() {
  const current = pageIdFromPath(useLocation().pathname);
  const page = current === "issues" ? "pull-requests" : current;

  return CODE_NAV_PAGES.map((pageId) => {
    const item = findNavItem(pageId);

    if (!item) {
      return null;
    }

    return (
      <IconAction
        key={pageId}
        label={
          pageId === "customize"
            ? `${item.label} (${isMacPlatform() ? "⌘," : "Ctrl+,"})`
            : item.label
        }
      >
        <Button
          aria-current={page === pageId ? "page" : undefined}
          aria-keyshortcuts={
            pageId === "customize"
              ? isMacPlatform()
                ? "Meta+,"
                : "Control+,"
              : undefined
          }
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
          <item.icon aria-hidden className="size-4" strokeWidth={1.75} />
        </Button>
      </IconAction>
    );
  });
}

/**
 * Code mode sidebar. It has no organization switcher or rail: code work is
 * local, and each project has a section of its chats.
 */
export function CodeModeSidebar({
  variant = "shell",
}: {
  /** `drawer` is the copy inside MobileNavDrawer, as in AppSidebar. */
  variant?: "drawer" | "shell";
}) {
  const { resolvedTheme } = useTheme();

  // Same stored state and Ctrl/Cmd+B shortcut as the agent sidebar. The
  // title bar holds the button.
  const { collapsed: shellCollapsed } = useSidebarCollapsed({
    shortcut: variant === "shell",
  });

  const { active, failed, loading, projects } = useCodeProjects();
  const { search, searchQuery, setSearch } = useSessionSearch();

  // The drawer copy mounts beside the shell one: one set of keys only.
  const switcher =
    variant === "shell" ? (
      <CodeModeSessionSwitcher projectPath={active?.absolutePath ?? null} />
    ) : null;

  // Hidden in full; the title bar's button brings it back.
  if (variant === "shell" && shellCollapsed) {
    return switcher;
  }

  return (
    <aside
      aria-label="Code navigation"
      className={cn(
        "sidebar-shell flex h-full shrink-0 flex-col overflow-hidden border-border/50 border-r",
        variant === "drawer" ? "w-full border-r-0" : "sidebar-shell--wide"
      )}
    >
      {switcher}
      {/* On macOS the title bar on top of the sidebar holds the mode switch. */}
      {variant === "shell" && isMacDesktopApp() ? null : (
        <div className="app-shell-header">
          <img
            alt="Nakama"
            className="ml-1 size-5 shrink-0 object-contain"
            src={markLogoSrc(resolvedTheme)}
          />
          <span className="-ml-1 min-w-0 flex-1 truncate px-1.5 font-medium text-foreground text-sm">
            nakama
          </span>
          <ModeSwitch />
        </div>
      )}
      <nav className="flex min-h-0 flex-1 flex-col">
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
              maxLength={MAX_SESSION_SEARCH_LENGTH}
              onChange={(event) => setSearch(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  setSearch("");
                }
              }}
              placeholder="Search"
              type="text"
              value={search}
            />
          </label>
          <div className="-mr-1 flex shrink-0 items-center gap-0.5">
            {search ? (
              <Button
                aria-label="Clear search"
                className="text-muted-foreground"
                onClick={() => setSearch("")}
                size="icon-xs"
                title="Clear search"
                type="button"
                variant="ghost"
              >
                <Cancel01Icon
                  aria-hidden
                  className="size-3.5"
                  strokeWidth={1.75}
                />
              </Button>
            ) : null}
            {/* The filter is not built yet, so it stays off. */}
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
          </div>
        </div>
        <ProjectSections
          active={active}
          failed={failed}
          loading={loading}
          projects={projects}
          searchQuery={searchQuery}
        />
      </nav>
      <div className="flex shrink-0 items-center gap-0.5 px-3 pt-2 pb-3">
        <SidebarUserMenu />
        <div className="ml-auto flex items-center gap-0.5 text-muted-foreground">
          <CodeNavButtons />
        </div>
      </div>
    </aside>
  );
}
