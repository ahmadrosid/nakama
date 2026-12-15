import { Button } from "@nakama/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@nakama/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@nakama/ui/tooltip";
import { cn } from "@nakama/ui/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Add01Icon,
  Alert02Icon,
  ArrowRight01Icon,
  ArrowUp02Icon,
  FilterHorizontalIcon,
  FourFinger03Icon,
  GitPullRequestIcon,
  Message01Icon,
  PencilEdit02Icon,
  Search01Icon,
  SecurityCheckIcon,
  SidebarLeftIcon,
  SourceCodeIcon,
  Tick02Icon,
} from "hugeicons-react";
import { type ReactElement, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { AddProjectButton } from "@/components/CodeModeAddProject";
import { CodeModeProjectMenu } from "@/components/CodeModeProjectMenu";
import { SidebarUserMenu } from "@/components/SidebarUserMenu";
import { useTheme } from "@/context/use-theme";
import { useSidebarCollapsed } from "@/hooks/use-sidebar-collapsed";
import { buildChatPath } from "@/lib/chat-history";
import { client, formatError } from "@/lib/client";
import {
  queueCodeTask,
  useAppMode,
  useSelectedCodeProject,
} from "@/lib/code-mode";
import {
  findNavItem,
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

const CODE_NAV_PAGES: PageId[] = ["automations", "customize"];

/** The saved projects, and the picked one or else the first. */
function useCodeProjects() {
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

  return { active, failed: query.isError, projects };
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
              {session.title || session.preview || "New session"}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** Switches the sidebar between agent and code mode. */
export function ModeSwitch() {
  const { mode, setMode } = useAppMode();

  return (
    <div className="flex shrink-0 gap-0.5 rounded-lg bg-muted p-0.5">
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
                    "flex h-6 w-7 items-center justify-center rounded-md transition-colors",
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
            <TooltipContent side="bottom" sideOffset={6}>
              {option.label}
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
 * Code mode sidebar. It has no organization switcher or rail: code work is
 * local, and the header picks the project.
 */
export function CodeModeSidebar() {
  const location = useLocation();
  const page = pageIdFromPath(location.pathname);
  const { resolvedTheme } = useTheme();
  // Same stored state and Ctrl/Cmd+B shortcut as the agent sidebar.
  const { collapsed, toggle } = useSidebarCollapsed({ shortcut: true });
  const { active, failed, projects } = useCodeProjects();
  const tooltipSide = collapsed ? "right" : "top";

  const newSession = (
    <IconAction label="New session" side={tooltipSide}>
      <Button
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

  return (
    <aside
      aria-label="Code navigation"
      className="sidebar-shell sidebar-shell--wide flex h-full shrink-0 flex-col overflow-hidden border-border/50 border-r"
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
            <Button
              aria-label="Collapse sidebar"
              className="-mr-1 shrink-0 bg-muted text-muted-foreground hover:text-foreground"
              onClick={toggle}
              size="icon-sm"
              title="Collapse sidebar"
              type="button"
              variant="ghost"
            >
              <SidebarLeftIcon
                aria-hidden
                className="size-4"
                strokeWidth={1.75}
              />
            </Button>
          </>
        )}
      </div>
      <nav className="flex min-h-0 flex-1 flex-col">
        {collapsed ? (
          newSession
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
                {newSession}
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
          <IconAction label="Pull requests" side={tooltipSide}>
            {/* Pull requests are not built yet. */}
            <Button
              aria-label="Pull requests"
              className="text-muted-foreground"
              disabled
              size="icon-sm"
              type="button"
              variant="ghost"
            >
              <GitPullRequestIcon
                aria-hidden
                className="size-4"
                strokeWidth={1.75}
              />
            </Button>
          </IconAction>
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

const COMPOSER_PICKER_CLASS =
  "flex h-7 items-center gap-1.5 rounded-full px-2 font-medium text-[13px] text-foreground disabled:opacity-50";

const PERMISSIONS = [
  {
    description: "Nakama asks before it edits files or runs commands.",
    icon: FourFinger03Icon,
    label: "Ask",
    mode: "ask",
    title: "Ask for approval",
  },
  {
    description: "A reviewer checks each action and approves the safe ones.",
    icon: SecurityCheckIcon,
    label: "Auto",
    mode: "auto",
    title: "Approve for me",
  },
  {
    description:
      "Nakama runs everything without asking. Use it only in a trusted repo.",
    icon: Alert02Icon,
    label: "Full access",
    mode: "full",
    title: "Full access",
  },
] as const;

type PermissionMode = (typeof PERMISSIONS)[number]["mode"];

/** Picks how much the session may do without asking. It starts at Ask. */
function PermissionPicker() {
  const [mode, setMode] = useState<PermissionMode>("ask");

  const current =
    PERMISSIONS.find((option) => option.mode === mode) ?? PERMISSIONS[0];

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            aria-label={`Permissions: ${current.title}`}
            className={cn(
              COMPOSER_PICKER_CLASS,
              "transition-colors hover:bg-muted/60 data-popup-open:bg-muted/60",
              mode === "full" && "text-destructive"
            )}
            type="button"
          />
        }
      >
        <current.icon aria-hidden className="size-3.5" strokeWidth={1.75} />
        {current.label}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-85" side="top">
        {PERMISSIONS.map((option) => {
          const selected = option.mode === mode;

          return (
            <DropdownMenuItem
              className={cn(
                "items-start gap-2.5 px-2 py-1.5",
                selected && "bg-muted"
              )}
              key={option.mode}
              onClick={() => setMode(option.mode)}
            >
              <span
                className={cn(
                  "mt-px flex size-7 shrink-0 items-center justify-center rounded-md",
                  option.mode === "full"
                    ? "bg-destructive/10 text-destructive"
                    : "bg-muted text-foreground"
                )}
              >
                <option.icon
                  aria-hidden
                  className="size-4"
                  strokeWidth={1.75}
                />
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-medium text-[13px] text-foreground leading-5">
                  {option.title}
                </span>
                <span className="text-muted-foreground text-xs leading-4">
                  {option.description}
                </span>
              </span>
              {selected ? (
                <Tick02Icon
                  aria-hidden
                  className="mt-[3px] size-3.5 text-foreground"
                  strokeWidth={1.75}
                />
              ) : null}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Code mode new session. It starts a code chat in the picked project and opens
 * it in the chat page, which sends the task. The model picker is not built
 * yet, so it stays disabled.
 */
export function CodeModeNewSession() {
  const { active } = useCodeProjects();
  const [task, setTask] = useState("");
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const start = useMutation({
    mutationFn: async (projectPath: string) => {
      const { sessionId } = await client.createCodeSession(projectPath);

      return { projectPath, session: await client.getSession(sessionId) };
    },
    onSuccess: ({ projectPath, session }) => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.codeSessions(projectPath),
      });
      queueCodeTask(session.id, task.trim());
      navigate(buildChatPath(session.profileId, session.id));
    },
  });

  const canStart = Boolean(active && task.trim()) && !start.isPending;

  const submit = () => {
    if (active && canStart) {
      start.mutate(active.absolutePath);
    }
  };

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
        <div className="flex w-full max-w-160 flex-col gap-2 rounded-[14px] border border-border bg-background px-3 pt-2.5 pb-2 shadow-xs">
          <textarea
            aria-label="Task"
            className="field-sizing-content max-h-60 min-h-10 w-full resize-none bg-transparent text-foreground text-sm leading-normal outline-none placeholder:text-muted-foreground"
            onChange={(event) => setTask(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                submit();
              }
            }}
            placeholder={
              active ? `What should ${active.name} build?` : "Describe a task"
            }
            value={task}
          />
          <div className="flex items-center gap-1.5">
            <Button
              aria-label="Attach files"
              className="-ml-1 text-muted-foreground"
              disabled
              size="icon-sm"
              title="Attach files"
              type="button"
              variant="ghost"
            >
              <Add01Icon aria-hidden className="size-3.5" />
            </Button>
            <button className={COMPOSER_PICKER_CLASS} disabled type="button">
              Model
            </button>
            <PermissionPicker />
            <button
              aria-label="Start session"
              className="ml-auto flex size-7 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground disabled:opacity-50"
              disabled={!canStart}
              onClick={submit}
              title="Start session"
              type="button"
            >
              <ArrowUp02Icon aria-hidden className="size-3.5" />
            </button>
          </div>
        </div>
        {start.isError ? (
          <p className="mt-2 text-destructive text-sm" role="alert">
            {formatError(start.error)}
          </p>
        ) : null}
      </div>
    </div>
  );
}
