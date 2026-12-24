import type { CodeIssue } from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { buttonVariants } from "@nakama/ui/button-variants";
import { Popover, PopoverContent, PopoverTrigger } from "@nakama/ui/popover";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@nakama/ui/table";
import { cn } from "@nakama/ui/utils";
import {
  CheckmarkCircle02Icon,
  Comment01Icon,
  LinkSquare02Icon,
  PlusSignIcon,
  RecordIcon,
} from "hugeicons-react";
import { Link } from "react-router-dom";
import { PAGE_PATHS } from "@/lib/navigation";
import { Avatar, PullRequestPill } from "@/pages/CodeGithubParts";
import type { IssueView } from "@/pages/CodeIssuesPage";
import { StartSessionButton } from "@/pages/CodePullRequestActions";
import { PickerList, useToggles } from "@/pages/CodePullRequestSidePanel";
import { Message, type Slow, SlowField } from "@/pages/CodePullRequestsList";
import { applyToggles } from "@/pages/code-issue.shared";
import { updatedLabel } from "@/pages/code-pull-request.shared";

const LABELS_SHOWN = 2;

const ASSIGNEES_SHOWN = 3;

const SKELETON_ROWS = ["a", "b", "c", "d", "e", "f"] as const;

type ToggleAssignee = (
  number: number,
  name: string,
  on: boolean
) => Promise<void>;

export function LabelChip({ color, name }: { color: string; name: string }) {
  return (
    <span className="inline-flex max-w-full items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs">
      <span
        aria-hidden
        className="size-2 shrink-0 rounded-full"
        style={{ backgroundColor: `#${color}` }}
      />
      <span className="truncate">{name}</span>
    </span>
  );
}

function ColumnHeaders() {
  return (
    <TableHeader className="text-2xs uppercase tracking-wide">
      <TableRow>
        <TableHead className="py-2 font-medium">Issue</TableHead>
        <TableHead className="w-28 py-2 pl-0 font-medium">Assignees</TableHead>
        <TableHead className="w-24 py-2 pl-0 font-medium">Comments</TableHead>
        <TableHead className="w-22 py-2 pl-0 font-medium">Updated</TableHead>
        <TableHead className="w-19 py-2 pl-0">
          <span className="sr-only">Actions</span>
        </TableHead>
      </TableRow>
    </TableHeader>
  );
}

