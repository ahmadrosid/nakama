import type {
  CodePullRequest,
  CodePullRequestsResponse,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { buttonVariants } from "@nakama/ui/button-variants";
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
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestIcon,
  LinkSquare02Icon,
} from "hugeicons-react";
import { Link } from "react-router-dom";
import { formatSessionRelativeTime } from "@/lib/chat-history";
import { PAGE_PATHS } from "@/lib/navigation";
import { StartSessionButton } from "@/pages/CodePullRequestActions";
import type { View } from "@/pages/CodePullRequestsControls";

const TABS = [
  { icon: GitPullRequestIcon, label: "Open", state: "open" },
  { icon: GitMergeIcon, label: "Merged", state: "merged" },
  { icon: GitPullRequestClosedIcon, label: "Closed", state: "closed" },
] as const;

const CHECKS = {
  failing: {
    className: "bg-destructive/10 text-destructive",
    label: "Failing",
  },
  passing: {
    className: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
    label: "Passing",
  },
  pending: {
    className: "bg-muted text-muted-foreground",
    label: "Pending",
  },
  running: {
    className: "bg-amber-500/10 text-amber-600 dark:text-amber-400",
    label: "Running",
  },
} as const;

const REVIEWS = {
  approved: "Approved",
  awaiting: "Awaiting review",
  "changes-requested": "Changes requested",
} as const;

const SKELETON_ROWS = ["a", "b", "c", "d", "e", "f"] as const;

function ColumnHeaders() {
  return (
    <TableHeader className="text-xs uppercase tracking-wide">
      <TableRow>
        <TableHead className="font-medium">Pull request</TableHead>
        <TableHead className="w-28 font-medium">Checks</TableHead>
        <TableHead className="w-40 font-medium">Review</TableHead>
        <TableHead className="w-32 font-medium">Changes</TableHead>
        <TableHead className="w-32 font-medium">Updated</TableHead>
        <TableHead className="w-48 pr-4 pl-0">
          <span className="sr-only">Actions</span>
        </TableHead>
      </TableRow>
    </TableHeader>
  );
}

