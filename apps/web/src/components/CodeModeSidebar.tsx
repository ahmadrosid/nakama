import type { CodeProject } from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@nakama/ui/tooltip";
import { cn } from "@nakama/ui/utils";
import { useQuery } from "@tanstack/react-query";
import {
  Add01Icon,
  ArrowRight01Icon,
  ArrowUp02Icon,
  FilterHorizontalIcon,
  GitPullRequestIcon,
  Message01Icon,
  PencilEdit02Icon,
  Search01Icon,
  SidebarLeftIcon,
  SourceCodeIcon,
} from "hugeicons-react";
import { type ReactElement, useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { AddProjectButton } from "@/components/CodeModeAddProject";
import { CodeModeProjectMenu } from "@/components/CodeModeProjectMenu";
import { SidebarUserMenu } from "@/components/SidebarUserMenu";
import { useTheme } from "@/context/use-theme";
import { useSidebarCollapsed } from "@/hooks/use-sidebar-collapsed";
import { client } from "@/lib/client";
import { useAppMode, useSelectedCodeProject } from "@/lib/code-mode";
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
            {/* Sessions are not built yet, so search and filter stay off. */}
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
            <p className="px-2 py-1.5 text-muted-foreground text-xs">
              No sessions yet
            </p>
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

const SUGGESTED_TASKS = [
  "Explore codebase",
  "Review latest commit",
  "Write tests",
] as const;

const COMPOSER_PICKER_CLASS =
  "flex h-7 items-center gap-1.5 rounded-full px-2 font-medium text-[13px] text-foreground disabled:opacity-50";

export function CodeModeNewSession() {
  const { active } = useCodeProjects();

  return <CodeModeSessionComposer key={active?.path} project={active} />;
}

interface CodeTurn {
  sessionId?: string;
  finished: boolean;
  stopRequested: boolean;
}

async function stopCodeTurn(turn: CodeTurn) {
  turn.stopRequested = true;

  if (!turn.sessionId || turn.finished) {
    return;
  }

  const deadline = Date.now() + 5000;

  while (!turn.finished && Date.now() < deadline) {
    if ((await client.getSessionStatus(turn.sessionId)).active) {
      await client.stopSessionTurn(turn.sessionId);

      return;
    }

    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  if (!turn.finished) {
    throw new Error("Code session is still starting. Try Stop again.");
  }
}

function CodeModeSessionComposer({ project }: { project: CodeProject | null }) {
  const bridge = window.nakamaDesktop?.codeBrowser;
  const [preview, setPreview] = useState("");
  const [browserId, setBrowserId] = useState<string>();
  const [frame, setFrame] = useState("");
  const [manual, setManual] = useState(false);
  const [transferring, setTransferring] = useState(false);
  const [browserError, setBrowserError] = useState("");
  const [task, setTask] = useState("");
  const [reply, setReply] = useState("");
  const [error, setError] = useState("");
  const [running, setRunning] = useState(false);
  const [stopping, setStopping] = useState(false);
  const turnRef = useRef<CodeTurn>(null);

  useEffect(
    () => () => {
      const turn = turnRef.current;

      if (turn && !turn.stopRequested) {
        stopCodeTurn(turn).catch((failure) =>
          console.error("Failed to stop the Code session", failure)
        );
      }
    },
    []
  );

  useEffect(() => {
    if (!browserId || !bridge) {
      return;
    }

    let closed = false;
    let timer: ReturnType<typeof setTimeout>;

    const refresh = async () => {
      try {
        const image = await bridge("frame", browserId);

        if (closed) {
          return;
        }

        if (image) {
          setFrame(image);
        }

        timer = setTimeout(refresh, 200);
      } catch {
        if (!closed) {
          setBrowserError(
            "The browser stopped. Start a new session to reopen it."
          );
        }
      }
    };

    void refresh();

    return () => {
      closed = true;
      clearTimeout(timer);
      void bridge("close", browserId).catch(console.error);
    };
  }, [bridge, browserId]);

  async function browserAction(
    action: "input" | "take" | "hand-back",
    input?: string | { x: number; y: number }
  ) {
    if (!browserId || !bridge || transferring) {
      return;
    }

    setBrowserError("");

    if (action !== "input") {
      setTransferring(true);
    }

    try {
      await bridge(action, browserId, input);

      if (action !== "input") {
        setManual(action === "take");
      }
    } catch {
      setBrowserError("Browser action could not complete.");
    } finally {
      if (action !== "input") {
        setTransferring(false);
      }
    }
  }

  async function start() {
    const prompt = task.trim();

    if (!project || !prompt || turnRef.current) {
      return;
    }

    const turn: CodeTurn = { finished: false, stopRequested: false };
    turnRef.current = turn;
    setRunning(true);
    setError("");
    setReply("");
    setFrame("");
    setManual(false);
    setBrowserError("");

    try {
      const { sessionId } = await client.createCodeSession(
        project.absolutePath
      );

      if (turn.stopRequested) {
        return;
      }

      turn.sessionId = sessionId;

      if (bridge && preview.trim()) {
        await bridge("open", sessionId, preview.trim());

        if (turn.stopRequested) {
          return;
        }

        setBrowserId(sessionId);
      }

      await client.createChatSession(sessionId, "code").sendStream(prompt, {
        onChunk: (text) => setReply((current) => current + text),
        onDone: setReply,
      });
    } catch (failure) {
      if (!turn.stopRequested) {
        setError(
          failure instanceof Error ? failure.message : "Code session failed."
        );
      }
    } finally {
      if (bridge && turn.sessionId && preview.trim()) {
        await bridge("close", turn.sessionId).catch(console.error);
      }

      turn.finished = true;
      turnRef.current = null;
      setBrowserId(undefined);
      setFrame("");
      setRunning(false);
      setStopping(false);
    }
  }

  async function stop() {
    const turn = turnRef.current;

    if (!turn || stopping) {
      return;
    }

    setStopping(true);
    setError("");

    try {
      await stopCodeTurn(turn);
    } catch (failure) {
      if (turnRef.current === turn) {
        turn.stopRequested = false;
        setError(
          failure instanceof Error
            ? failure.message
            : "Could not stop the Code session."
        );
        setStopping(false);
      }
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="app-shell-header hidden px-4 sm:flex">
        <h1 className="min-w-0 truncate px-1 font-semibold text-[15px] text-foreground tracking-tight">
          New session
        </h1>
      </header>
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center overflow-y-auto px-4 pb-16 sm:px-8">
          <h2 className="mb-6 text-center font-semibold text-[28px] text-foreground tracking-tight">
            What should we work on?
          </h2>
          <div className="flex w-full max-w-160 flex-col gap-2 rounded-[14px] border border-border bg-background px-3 pt-2.5 pb-2 shadow-xs">
            <textarea
              aria-label="Task"
              className="field-sizing-content max-h-60 min-h-10 w-full resize-none bg-transparent text-foreground text-sm leading-normal outline-none placeholder:text-muted-foreground"
              disabled={running}
              onChange={(event) => setTask(event.target.value)}
              placeholder={
                project
                  ? `What should ${project.name} build?`
                  : "Describe a task"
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
              <button
                aria-label={running ? "Stop session" : "Start session"}
                className="ml-auto flex h-7 min-w-7 shrink-0 items-center justify-center rounded-md bg-primary px-2 text-primary-foreground shadow-sm disabled:opacity-50"
                disabled={running ? stopping : !project || !task.trim()}
                onClick={() => void (running ? stop() : start())}
                type="button"
              >
                {running ? (
                  stopping ? (
                    "Stopping…"
                  ) : (
                    "Stop"
                  )
                ) : (
                  <ArrowUp02Icon aria-hidden="true" className="size-4" />
                )}
              </button>
            </div>
          </div>
          {bridge && (
            <label className="mt-4 flex w-full max-w-160 flex-col gap-1 text-sm">
              Preview URL
              <input
                className="rounded-md border bg-background px-3 py-2"
                disabled={running}
                onChange={(event) => setPreview(event.target.value)}
                placeholder="http://127.0.0.1:3000"
                type="url"
                value={preview}
              />
            </label>
          )}
          {error && <p role="alert">{error}</p>}
          {reply && (
            <div className="mt-4 max-w-160 whitespace-pre-wrap" role="log">
              {reply}
            </div>
          )}
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            {SUGGESTED_TASKS.map((suggestion) => (
              <button
                className="rounded-full border border-border px-3.5 py-1.5 text-[13px] text-foreground/75 transition-colors hover:bg-muted/50 hover:text-foreground"
                disabled={running}
                key={suggestion}
                onClick={() => setTask(suggestion)}
                type="button"
              >
                {suggestion}
              </button>
            ))}
          </div>
        </div>
        {browserId && (
          <section
            aria-label="Browser"
            className="flex w-[45%] min-w-0 flex-col gap-3 overflow-y-auto border-l p-3"
          >
            <header className="flex items-center justify-between gap-2">
              <h2 className="font-semibold">Browser</h2>
              <Button
                disabled={transferring}
                onClick={() =>
                  void browserAction(manual ? "hand-back" : "take")
                }
                variant="outline"
              >
                {manual ? "Hand back to agent" : "Take control"}
              </Button>
            </header>
            {browserError && <p role="alert">{browserError}</p>}
            {frame && (
              <button
                aria-label="Project preview"
                className="overflow-hidden rounded-md border disabled:cursor-default"
                disabled={!manual || transferring}
                onClick={(event) => {
                  const image = event.currentTarget.querySelector("img");

                  if (!image || event.detail === 0) {
                    return;
                  }

                  const rect = image.getBoundingClientRect();
                  void browserAction("input", {
                    x:
                      ((event.clientX - rect.left) * image.naturalWidth) /
                      rect.width,
                    y:
                      ((event.clientY - rect.top) * image.naturalHeight) /
                      rect.height,
                  });
                }}
                onKeyDown={(event) => {
                  if (
                    event.key.length === 1 &&
                    !(event.altKey || event.ctrlKey || event.metaKey)
                  ) {
                    event.preventDefault();
                    void browserAction("input", event.key);
                  }
                }}
                type="button"
              >
                <img
                  alt="Live project preview"
                  className="block w-full"
                  draggable={false}
                  src={frame}
                />
              </button>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
