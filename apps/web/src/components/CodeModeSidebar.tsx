import { Button } from "@nakama/ui/button";
import { Input } from "@nakama/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@nakama/ui/tooltip";
import { cn } from "@nakama/ui/utils";
import {
  Add01Icon,
  Folder01Icon,
  GitPullRequestIcon,
  PlusSignSquareIcon,
  Search01Icon,
  SourceCodeIcon,
  UserSquareIcon,
} from "hugeicons-react";
import { Link, useLocation } from "react-router-dom";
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

// Sessions and pull requests need a repository, and nothing adds one yet.
const REPOSITORY_NAV = [
  { icon: PlusSignSquareIcon, label: "New session" },
  { icon: GitPullRequestIcon, label: "Pull requests" },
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
      <div className="flex min-h-0 flex-1 flex-col items-center px-2 py-1">
        <AddProjectButton />
      </div>
      <div className="flex shrink-0 flex-col items-center gap-1">
        <SidebarUserMenu />
      </div>
    </div>
  );
}

function AddProjectButton() {
  return (
    <Button
      aria-label="Add project"
      className="shrink-0 text-muted-foreground hover:text-foreground"
      disabled
      size="icon-sm"
      title="Add project"
      type="button"
      variant="ghost"
    >
      <Add01Icon aria-hidden className="size-4" />
    </Button>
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
        <span className="min-w-0 flex-1 truncate font-medium text-muted-foreground text-sm">
          No repository
        </span>
        <AddProjectButton />
      </div>
      <nav className="flex min-h-0 flex-1 flex-col">
        <div className="sidebar-nav-group-items shrink-0">
          {REPOSITORY_NAV.map((item) => (
            <button
              className="sidebar-nav-link disabled:pointer-events-none disabled:opacity-50"
              disabled
              key={item.label}
              type="button"
            >
              <item.icon
                aria-hidden
                className="sidebar-nav-icon"
                strokeWidth={1.75}
              />
              <span className="sidebar-nav-label truncate">{item.label}</span>
            </button>
          ))}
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
        <div className="mt-5 flex min-h-0 flex-1 flex-col">
          <h2 className="mb-1.5 px-2 text-muted-foreground text-sm">
            Sessions
          </h2>
          <div className="relative mb-3 px-2">
            <Search01Icon
              aria-hidden
              className="pointer-events-none absolute top-1/2 right-4.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              aria-label="Search sessions"
              className="border-border/60 bg-white pr-8 pl-2 shadow-none"
              disabled
              placeholder="Search sessions"
              type="text"
            />
          </div>
          <p className="px-3 py-2 text-muted-foreground text-xs">
            No sessions yet
          </p>
        </div>
      </nav>
    </aside>
  );
}
