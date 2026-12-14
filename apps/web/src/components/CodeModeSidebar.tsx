import { Tooltip, TooltipContent, TooltipTrigger } from "@nakama/ui/tooltip";
import { cn } from "@nakama/ui/utils";
import { Folder01Icon, SourceCodeIcon, UserSquareIcon } from "hugeicons-react";
import { Link, useLocation } from "react-router-dom";
import { SidebarNotifications } from "@/components/SidebarNotifications";
import { SidebarUserMenu } from "@/components/SidebarUserMenu";
import { useTheme } from "@/context/use-theme";
import { useAppMode } from "@/lib/code-mode";
import {
  findNavItem,
  PAGE_PATHS,
  type PageId,
  pageIdFromPath,
} from "@/lib/navigation";
import { markLogoSrc } from "@/lib/theme";

const MODES = [
  { icon: UserSquareIcon, label: "Agent mode", mode: "agent" },
  { icon: SourceCodeIcon, label: "Code mode", mode: "code" },
] as const;

const CODE_NAV_PAGES: PageId[] = ["automations", "customize"];

/** Switches the rail and sidebar between agent and code mode. */
export function ModeSwitch() {
  const { mode, setMode } = useAppMode();

  return (
    <div className="flex shrink-0 flex-col gap-0.5 rounded-lg bg-muted p-0.5">
      {MODES.map((option) => {
        const active = option.mode === mode;

        return (
          <Tooltip key={option.mode}>
            <TooltipTrigger
              render={
                <button
                  aria-label={option.label}
                  aria-pressed={active}
                  className={cn(
                    "flex size-8 items-center justify-center rounded-md transition-colors",
                    active
                      ? "bg-background text-foreground shadow"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                  onClick={() => setMode(option.mode)}
                  type="button"
                >
                  <option.icon
                    aria-hidden
                    className="size-4"
                    strokeWidth={1.75}
                  />
                </button>
              }
            />
            <TooltipContent side="right" sideOffset={8}>
              {option.label}
            </TooltipContent>
          </Tooltip>
        );
      })}
    </div>
  );
}

export function CodeModeRail() {
  const { resolvedTheme } = useTheme();

  return (
    <div
      aria-label="Modes"
      className="flex h-full w-14 shrink-0 flex-col items-center gap-2 border-border/50 border-r bg-sidebar/60 py-3"
    >
      <div className="flex size-7 shrink-0 items-center justify-center">
        <img
          alt="Nakama"
          className="size-5.5 -translate-y-px object-contain"
          src={markLogoSrc(resolvedTheme)}
        />
      </div>
      <ModeSwitch />
      <div className="min-h-0 flex-1" />
      <div className="flex shrink-0 flex-col items-center gap-1">
        <SidebarUserMenu />
      </div>
    </div>
  );
}

/** Code mode sidebar. It has no organization switcher: code work is local. */
export function CodeModeSidebar() {
  const location = useLocation();
  const page = pageIdFromPath(location.pathname);

  return (
    <aside
      aria-label="Code navigation"
      className="sidebar-shell flex h-full shrink-0 flex-col overflow-hidden border-border/50 border-r"
    >
      <div className="app-shell-header">
        <Folder01Icon
          aria-hidden
          className="size-3.5 shrink-0 text-muted-foreground"
          strokeWidth={1.75}
        />
        <span className="min-w-0 flex-1 truncate font-medium text-sm">
          Code
        </span>
      </div>
      <nav className="flex min-h-0 flex-1 flex-col">
        <div className="sidebar-nav-group-items shrink-0">
          {CODE_NAV_PAGES.map((pageId) => {
            const item = findNavItem(pageId);

            if (!item) {
              return null;
            }

            return (
              <Link
                aria-current={page === pageId ? "page" : undefined}
                className="sidebar-nav-link"
                data-active={page === pageId || undefined}
                key={pageId}
                title={item.description}
                to={PAGE_PATHS[pageId]}
              >
                <item.icon
                  aria-hidden
                  className="sidebar-nav-icon"
                  strokeWidth={1.75}
                />
                <span className="sidebar-nav-label truncate">{item.label}</span>
              </Link>
            );
          })}
        </div>
        <div className="mt-5 min-h-0 flex-1 px-2">
          <h2 className="mb-1.5 text-muted-foreground text-sm">Sessions</h2>
          <p className="text-muted-foreground text-xs">No sessions yet</p>
        </div>
      </nav>
      <SidebarNotifications collapsed={false} />
    </aside>
  );
}