export function Loading() {
  return (
    <div className="shrink-0" role="status">
      <span className="sr-only">Loading pull requests…</span>
      <Table aria-hidden className="min-w-250 table-fixed">
        <ColumnHeaders />
        <TableBody>
          {SKELETON_ROWS.map((row) => (
            <TableRow key={row}>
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
                <div className="skeleton-shimmer h-5 w-16 rounded-full" />
              </TableCell>
              <TableCell className="align-top">
                <div className="skeleton-shimmer h-4 w-24 rounded" />
              </TableCell>
              <TableCell className="align-top">
                <div className="skeleton-shimmer h-4 w-16 rounded" />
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

export function Message({
  alert = false,
  busy = false,
  onRetry,
  text,
}: {
  alert?: boolean;
  busy?: boolean;
  onRetry?: () => void;
  text: string;
}) {
  return (
    <div className="flex flex-col items-center gap-3 px-4 py-16 text-center">
      <p
        className={cn(
          "text-sm",
          alert ? "text-destructive" : "text-muted-foreground"
        )}
        role={alert ? "alert" : undefined}
      >
        {text}
      </p>
      {onRetry ? (
        <Button
          disabled={busy}
          onClick={onRetry}
          size="sm"
          type="button"
          variant="outline"
        >
          Try again
        </Button>
      ) : null}
    </div>
  );
}

export function PullRequestList({
  awaitingFilter,
  loading,
  pullRequests,
  searching,
  state,
}: {
  awaitingFilter: boolean;
  loading: boolean;
  pullRequests: CodePullRequest[];
  searching: boolean;
  state: View["state"];
}) {
  if (pullRequests.length === 0) {
    return loading ? (
      <Loading />
    ) : (
      <Message
        text={
          searching ? "No matching pull requests" : `No ${state} pull requests`
        }
      />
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
          {pullRequests.map((pullRequest) => (
            <PullRequestRow
              awaitingFilter={awaitingFilter}
              key={pullRequest.number}
              pullRequest={pullRequest}
              state={state}
            />
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function reviewLabel(
  pullRequest: CodePullRequest,
  state: View["state"],
  awaitingFilter: boolean,
  draft: boolean
) {
  if (pullRequest.review !== "awaiting") {
    return REVIEWS[pullRequest.review];
  }

  if (draft) {
    return "Draft";
  }

  return state !== "open" && !awaitingFilter
    ? "—"
    : REVIEWS[pullRequest.review];
}

function ChecksBadge({ checks }: { checks: CodePullRequest["checks"] }) {
  if (!checks) {
    return "—";
  }

  const { className, label } = CHECKS[checks];

  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full px-2 py-0.5 font-medium text-xs",
        className
      )}
    >
      {label}
    </span>
  );
}

export function Changes({
  additions,
  deletions,
}: {
  additions: number;
  deletions: number;
}) {
  if (!(additions || deletions)) {
    return "—";
  }

  return (
    <span className="flex gap-2">
      {additions ? (
        <span className="text-emerald-600 dark:text-emerald-400">
          +{additions}
        </span>
      ) : null}
      {deletions ? (
        <span className="text-destructive">−{deletions}</span>
      ) : null}
    </span>
  );
}

export function StateTabs({
  counts,
  onChange,
  state,
}: {
  counts: CodePullRequestsResponse["counts"] | null;
  onChange: (state: View["state"]) => void;
  state: View["state"];
}) {
  return (
    <div aria-label="Pull request state" className="flex gap-1" role="tablist">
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

function PullRequestRow({
  awaitingFilter,
  pullRequest,
  state,
}: {
  awaitingFilter: boolean;
  pullRequest: CodePullRequest;
  state: View["state"];
}) {
  const { icon: Icon } = TABS.find((tab) => tab.state === state) ?? TABS[0];
  const draft = pullRequest.isDraft && state === "open";

  return (
    <TableRow className="relative">
      <TableCell className="align-top">
        <div className="flex gap-3">
          <Icon
            aria-hidden
            className={cn(
              "mt-0.5 size-4 shrink-0",
              draft || state === "closed"
                ? "text-muted-foreground"
                : "text-primary"
            )}
            strokeWidth={1.75}
          />
          <div className="min-w-0">
            <Link
              className="block truncate font-medium text-foreground outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
              title={pullRequest.title}
              to={`${PAGE_PATHS["pull-requests"]}/${pullRequest.number}`}
            >
              {pullRequest.title}
            </Link>
            <p className="truncate text-muted-foreground text-xs">
              #{pullRequest.number} · {pullRequest.branch} ·{" "}
              {pullRequest.author}
            </p>
          </div>
        </div>
      </TableCell>
      <TableCell className="align-top">
        <ChecksBadge checks={pullRequest.checks} />
      </TableCell>
      <TableCell className="align-top">
        {reviewLabel(pullRequest, state, awaitingFilter, draft)}
      </TableCell>
      <TableCell className="align-top text-muted-foreground tabular-nums">
        <Changes
          additions={pullRequest.additions}
          deletions={pullRequest.deletions}
        />
      </TableCell>
      <TableCell
        className="align-top text-muted-foreground tabular-nums"
        title={new Date(pullRequest.updatedAt).toLocaleString()}
      >
        {formatSessionRelativeTime(pullRequest.updatedAt)}
      </TableCell>
      <TableCell className="pr-4 pl-0 align-top">
        <div className="relative z-10 ml-auto flex w-fit items-center gap-1">
          <StartSessionButton />
          <a
            aria-label="Open on GitHub"
            className={buttonVariants({ size: "icon-sm", variant: "ghost" })}
            href={pullRequest.url}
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
