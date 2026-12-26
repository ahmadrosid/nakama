import type {
  CodeSessionPullRequestState,
  SessionSummary,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@nakama/ui/dropdown-menu";
import { cn } from "@nakama/ui/utils";
import { FilterHorizontalIcon, Tick02Icon } from "hugeicons-react";
import { PULL_REQUEST_STATES } from "@/components/CodeModeSessionRow";
import { CodingAgentLogo } from "@/components/coding-agent-logos";
import { useTheme } from "@/context/use-theme";
import { markLogoSrc } from "@/lib/theme";

const SESSION_STATUS_FILTERS = [
  { label: "Running", value: "running" },
  { label: "Open pull request", value: "open" },
  { label: "Merged pull request", value: "merged" },
  { label: "Closed pull request", value: "closed" },
] as const;

const SESSION_AGENT_FILTERS = [
  { label: "Nakama", value: "nakama" },
  { label: "Claude", value: "claude" },
  { label: "Codex", value: "codex" },
  { label: "OpenCode", value: "opencode" },
] as const;

/** Picked values; an empty list does not filter. */
export interface SessionFilter {
  agents: (typeof SESSION_AGENT_FILTERS)[number]["value"][];
  statuses: (typeof SESSION_STATUS_FILTERS)[number]["value"][];
}

export const NO_SESSION_FILTER: SessionFilter = { agents: [], statuses: [] };

/** A chat matches one picked value of each list that has one. */
export function matchesFilter(
  session: SessionSummary,
  pullRequestState: CodeSessionPullRequestState | undefined,
  filter: SessionFilter
) {
  const agent = session.codingAgent ?? "nakama";

  if (
    filter.agents.length > 0 &&
    !filter.agents.some((value) => value === agent)
  ) {
    return false;
  }

  if (filter.statuses.length === 0) {
    return true;
  }

  return filter.statuses.some((status) => {
    if (status === "running") {
      return session.active;
    }

    // Failed checks leave the pull request open.
    if (status === "open") {
      return pullRequestState === "open" || pullRequestState === "failing";
    }

    return pullRequestState === status;
  });
}

function toggled<T>(values: T[], value: T) {
  return values.includes(value)
    ? values.filter((item) => item !== value)
    : [...values, value];
}

function StatusFilterIcon({
  status,
}: {
  status: SessionFilter["statuses"][number];
}) {
  if (status === "running") {
    return <span className="size-2 rounded-full bg-primary" />;
  }

  const state = PULL_REQUEST_STATES[status];

  return (
    <state.icon
      aria-hidden
      className={cn("size-4", state.className)}
      strokeWidth={1.75}
    />
  );
}

/** The sidebar's filter button and its menu. */
export function SessionFilterMenu({
  filter,
  onChange,
}: {
  filter: SessionFilter;
  onChange: (filter: SessionFilter) => void;
}) {
  const { resolvedTheme } = useTheme();
  const filtering = filter.agents.length + filter.statuses.length > 0;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label="Filter sessions"
            className={cn(
              "text-muted-foreground hover:text-foreground data-popup-open:bg-muted data-popup-open:text-foreground",
              filtering && "text-foreground"
            )}
            size="icon-xs"
            title="Filter sessions"
            type="button"
            variant="ghost"
          />
        }
      >
        <FilterHorizontalIcon
          aria-hidden
          className="size-3.5"
          strokeWidth={1.75}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <div className="px-1.5 py-1 font-medium text-muted-foreground text-xs">
          Status
        </div>
        {SESSION_STATUS_FILTERS.map((option) => {
          const checked = filter.statuses.includes(option.value);

          return (
            <DropdownMenuCheckboxItem
              checked={checked}
              key={option.value}
              onCheckedChange={() =>
                onChange({
                  ...filter,
                  statuses: toggled(filter.statuses, option.value),
                })
              }
            >
              <span className="flex size-4 items-center justify-center">
                <StatusFilterIcon status={option.value} />
              </span>
              <span className="flex-1">{option.label}</span>
              {checked ? <Tick02Icon aria-hidden strokeWidth={1.75} /> : null}
            </DropdownMenuCheckboxItem>
          );
        })}
        <DropdownMenuSeparator />
        <div className="px-1.5 py-1 font-medium text-muted-foreground text-xs">
          Agent
        </div>
        {SESSION_AGENT_FILTERS.map((option) => {
          const checked = filter.agents.includes(option.value);

          return (
            <DropdownMenuCheckboxItem
              checked={checked}
              key={option.value}
              onCheckedChange={() =>
                onChange({
                  ...filter,
                  agents: toggled(filter.agents, option.value),
                })
              }
            >
              <span className="flex size-4 items-center justify-center">
                {option.value === "nakama" ? (
                  <img
                    alt=""
                    className="size-3.5 object-contain"
                    src={markLogoSrc(resolvedTheme)}
                  />
                ) : (
                  <CodingAgentLogo agent={option.value} className="size-3.5" />
                )}
              </span>
              <span className="flex-1">{option.label}</span>
              {checked ? <Tick02Icon aria-hidden strokeWidth={1.75} /> : null}
            </DropdownMenuCheckboxItem>
          );
        })}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          className="text-muted-foreground"
          disabled={!filtering}
          onClick={() => onChange(NO_SESSION_FILTER)}
        >
          Clear filters
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
