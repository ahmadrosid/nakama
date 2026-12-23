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
import { formatSessionRelativeTime } from "@/lib/chat-history";
import { PAGE_PATHS } from "@/lib/navigation";
import { Avatar, PullRequestPill } from "@/pages/CodeGithubParts";
import type { IssueView } from "@/pages/CodeIssuesPage";
import { StartSessionButton } from "@/pages/CodePullRequestActions";
import {
  applyToggles,
  PickerList,
  useToggles,
} from "@/pages/CodePullRequestSidePanel";
import { Message } from "@/pages/CodePullRequestsList";

const LABELS_SHOWN = 3;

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
    <TableHeader className="text-xs uppercase tracking-wide">
      <TableRow>
        <TableHead className="w-20 font-medium">#</TableHead>
        <TableHead className="font-medium">Issue</TableHead>
        <TableHead className="w-28 font-medium">Assignees</TableHead>
        <TableHead className="w-28 font-medium">Comments</TableHead>
        <TableHead className="w-32 font-medium">Updated</TableHead>
        <TableHead className="w-48 pr-4 pl-0">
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
      <Table aria-hidden className="min-w-250 table-fixed">
        <ColumnHeaders />
        <TableBody>
          {SKELETON_ROWS.map((row) => (
            <TableRow key={row}>
              <TableCell className="align-top">
                <div className="skeleton-shimmer h-4 w-8 rounded" />
              </TableCell>
              <TableCell className="align-top">
                <div className="flex gap-3">
                  <div className="skeleton-shimmer mt-0.5 size-4 shrink-0 rounded" />
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="skeleton-shimmer h-4 w-2/3 rounded" />
                    <div className="skeleton-shimmer h-3 w-1/2 rounded" />
                  </div>
                </div>
              </TableCell>
              <TableCell className="align-top">
                <div className="skeleton-shimmer size-6 rounded-full" />
              </TableCell>
              <TableCell className="align-top">
                <div className="skeleton-shimmer h-4 w-6 rounded" />
              </TableCell>
              <TableCell className="align-top">
                <div className="skeleton-shimmer h-4 w-16 rounded" />
              </TableCell>
              <TableCell className="pr-4 pl-0 align-top">
                <div className="skeleton-shimmer ml-auto h-7 w-40 rounded-lg" />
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
  state,
}: {
  canTriage: boolean;
  issues: CodeIssue[];
  loading: boolean;
  onToggleAssignee: ToggleAssignee;
  path: string;
  repository: string | null;
  searching: boolean;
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
      <Table className="min-w-250 table-fixed">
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
}: {
  canTriage: boolean;
  issue: CodeIssue;
  onToggleAssignee: ToggleAssignee;
  path: string;
  repository: string | null;
}) {
  const Icon = issue.state === "open" ? RecordIcon : CheckmarkCircle02Icon;
  const hidden = Math.max(0, issue.labelCount - LABELS_SHOWN);
  const hiddenPulls = issue.linkedPullRequests - issue.pullRequests.length;

  return (
    <TableRow className="relative">
      <TableCell className="align-top text-muted-foreground tabular-nums">
        #{issue.number}
      </TableCell>
      <TableCell className="align-top">
        <div className="flex gap-3">
          <Icon
            aria-hidden
            className={cn(
              "mt-0.5 size-4 shrink-0",
              issue.state === "closed"
                ? "text-muted-foreground"
                : "text-primary"
            )}
            strokeWidth={1.75}
          />
          <div className="min-w-0">
            <Link
              className="block truncate font-medium text-foreground outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
              title={issue.title}
              to={`${PAGE_PATHS.issues}/${issue.number}`}
            >
              {issue.title}
            </Link>
            <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-1.5 text-muted-foreground text-xs">
              <span className="truncate">{issue.author}</span>
              {issue.pullRequests.map((pullRequest) => (
                <PullRequestPill
                  key={`${pullRequest.repository}#${pullRequest.number}`}
                  pullRequest={pullRequest}
                  repository={repository}
                />
              ))}
              {hiddenPulls > 0 ? (
                <span className="tabular-nums">+{hiddenPulls}</span>
              ) : null}
              {issue.labels.slice(0, LABELS_SHOWN).map(({ color, name }) => (
                <LabelChip color={color} key={name} name={name} />
              ))}
              {hidden > 0 ? (
                <span className="rounded-full border px-1.5 py-0.5 tabular-nums">
                  +{hidden}
                </span>
              ) : null}
            </div>
          </div>
        </div>
      </TableCell>
      <TableCell className="align-top">
        <IssueAssignees
          canTriage={canTriage}
          issue={issue}
          onToggle={onToggleAssignee}
          path={path}
        />
      </TableCell>
      <TableCell className="align-top text-muted-foreground tabular-nums">
        <span className="inline-flex items-center gap-1">
          <Comment01Icon aria-hidden className="size-3.5" />
          {issue.comments}
        </span>
      </TableCell>
      <TableCell
        className="align-top text-muted-foreground tabular-nums"
        title={new Date(issue.updatedAt).toLocaleString()}
      >
        {formatSessionRelativeTime(issue.updatedAt)}
      </TableCell>
      <TableCell className="pr-4 pl-0 align-top">
        <div className="relative z-10 ml-auto flex w-fit items-center gap-1">
          <StartSessionButton />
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
            className="relative z-10 -ml-1.5 border-border border-dashed px-1.5"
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
