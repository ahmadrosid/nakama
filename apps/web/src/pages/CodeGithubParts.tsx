import type { CodeIssuePullRequestReference } from "@nakama/core/contract";
import { Tooltip, TooltipContent, TooltipTrigger } from "@nakama/ui/tooltip";
import { cn } from "@nakama/ui/utils";
import { GitPullRequestIcon } from "hugeicons-react";
import type { ReactElement, ReactNode } from "react";
import { Link } from "react-router-dom";
import { ProjectPicker } from "@/components/CodeModeComposerMenus";
import { useCodeProjects } from "@/components/CodeModeSidebar";
import { PAGE_PATHS } from "@/lib/navigation";

const LIST_PAGES = [
  { label: "Issues", page: "issues" },
  { label: "Pull requests", page: "pull-requests" },
] as const;

/**
 * The frame of the issues and pull requests lists. The tabs are the only
 * visible way to the issues, so a narrow window puts the toolbar below them.
 */
export function GithubPageFrame({
  children,
  page,
  toolbar,
}: {
  children: ReactNode;
  page: (typeof LIST_PAGES)[number]["page"];
  toolbar?: ReactNode;
}) {
  const { active, projects } = useCodeProjects();

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="app-shell-header justify-between gap-4 px-4 max-lg:h-auto max-lg:flex-col max-lg:items-stretch max-lg:gap-3 max-lg:border-b-0 sm:px-6">
        <h1 className="sr-only">
          {LIST_PAGES.find((tab) => tab.page === page)?.label}
        </h1>
        <div className="flex min-w-0 items-center gap-4 self-stretch border-border/50 max-lg:h-11 max-lg:border-b lg:shrink-0">
          {active ? (
            <>
              <ProjectPicker active={active} projects={projects} />
              <span
                aria-hidden
                className="-ml-1.5 h-5 w-px shrink-0 bg-border"
              />
            </>
          ) : null}
          <nav
            aria-label="GitHub"
            className="flex shrink-0 gap-5 self-stretch whitespace-nowrap"
          >
            {LIST_PAGES.map((tab) => (
              <Link
                aria-current={tab.page === page ? "page" : undefined}
                className={cn(
                  "-mb-px flex items-center border-b-2 pt-0.5 text-[15px] tracking-tight outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                  tab.page === page
                    ? "border-primary font-semibold text-foreground"
                    : "border-transparent font-medium text-muted-foreground hover:text-foreground"
                )}
                key={tab.page}
                to={PAGE_PATHS[tab.page]}
              >
                {tab.label}
              </Link>
            ))}
          </nav>
        </div>
        {toolbar}
      </header>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4 sm:px-6">
        {children}
      </div>
    </div>
  );
}

export function KeyTip({
  children,
  keys,
}: {
  children: ReactElement;
  keys: string[];
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent side="top" sideOffset={6}>
        <kbd className="font-sans">{keys.join(" ")}</kbd>
      </TooltipContent>
    </Tooltip>
  );
}

export function Avatar({
  className,
  login,
  name,
  team = false,
}: {
  className?: string;
  login?: string | null;
  name: string;
  team?: boolean;
}) {
  const account = login === undefined ? name : login;

  return (
    <span
      aria-hidden
      className={cn(
        "relative inline-flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-full border bg-muted font-semibold text-[11px] text-muted-foreground uppercase",
        className
      )}
    >
      {name.slice(0, 1)}
      {team || !account ? null : (
        <img
          alt=""
          className="absolute inset-0 size-full bg-muted object-cover"
          height={24}
          loading="lazy"
          onError={(event) => {
            event.currentTarget.hidden = true;
          }}
          referrerPolicy="no-referrer"
          src={`https://avatars.githubusercontent.com/${encodeURIComponent(account)}?size=48`}
          width={24}
        />
      )}
    </span>
  );
}

export function GithubLink({
  children,
  href,
}: {
  children: ReactNode;
  href: string;
}) {
  return (
    <a
      className="inline-block text-muted-foreground text-sm underline underline-offset-2"
      href={href}
      rel="noopener noreferrer"
      target="_blank"
    >
      {children}
    </a>
  );
}

const PILL_CLASS =
  "relative z-10 inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-muted-foreground tabular-nums outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring";

export function PullRequestPill({
  pullRequest,
  repository,
  size = "sm",
  titled = false,
}: {
  pullRequest: CodeIssuePullRequestReference;
  repository: string | null;
  size?: "md" | "sm";
  titled?: boolean;
}) {
  const className = cn(
    PILL_CLASS,
    size === "md" ? "text-sm leading-5" : "text-xs"
  );

  const same = pullRequest.repository === repository;

  const pill = (
    <>
      <GitPullRequestIcon
        aria-hidden
        className={cn("shrink-0", size === "md" ? "size-3.5" : "size-3")}
      />
      <span className="truncate">
        {same ? "" : pullRequest.repository}#{pullRequest.number}
        {titled ? ` ${pullRequest.title}` : ""}
      </span>
    </>
  );

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          same ? (
            <Link
              className={className}
              to={`${PAGE_PATHS["pull-requests"]}/${pullRequest.number}`}
            >
              {pill}
            </Link>
          ) : (
            <a
              className={className}
              href={pullRequest.url}
              rel="noopener noreferrer"
              target="_blank"
            >
              {pill}
            </a>
          )
        }
      />
      <TooltipContent>
        <span className="flex min-w-0 flex-col">
          <span className="break-words">
            #{pullRequest.number} {pullRequest.title}
          </span>
          <span className="capitalize opacity-70">{pullRequest.state}</span>
        </span>
      </TooltipContent>
    </Tooltip>
  );
}
