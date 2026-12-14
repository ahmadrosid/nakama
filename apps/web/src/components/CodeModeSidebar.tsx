import { Button } from "@nakama/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@nakama/ui/dialog";
import { Input } from "@nakama/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@nakama/ui/tooltip";
import { cn } from "@nakama/ui/utils";
import {
  Add01Icon,
  ArrowDown01Icon,
  ArrowRight01Icon,
  ArrowUp02Icon,
  FileEditIcon,
  Folder01Icon,
  GitBranchIcon,
  GitPullRequestIcon,
  PlusSignSquareIcon,
  Search01Icon,
  SecurityCheckIcon,
  SourceCodeIcon,
  UserSquareIcon,
  Wrench01Icon,
} from "hugeicons-react";
import { Fragment, type ReactNode, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { SidebarUserMenu } from "@/components/SidebarUserMenu";
import { useTheme } from "@/context/use-theme";
import { useSidebarCollapsed } from "@/hooks/use-sidebar-collapsed";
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

const PROJECT_SOURCES = [
  { label: "Local folder", source: "folder" },
  { label: "Git repository", source: "git" },
  { label: "New project", source: "new" },
] as const;

type ProjectSource = (typeof PROJECT_SOURCES)[number]["source"];

const PROJECTS_DIR = "~/code";

const PROJECT_SUBMIT_LABEL: Record<ProjectSource, string> = {
  folder: "Add project",
  git: "Clone",
  new: "Create project",
};

function repositoryName(url: string) {
  const last = url.trim().replace(/\/+$/, "").split(/[/:]/).pop() ?? "";

  return last.replace(/\.git$/, "");
}

function DestinationLine({ prefix, name }: { name: string; prefix: string }) {
  return (
    <div className="flex items-center gap-1.5 text-[13px]">
      <span className="min-w-0 truncate text-muted-foreground">
        {prefix} {PROJECTS_DIR}/{name || "…"}
      </span>
      {/* Choosing another folder needs a native picker the desktop app lacks. */}
      <button
        className="shrink-0 font-medium text-foreground disabled:opacity-50"
        disabled
        type="button"
      >
        Change
      </button>
    </div>
  );
}

function ProjectField({
  children,
  id,
  label,
}: {
  children: ReactNode;
  id: string;
  label: string;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label className="font-medium text-[13px] text-foreground" htmlFor={id}>
        {label}
      </label>
      {children}
    </div>
  );
}

/**
 * Add project dialog. Nothing stores projects yet, so the fields only hold
 * input and the submit button stays disabled, like the sidebar items.
 */
function AddProjectDialog({
  onOpenChange,
  open,
}: {
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const [source, setSource] = useState<ProjectSource>("folder");
  const [folder, setFolder] = useState("");
  const [repositoryUrl, setRepositoryUrl] = useState("");
  const [name, setName] = useState("");

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="sm:max-w-140">
        <DialogHeader>
          <DialogTitle>Add project</DialogTitle>
        </DialogHeader>
        <div
          aria-label="Project source"
          className="flex w-full items-center rounded-lg bg-muted p-0.5"
          role="tablist"
        >
          {PROJECT_SOURCES.map((option) => {
            const active = option.source === source;

            return (
              <button
                aria-selected={active}
                className={cn(
                  "h-7 flex-1 rounded-md text-[13px] transition-colors",
                  active
                    ? "bg-background font-medium text-foreground shadow"
                    : "text-muted-foreground hover:text-foreground"
                )}
                key={option.source}
                onClick={() => setSource(option.source)}
                role="tab"
                type="button"
              >
                {option.label}
              </button>
            );
          })}
        </div>
        {source === "folder" ? (
          <ProjectField id="add-project-folder" label="Project folder">
            <div className="flex items-center gap-2">
              <Input
                autoFocus
                id="add-project-folder"
                onChange={(event) => setFolder(event.target.value)}
                placeholder="~/code/nakama"
                value={folder}
              />
              {/* The desktop app has no native folder picker yet. */}
              <Button disabled type="button" variant="outline">
                <Folder01Icon aria-hidden className="size-3.5" />
                Browse
              </Button>
            </div>
          </ProjectField>
        ) : null}
        {source === "git" ? (
          <>
            <ProjectField id="add-project-url" label="Repository URL">
              <Input
                autoFocus
                id="add-project-url"
                onChange={(event) => setRepositoryUrl(event.target.value)}
                placeholder="https://github.com/acme/billing-api.git"
                value={repositoryUrl}
              />
            </ProjectField>
            <DestinationLine
              name={repositoryName(repositoryUrl)}
              prefix="Clones into"
            />
          </>
        ) : null}
        {source === "new" ? (
          <ProjectField id="add-project-name" label="Project name">
            <Input
              autoFocus
              id="add-project-name"
              onChange={(event) => setName(event.target.value)}
              placeholder="billing-api"
              value={name}
            />
            <DestinationLine name={name.trim()} prefix="Creates in" />
          </ProjectField>
        ) : null}
        <DialogFooter>
          <Button
            onClick={() => onOpenChange(false)}
            type="button"
            variant="outline"
          >
            Cancel
          </Button>
          <Button disabled type="button">
            {PROJECT_SUBMIT_LABEL[source]}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AddProjectButton() {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button
        aria-label="Add project"
        className="shrink-0 text-muted-foreground hover:text-foreground"
        onClick={() => setOpen(true)}
        size="icon-sm"
        title="Add project"
        type="button"
        variant="ghost"
      >
        <Add01Icon aria-hidden className="size-4" />
      </Button>
      {open ? <AddProjectDialog onOpenChange={setOpen} open /> : null}
    </>
  );
}

/** Code mode sidebar. It has no organization switcher: code work is local. */
export function CodeModeSidebar() {
  const location = useLocation();
  const page = pageIdFromPath(location.pathname);
  // Same stored state and Ctrl/Cmd+B shortcut as the agent sidebar.
  const { collapsed, toggle } = useSidebarCollapsed({ shortcut: true });

  return (
    <aside
      aria-label="Code navigation"
      className="sidebar-shell flex h-full shrink-0 flex-col overflow-hidden border-border/50 border-r"
      data-collapsed={collapsed || undefined}
    >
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
            <Folder01Icon
              aria-hidden
              className="size-3.5 shrink-0 text-muted-foreground"
              strokeWidth={1.75}
            />
            <span className="min-w-0 flex-1 truncate font-medium text-muted-foreground text-sm">
              No repository
            </span>
            <AddProjectButton />
          </>
        )}
      </div>
      <nav className="flex min-h-0 flex-1 flex-col">
        <div className="sidebar-nav-group-items shrink-0">
          {REPOSITORY_NAV.map((item) => (
            <button
              className={cn(
                "sidebar-nav-link disabled:pointer-events-none disabled:opacity-50",
                collapsed && "sidebar-nav-link--collapsed"
              )}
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

            const link = (
              <Link
                aria-current={page === pageId ? "page" : undefined}
                className={cn(
                  "sidebar-nav-link",
                  collapsed && "sidebar-nav-link--collapsed"
                )}
                data-active={page === pageId || undefined}
                title={collapsed ? undefined : item.description}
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

            return collapsed ? (
              <Tooltip key={pageId}>
                <TooltipTrigger render={link} />
                <TooltipContent side="right" sideOffset={8}>
                  {item.label}
                </TooltipContent>
              </Tooltip>
            ) : (
              <Fragment key={pageId}>{link}</Fragment>
            );
          })}
        </div>
        {collapsed ? null : (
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
        )}
      </nav>
    </aside>
  );
}

const SESSION_MODES = [
  { icon: Wrench01Icon, label: "Build", mode: "build" },
  { icon: FileEditIcon, label: "Plan", mode: "plan" },
] as const;

const SUGGESTED_TASKS = [
  "Explore codebase",
  "Review latest commit",
  "Write tests",
] as const;

const COMPOSER_PICKER_CLASS =
  "flex h-7 items-center gap-1.5 rounded-full border border-border bg-background px-2.5 font-medium text-[13px] text-foreground shadow-xs disabled:opacity-50";

/**
 * Code mode new session. Sending, pickers and suggestions need a repository,
 * and nothing adds one yet, so they stay disabled like the sidebar items.
 */
export function CodeModeNewSession() {
  const [sessionMode, setSessionMode] =
    useState<(typeof SESSION_MODES)[number]["mode"]>("build");

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="app-shell-header hidden px-4 sm:flex">
        <h1 className="min-w-0 truncate px-1 font-semibold text-[15px] text-foreground tracking-tight">
          New session
        </h1>
      </header>
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-4 pb-16 sm:px-8">
        <h2 className="mb-6 text-center font-semibold text-[28px] text-foreground tracking-tight">
          What should we work on?
        </h2>
        <div className="flex w-full max-w-160 flex-col gap-1 rounded-[18px] bg-sidebar-accent p-1">
          <div className="flex h-7 items-center justify-between gap-2 pr-2 pl-0.5">
            <div className="flex items-center gap-0.5">
              {SESSION_MODES.map((option) => {
                const active = option.mode === sessionMode;

                return (
                  <button
                    aria-pressed={active}
                    className={cn(
                      "flex h-6 items-center gap-1.5 rounded-full px-2.5 text-[13px] text-sidebar-accent-foreground transition-colors",
                      active
                        ? "bg-background font-semibold shadow-xs"
                        : "font-medium hover:bg-background/60"
                    )}
                    key={option.mode}
                    onClick={() => setSessionMode(option.mode)}
                    type="button"
                  >
                    <option.icon
                      aria-hidden
                      className="size-3.5"
                      strokeWidth={1.75}
                    />
                    {option.label}
                  </button>
                );
              })}
            </div>
            <button
              className="flex items-center gap-1 font-medium text-[13px] text-sidebar-accent-foreground disabled:opacity-50"
              disabled
              type="button"
            >
              <GitBranchIcon
                aria-hidden
                className="size-3.5"
                strokeWidth={1.75}
              />
              New worktree
              <ArrowDown01Icon aria-hidden className="size-3" />
            </button>
          </div>
          <div className="flex flex-col gap-1.5 rounded-[14px] bg-background px-3 pt-2.5 pb-2 shadow-sm">
            <textarea
              aria-label="Task"
              className="field-sizing-content max-h-60 min-h-11 w-full resize-none bg-transparent px-0.5 text-[15px] text-foreground leading-normal outline-none placeholder:text-muted-foreground"
              placeholder="Describe a task"
            />
            <div className="flex items-center gap-1">
              <Button
                aria-label="Attach files"
                className="text-muted-foreground"
                disabled
                size="icon-sm"
                title="Attach files"
                type="button"
                variant="ghost"
              >
                <Add01Icon aria-hidden className="size-4.5" />
              </Button>
              <button className={COMPOSER_PICKER_CLASS} disabled type="button">
                Model
                <ArrowDown01Icon
                  aria-hidden
                  className="size-3 text-muted-foreground"
                />
              </button>
              <button className={COMPOSER_PICKER_CLASS} disabled type="button">
                <SecurityCheckIcon
                  aria-hidden
                  className="size-3.5"
                  strokeWidth={1.75}
                />
                Ask
                <ArrowDown01Icon
                  aria-hidden
                  className="size-3 text-muted-foreground"
                />
              </button>
              <button
                aria-label="Start session"
                className="ml-auto flex size-7 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground disabled:opacity-50"
                disabled
                title="Start session"
                type="button"
              >
                <ArrowUp02Icon aria-hidden className="size-4" />
              </button>
            </div>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          {SUGGESTED_TASKS.map((task) => (
            <button
              className="rounded-full border border-border px-3.5 py-1.5 text-[13px] text-muted-foreground disabled:opacity-50"
              disabled
              key={task}
              type="button"
            >
              {task}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
