import type {
  CodePullRequestCheck,
  CodePullRequestDetail,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@nakama/ui/dropdown-menu";
import { cn } from "@nakama/ui/utils";
import { useMutation } from "@tanstack/react-query";
import {
  ArrowDown01Icon,
  ArrowRight01Icon,
  CancelCircleIcon,
  CheckmarkCircle02Icon,
  Loading03Icon,
  MinusSignCircleIcon,
  RefreshIcon,
} from "hugeicons-react";
import { formatError } from "@/lib/client";
import type { Act } from "@/pages/CodePullRequestActions";
import { Message } from "@/pages/CodePullRequestsList";

const RUNNING = "text-amber-600 motion-safe:animate-spin dark:text-amber-400";

export const CHECK_STATES = {
  cancelled: {
    className: "text-muted-foreground",
    icon: MinusSignCircleIcon,
    label: "Cancelled",
  },
  failure: {
    className: "text-destructive",
    icon: CancelCircleIcon,
    label: "Failed",
  },
  pending: {
    className: RUNNING,
    icon: Loading03Icon,
    label: "Pending",
  },
  running: {
    className: RUNNING,
    icon: Loading03Icon,
    label: "Running",
  },
  skipped: {
    className: "text-muted-foreground",
    icon: MinusSignCircleIcon,
    label: "Skipped",
  },
  success: {
    className: "text-emerald-600 dark:text-emerald-400",
    icon: CheckmarkCircle02Icon,
    label: "Passed",
  },
} as const;

const SUMMARY_ORDER = [
  "failure",
  "running",
  "pending",
  "cancelled",
  "success",
  "skipped",
] as const;

function runsOf(checks: CodePullRequestCheck[]) {
  return [
    ...new Set(checks.flatMap(({ runId }) => (runId === null ? [] : [runId]))),
  ];
}

export function finishedRuns(checks: CodePullRequestCheck[]) {
  const active = new Set(
    runsOf(
      checks.filter(({ state }) => state === "running" || state === "pending")
    )
  );

  const all = runsOf(checks).filter((runId) => !active.has(runId));

  const finished = new Set(all);

  const failed = runsOf(
    checks.filter(({ state }) => state === "failure" || state === "cancelled")
  ).filter((runId) => finished.has(runId));

  return { all, failed };
}

export function PullRequestChecks({
  act,
  busy,
  onRefresh,
  pullRequest,
}: {
  act: Act;
  busy: boolean;
  onRefresh: () => void;
  pullRequest: CodePullRequestDetail;
}) {
  const { can, checks, hiddenChecks, url } = pullRequest;

  // oxlint-disable-next-line react-doctor/query-mutation-missing-invalidation -- act() reloads the pull request after every write.
  const rerun = useMutation({
    mutationFn: ({
      runs,
      scope,
    }: {
      runs: number[];
      scope: "all" | "failed";
    }) =>
      act(...runs.map((runId) => ({ action: "rerun" as const, runId, scope }))),
  });

  if (checks.length === 0) {
    return <Message text="No checks" />;
  }

  const sorted = checks.toSorted(
    (a, b) => SUMMARY_ORDER.indexOf(a.state) - SUMMARY_ORDER.indexOf(b.state)
  );

  const summary = SUMMARY_ORDER.flatMap((state) => {
    const count = checks.filter((check) => check.state === state).length;

    return count > 0
      ? [`${count} ${CHECK_STATES[state].label.toLowerCase()}`]
      : [];
  }).join(", ");

  const { all, failed } = finishedRuns(checks);
  const { className, icon: Icon } = CHECK_STATES[sorted[0].state];

  return (
    <section className="overflow-hidden rounded-xl border bg-card">
      <header className="flex items-center gap-3 px-4 py-3">
        <Icon aria-hidden className={cn("size-4.5 shrink-0", className)} />
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold text-sm">Checks</h2>
          <p className="text-muted-foreground text-xs">{summary}</p>
        </div>
        <Button
          aria-label="Refresh checks"
          disabled={busy}
          onClick={onRefresh}
          size="icon-sm"
          type="button"
          variant="ghost"
        >
          <RefreshIcon aria-hidden />
        </Button>
        {can.rerun && all.length > 0 ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  disabled={rerun.isPending}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  Rerun
                  <ArrowDown01Icon aria-hidden />
                </Button>
              }
            />
            <DropdownMenuContent align="end" className="w-40">
              <DropdownMenuItem
                disabled={failed.length === 0}
                onClick={() => rerun.mutate({ runs: failed, scope: "failed" })}
              >
                Failed jobs
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => rerun.mutate({ runs: all, scope: "all" })}
              >
                All jobs
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </header>
      {rerun.isError ? (
        <p className="border-t px-4 py-2 text-destructive text-sm" role="alert">
          {formatError(rerun.error)}
        </p>
      ) : null}
      <ul className="divide-y border-t">
        {sorted.map((check) => (
          <li key={check.id}>
            <CheckRow check={check} />
          </li>
        ))}
        {hiddenChecks > 0 ? (
          <li>
            <a
              className="block px-4 py-2.5 text-muted-foreground text-sm hover:bg-muted"
              href={`${url}/checks`}
              rel="noopener noreferrer"
              target="_blank"
            >
              {hiddenChecks} more on GitHub
            </a>
          </li>
        ) : null}
      </ul>
    </section>
  );
}

function CheckRow({ check }: { check: CodePullRequestCheck }) {
  const { className, icon: Icon, label } = CHECK_STATES[check.state];
  const name = check.group ? `${check.group} / ${check.name}` : check.name;

  const content = (
    <>
      <Icon aria-hidden className={cn("size-4.5 shrink-0", className)} />
      <span className="min-w-0 flex-1 truncate" title={name}>
        {name}
      </span>
      <span className="shrink-0 text-muted-foreground text-xs">{label}</span>
    </>
  );

  return check.url ? (
    <a
      className="flex items-center gap-3 px-4 py-2.5 text-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      href={check.url}
      rel="noopener noreferrer"
      target="_blank"
    >
      {content}
      <ArrowRight01Icon
        aria-hidden
        className="size-4 shrink-0 text-muted-foreground"
      />
    </a>
  ) : (
    <div className="flex items-center gap-3 px-4 py-2.5 text-sm">{content}</div>
  );
}