export function ListLoading() {
  return (
    <div className="shrink-0" role="status">
      <span className="sr-only">Loading issues…</span>
      <Table aria-hidden className="min-w-200 table-fixed">
        <ColumnHeaders />
        <TableBody>
          {SKELETON_ROWS.map((row) => (
            <TableRow key={row}>
              <TableCell className="py-2">
                <div className="flex items-center gap-2">
                  <div className="skeleton-shimmer size-4 shrink-0 rounded" />
                  <div className="skeleton-shimmer h-4 w-2/3 rounded" />
                </div>
              </TableCell>
              <TableCell className="py-2 pl-0">
                <div className="skeleton-shimmer size-6 rounded-full" />
              </TableCell>
              <TableCell className="py-2 pl-0">
                <div className="skeleton-shimmer h-4 w-6 rounded" />
              </TableCell>
              <TableCell className="py-2 pl-0">
                <div className="skeleton-shimmer h-4 w-14 rounded" />
              </TableCell>
              <TableCell className="py-2 pl-0">
                <div className="skeleton-shimmer ml-auto h-7 w-15 rounded-lg" />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export function IssueList({
  canTriage,
  issues,
  loading,
  onToggleAssignee,
  path,
  repository,
  searching,
  slow,
  state,
}: {
  canTriage: boolean;
  issues: CodeIssue[];
  loading: boolean;
  onToggleAssignee: ToggleAssignee;
  path: string;
  repository: string | null;
  searching: boolean;
  slow: Slow;
  state: IssueView["state"];
}) {
  if (issues.length === 0) {
    return loading ? (
      <ListLoading />
    ) : (
      <Message text={searching ? "No matching issues" : `No ${state} issues`} />
    );
  }

  return (
    <div
      aria-busy={loading}
      className={cn("shrink-0 transition-opacity", loading && "opacity-50")}
    >
      <Table className="min-w-200 table-fixed">
        <ColumnHeaders />
        <TableBody>
          {issues.map((issue) => (
            <IssueRow
              canTriage={canTriage}
              issue={issue}
              key={issue.number}
              onToggleAssignee={onToggleAssignee}
              path={path}
              repository={repository}
              slow={slow}
            />
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function IssueRow({
  canTriage,
  issue,
  onToggleAssignee,
  path,
  repository,
  slow,
}: {
  canTriage: boolean;
  issue: CodeIssue;
  onToggleAssignee: ToggleAssignee;
  path: string;
  repository: string | null;
  slow: Slow;
}) {
  const Icon = issue.state === "open" ? RecordIcon : CheckmarkCircle02Icon;
  const hidden = Math.max(0, issue.labelCount - LABELS_SHOWN);
  const pullRequests = issue.pullRequests.slice(0, 1);
  const hiddenPulls = issue.linkedPullRequests - pullRequests.length;

  return (
    <TableRow className="relative">
      <TableCell className="py-2">
        <div className="flex items-center gap-2">
          <Icon
            aria-hidden
            className={cn(
              "size-4 shrink-0",
              issue.state === "closed"
                ? "text-muted-foreground"
                : "text-emerald-600 dark:text-emerald-400"
            )}
            strokeWidth={1.75}
          />
          <Link
            className="block min-w-32 shrink-[999] truncate font-medium text-foreground outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
            title={issue.title}
            to={`${PAGE_PATHS.issues}/${issue.number}`}
          >
            {issue.title}
          </Link>
          <div className="ml-auto flex min-w-0 items-center gap-1.5 text-muted-foreground text-xs">
            {issue.labels.slice(0, LABELS_SHOWN).map(({ color, name }) => (
              <span
                className="inline-flex min-w-0 max-w-28"
                key={name}
                title={name}
              >
                <LabelChip color={color} name={name} />
              </span>
            ))}
            {hidden > 0 ? (
              <span className="rounded-full border px-1.5 py-0.5 tabular-nums">
                +{hidden}
              </span>
            ) : null}
            {pullRequests.map((pullRequest) => (
              <span
                className="inline-flex min-w-0 max-w-40"
                key={`${pullRequest.repository}#${pullRequest.number}`}
              >
                <PullRequestPill
                  pullRequest={pullRequest}
                  repository={repository}
                />
              </span>
            ))}
            {hiddenPulls > 0 ? (
              <span className="tabular-nums">+{hiddenPulls}</span>
            ) : null}
          </div>
        </div>
      </TableCell>
      <TableCell className="py-2 pl-0">
        <IssueAssignees
          canTriage={canTriage}
          issue={issue}
          onToggle={onToggleAssignee}
          path={path}
        />
      </TableCell>
      <TableCell className="py-2 pl-0 text-muted-foreground tabular-nums">
        <SlowField className="h-4 w-6" slow={slow}>
          <span className="inline-flex items-center gap-1">
            <Comment01Icon aria-hidden className="size-3.5" />
            {issue.comments}
          </span>
        </SlowField>
      </TableCell>
      <TableCell
        className="py-2 pl-0 text-muted-foreground tabular-nums"
        title={new Date(issue.updatedAt).toLocaleString()}
      >
        {updatedLabel(issue.updatedAt)}
      </TableCell>
      <TableCell className="py-2 pl-0">
        <div className="relative z-10 ml-auto flex w-fit items-center gap-1">
          <StartSessionButton compact />
          <a
            aria-label="Open on GitHub"
            className={buttonVariants({ size: "icon-sm", variant: "ghost" })}
            href={issue.url}
            rel="noopener noreferrer"
            target="_blank"
            title="Open on GitHub"
          >
            <LinkSquare02Icon aria-hidden className="size-4" />
          </a>
        </div>
      </TableCell>
    </TableRow>
  );
}

function IssueAssignees({
  canTriage,
  issue,
  onToggle,
  path,
}: {
  canTriage: boolean;
  issue: CodeIssue;
  onToggle: ToggleAssignee;
  path: string;
}) {
  const { toggle, toggles } = useToggles(
    `${path}#${issue.number}`,
    ({ name, on }) => onToggle(issue.number, name, on)
  );

  const assignees = applyToggles(issue.assignees, toggles, "assignee");
  const hidden = assignees.length - ASSIGNEES_SHOWN;

  const avatars = (
    <span className="flex items-center -space-x-1">
      {assignees.slice(0, ASSIGNEES_SHOWN).map((name) => (
        <span
          className="inline-flex rounded-full ring-1 ring-background"
          key={name}
          title={name}
        >
          <Avatar name={name} />
          <span className="sr-only">{name}</span>
        </span>
      ))}
      {hidden > 0 ? (
        <span className="pl-2 text-muted-foreground text-xs tabular-nums">
          +{hidden}
        </span>
      ) : null}
    </span>
  );

  if (!canTriage) {
    return avatars;
  }

  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            aria-label={`Edit assignees of #${issue.number}`}
            className="relative z-10 border-border border-dashed px-1.5"
            size="sm"
            type="button"
            variant="ghost"
          >
            {assignees.length > 0 ? avatars : null}
            <PlusSignIcon aria-hidden className="text-muted-foreground" />
          </Button>
        }
      />
      <PopoverContent align="start" className="w-64 min-w-64">
        <PickerList
          field="assignee"
          onToggle={toggle}
          path={path}
          selected={assignees}
        />
      </PopoverContent>
    </Popover>
  );
}
