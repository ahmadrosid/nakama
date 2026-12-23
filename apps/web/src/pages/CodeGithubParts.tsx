import type { CodeIssuePullRequestReference } from "@nakama/core/contract";
import { Tooltip, TooltipContent, TooltipTrigger } from "@nakama/ui/tooltip";
import { cn } from "@nakama/ui/utils";
import { GitPullRequestIcon } from "hugeicons-react";
import type { ReactElement, ReactNode } from "react";
import { Link } from "react-router-dom";
import { PAGE_PATHS } from "@/lib/navigation";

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
  name,
  team = false,
}: {
  className?: string;
  name: string;
  team?: boolean;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "relative inline-flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-full border bg-muted font-semibold text-[11px] text-muted-foreground uppercase",
        className
      )}
    >
      {name.slice(0, 1)}
      {team ? null : (
        <img
          alt=""
          className="absolute inset-0 size-full bg-muted object-cover"
          height={24}
          loading="lazy"
          onError={(event) => {
            event.currentTarget.hidden = true;
          }}
          referrerPolicy="no-referrer"
          src={`https://avatars.githubusercontent.com/${encodeURIComponent(name)}?size=48`}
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
