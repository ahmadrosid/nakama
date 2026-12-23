import { type CodeIssuesResponse, NO_ASSIGNEE } from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@nakama/ui/select";
import { useQuery } from "@tanstack/react-query";
import { CheckmarkCircle02Icon, RecordIcon, UserIcon } from "hugeicons-react";
import { client, formatError } from "@/lib/client";
import { queryKeys } from "@/lib/query-keys";
import { Avatar } from "@/pages/CodeGithubParts";
import { LabelChip } from "@/pages/CodeIssuesList";
import type { IssueFilterValues, IssueView } from "@/pages/CodeIssuesPage";
import { FilterMenu, FilterSubmenu } from "@/pages/CodePullRequestsControls";

const TABS = [
  { icon: RecordIcon, label: "Open", state: "open" },
  { icon: CheckmarkCircle02Icon, label: "Closed", state: "closed" },
] as const;

const SORTS = [
  { label: "Recently updated", sort: "updated" },
  { label: "Newest", sort: "newest" },
  { label: "Oldest", sort: "oldest" },
  { label: "Most commented", sort: "comments" },
] as const;

const SHOW_FILTERS = [
  { label: "Everyone", value: "everyone" },
  { label: "Created by me", value: "created" },
  { label: "Assigned to me", value: "assigned" },
] as const;

export function IssueTabs({
  counts,
  onChange,
  state,
}: {
  counts: CodeIssuesResponse["counts"] | null;
  onChange: (state: IssueView["state"]) => void;
  state: IssueView["state"];
}) {
  return (
    <div aria-label="Issue state" className="flex gap-1" role="tablist">
      {TABS.map((tab) => (
        <Button
          aria-selected={state === tab.state}
          className={state === tab.state ? undefined : "text-muted-foreground"}
          key={tab.state}
          onClick={() => onChange(tab.state)}
          role="tab"
          size="sm"
          type="button"
          variant={state === tab.state ? "secondary" : "ghost"}
        >
          {tab.label}
          <span className="text-muted-foreground tabular-nums">
            {counts ? counts[tab.state] : "–"}
          </span>
        </Button>
      ))}
    </div>
  );
}

export function IssueSort({
  onChange,
  sort,
}: {
  onChange: (sort: IssueView["sort"]) => void;
  sort: IssueView["sort"];
}) {
  return (
    <Select
      onValueChange={(value) => {
        const next = SORTS.find((option) => option.sort === value);

        if (next) {
          onChange(next.sort);
        }
      }}
      value={sort}
    >
      <SelectTrigger aria-label="Sort issues" className="w-44">
        <SelectValue>
          {SORTS.find((option) => option.sort === sort)?.label}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {SORTS.map((option) => (
          <SelectItem key={option.sort} value={option.sort}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function IssueFilters({
  active,
  filters,
  onChange,
  onClear,
  path,
}: {
  active: number;
  filters: IssueFilterValues;
  onChange: (change: Partial<IssueFilterValues>) => void;
  onClear: () => void;
  path: string;
}) {
  const query = useQuery({
    queryFn: ({ signal }) => client.getCodePullRequestOptions(path, signal),
    queryKey: queryKeys.codePullRequestOptions(path),
    staleTime: (query) =>
      query.state.data?.status === "ready" ? 5 * 60_000 : 0,
  });

  const ready = query.data?.status === "ready" ? query.data : null;

  let peopleNote: string | undefined;

  if (query.isPending) {
    peopleNote = "Loading…";
  } else if (!ready) {
    peopleNote = query.isError
      ? formatError(query.error)
      : "GitHub did not send the list.";
  } else if (ready.hiddenPeople > 0) {
    peopleNote = `${ready.hiddenPeople} more on GitHub`;
  }

  return (
    <FilterMenu active={active} onClear={onClear}>
      <FilterSubmenu
        label="Show"
        onChange={(show) => onChange({ show })}
        options={SHOW_FILTERS}
        value={filters.show}
        valueLabel={
          SHOW_FILTERS.find((option) => option.value === filters.show)?.label
        }
      />
      <FilterSubmenu
        label="Assignee"
        note={peopleNote}
        onChange={(assignee) => onChange({ assignee })}
        options={[
          { label: "Any", value: "" },
          {
            label: (
              <span className="flex items-center gap-2">
                <UserIcon
                  aria-hidden
                  className="size-5 p-0.5 text-muted-foreground"
                />
                No assignees
              </span>
            ),
            searchText: "No assignees",
            value: NO_ASSIGNEE,
          },
          ...(ready?.people ?? []).map((name) => ({
            label: (
              <span className="flex items-center gap-2">
                <Avatar className="size-5" name={name} />
                <span className="truncate">{name}</span>
              </span>
            ),
            value: name,
          })),
        ]}
        searchLabel="Search assignees"
        value={filters.assignee}
        valueLabel={
          filters.assignee === NO_ASSIGNEE ? "None" : filters.assignee || "Any"
        }
      />
      <FilterSubmenu
        label="Label"
        onChange={(label) => onChange({ label })}
        options={[
          { label: "Any", value: "" },
          ...(ready?.labels ?? []).map(({ color, name }) => ({
            label: <LabelChip color={color} name={name} />,
            value: name,
          })),
        ]}
        value={filters.label}
        valueLabel={filters.label || "Any"}
      />
    </FilterMenu>
  );
}
