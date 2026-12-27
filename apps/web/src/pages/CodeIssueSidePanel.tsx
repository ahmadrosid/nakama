import type { CodeIssueDetail } from "@nakama/core/contract";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@nakama/ui/command";
import { Popover, PopoverContent } from "@nakama/ui/popover";
import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { PAGE_PATHS } from "@/lib/navigation";
import { GithubLink, PullRequestPill } from "@/pages/CodeGithubParts";
import {
  StatusButton,
  type StatusOption,
} from "@/pages/CodePullRequestSidePanel";
import type { Act } from "@/pages/code-issue.shared";
import { useCodeSuggestions } from "@/pages/code-markdown-suggestions";

export function IssueStatus({
  act,
  issue,
}: {
  act: Act;
  issue: CodeIssueDetail;
}) {
  const { can, number } = issue;
  const anchor = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [original, setOriginal] = useState<number | null>(null);
  const options: StatusOption[] = [];

  if (can.reopen) {
    options.push({
      label: "Reopen issue",
      onSubmit: () => act({ action: "reopen" }),
    });
  }

  if (can.close) {
    options.push(
      {
        label: "Close as completed",
        onSubmit: () => act({ action: "close", reason: "completed" }),
      },
      {
        label: "Close as not planned",
        onSubmit: () => act({ action: "close", reason: "not-planned" }),
      },
      {
        label: "Close as duplicate",
        onPick: () => setOpen(true),
        onSubmit: async () => {
          if (original === null) {
            setOpen(true);

            return;
          }

          await act({
            action: "close",
            duplicateOf: original,
            reason: "duplicate",
          });
          setOriginal(null);
        },
        title:
          original === null ? undefined : `Close as duplicate of #${original}`,
      }
    );
  }

  return (
    <div className="empty:hidden" ref={anchor}>
      <StatusButton options={options} />
      <Popover onOpenChange={setOpen} open={open}>
        <PopoverContent
          align="end"
          anchor={anchor}
          className="w-80 min-w-0 max-w-[calc(100vw-2rem)]"
          finalFocus={() => anchor.current?.querySelector("button") ?? true}
        >
          <IssuePicker
            number={number}
            onPick={(picked) => {
              setOriginal(picked);
              setOpen(false);
            }}
            selected={original}
          />
        </PopoverContent>
      </Popover>
    </div>
  );
}

function IssuePicker({
  number: own,
  onPick,
  selected,
}: {
  number: number;
  onPick: (number: number) => void;
  selected: number | null;
}) {
  const [search, setSearch] = useState("");

  const { items, message } = useCodeSuggestions(
    { mark: "#", query: search.trim().replace(/^#/, "") },
    true
  );

  return (
    <Command shouldFilter={false}>
      <CommandInput
        aria-label="Duplicate of"
        autoFocus
        onValueChange={setSearch}
        placeholder="Duplicate of"
        value={search}
      />
      <CommandList className="mt-2 px-1">
        <CommandEmpty>{message ?? "Nothing found"}</CommandEmpty>
        {items.map(({ icon, key, label, number }) =>
          number === undefined || number === own ? null : (
            <CommandItem
              data-checked={number === selected}
              key={key}
              onSelect={() => onPick(number)}
              value={key}
            >
              {icon}
              <span className="min-w-0 flex-1 truncate">{label}</span>
              <span className="shrink-0 text-muted-foreground tabular-nums">
                {key}
              </span>
            </CommandItem>
          )
        )}
      </CommandList>
    </Command>
  );
}

export function IssueFacts({ issue }: { issue: CodeIssueDetail }) {
  const rows: { label: string; value: string }[] = [];

  if (issue.milestone) {
    rows.push({ label: "Milestone", value: issue.milestone });
  }

  if (issue.type) {
    rows.push({ label: "Type", value: issue.type });
  }

  if (issue.subIssues.total > 0) {
    rows.push({
      label: "Sub-issues",
      value: `${issue.subIssues.completed} of ${issue.subIssues.total} done`,
    });
  }

  const { duplicateOf } = issue;

  if (rows.length === 0 && issue.pullRequests.length === 0 && !duplicateOf) {
    return null;
  }

  return (
    <dl className="space-y-4 text-sm">
      {duplicateOf ? (
        <div className="grid grid-cols-[6rem_minmax(0,1fr)] items-start gap-3">
          <dt className="leading-6 text-muted-foreground">Duplicate of</dt>
          <dd className="min-w-0 truncate leading-6">
            {duplicateOf.repository === issue.repository ? (
              <Link
                className="underline underline-offset-2"
                to={`${PAGE_PATHS.issues}/${duplicateOf.number}`}
              >
                #{duplicateOf.number} {duplicateOf.title}
              </Link>
            ) : (
              <GithubLink href={duplicateOf.url}>
                {duplicateOf.repository}#{duplicateOf.number}
              </GithubLink>
            )}
          </dd>
        </div>
      ) : null}
      {issue.pullRequests.length > 0 ? (
        <div className="grid grid-cols-[6rem_minmax(0,1fr)] items-start gap-3">
          <dt className="leading-6 text-muted-foreground">Development</dt>
          <dd className="min-w-0 space-y-1 leading-6">
            {issue.pullRequests.map((pullRequest) => (
              <PullRequestPill
                key={pullRequest.url}
                pullRequest={pullRequest}
                repository={issue.repository}
                size="md"
                titled
              />
            ))}
            {issue.pullRequestCount > issue.pullRequests.length ? (
              <p className="text-muted-foreground text-xs">
                {issue.pullRequestCount - issue.pullRequests.length} more on
                GitHub
              </p>
            ) : null}
          </dd>
        </div>
      ) : null}
      {rows.map(({ label, value }) => (
        <div
          className="grid grid-cols-[6rem_minmax(0,1fr)] items-start gap-3"
          key={label}
        >
          <dt className="leading-6 text-muted-foreground">{label}</dt>
          <dd className="min-w-0 leading-6">
            <span className="truncate">{value}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}
