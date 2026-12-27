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
import { RunningBars } from "@/components/CodeModeSessionRow";
import { CodingAgentLogo } from "@/components/coding-agent-logos";
import { useTheme } from "@/context/use-theme";
import {
  NO_SESSION_FILTER,
  PULL_REQUEST_STATES,
  SESSION_AGENT_FILTERS,
  SESSION_STATUS_FILTERS,
  type SessionFilter,
} from "@/lib/code-mode";
import { markLogoSrc } from "@/lib/theme";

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
    return <RunningBars />;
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
