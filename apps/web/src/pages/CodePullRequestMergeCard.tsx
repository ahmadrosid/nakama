import type {
  CodePullRequestCheck,
  CodePullRequestDetail,
  CodePullRequestUpdateMethod,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@nakama/ui/dropdown-menu";
import { Spinner } from "@nakama/ui/spinner";
import { cn } from "@nakama/ui/utils";
import { useMutation } from "@tanstack/react-query";
import { ArrowDown01Icon, CircleIcon, Tick02Icon } from "hugeicons-react";
import { useId, useState } from "react";
import { formatError } from "@/lib/client";
import type { Act, OpenAction } from "@/pages/CodePullRequestActions";
import {
  CHECK_STATES,
  finishedRuns,
  MERGE_LABELS,
  plural,
  readMergeMethod,
  UPDATE_METHODS,
} from "@/pages/code-pull-request.shared";

const MAX_FAILED_ROWS = 3;

type State = CodePullRequestCheck["state"] | "waiting";

const WAITING = { className: "text-muted-foreground", icon: CircleIcon };

interface Line {
  key: string;
  runs?: number[];
  state: State;
  text: string;
}

interface Verdict {
  ready?: boolean;
  state: State;
  text: string;
}

function countChecks(
  { checks, hiddenCheckStates }: CodePullRequestDetail,
  ...states: State[]
) {
  return states.reduce(
    (total, state) =>
      total +
      (state === "waiting" ? 0 : (hiddenCheckStates[state] ?? 0)) +
      checks.filter((check) => check.state === state).length,
    0
  );
}

export function verdict(pullRequest: CodePullRequestDetail): Verdict {
  const { base, isDraft, mergeStatus, reviewers } = pullRequest;

  if (isDraft) {
    return { state: "skipped", text: "Still a draft" };
  }

  if (mergeStatus === "conflicts") {
    return { state: "failure", text: `Conflicts with ${base}` };
  }

  if (mergeStatus === "unknown") {
    return { state: "waiting", text: "Checking merge status" };
  }

  const failed = countChecks(pullRequest, "failure");

  if (failed > 0) {
    return {
      state: "failure",
      text: `${plural(failed, "check")} failed`,
    };
  }

  if (reviewers.some(({ state }) => state === "changes-requested")) {
    return { state: "failure", text: "Changes requested" };
  }

  if (countChecks(pullRequest, "running", "pending") > 0) {
    return { state: "running", text: "Checks are running" };
  }

  if (mergeStatus === "blocked") {
    return { state: "failure", text: "Merge is blocked" };
  }

  if (mergeStatus === "behind") {
    return { state: "failure", text: `Behind ${base}` };
  }

  return mergeStatus === "unstable"
    ? { state: "cancelled", text: "Some checks did not pass" }
    : { ready: true, state: "success", text: "Ready to merge" };
}

function reviewLines({
  reviewers,
  reviewRequired,
}: CodePullRequestDetail): Line[] {
  const lines = reviewers.flatMap(({ kind, name, state }): Line[] => {
    if (state === "approved") {
      return [
        { key: `${kind}:${name}`, state: "success", text: `${name} approved` },
      ];
    }

    return state === "changes-requested"
      ? [
          {
            key: `${kind}:${name}`,
            state: "failure",
            text: `${name} requested changes`,
          },
        ]
      : [];
  });

  return lines.length > 0 || !reviewRequired
    ? lines
    : [{ key: "review", state: "waiting", text: "No approval yet" }];
}

function checkLines(pullRequest: CodePullRequestDetail): Line[] {
  const { checks } = pullRequest;
  const failed = checks.filter(({ state }) => state === "failure");
  const rerunnable = finishedRuns(checks).failed;
  const active = countChecks(pullRequest, "running", "pending");
  const passed = countChecks(pullRequest, "success");

  const hiddenFailed =
    countChecks(pullRequest, "failure") -
    Math.min(failed.length, MAX_FAILED_ROWS);

  return [
    ...failed.slice(0, MAX_FAILED_ROWS).map((check) => ({
      key: check.id,
      runs: rerunnable.filter((runId) => runId === check.runId),
      state: check.state,
      text: `${check.name} failed`,
    })),
    ...(hiddenFailed > 0
      ? [
          {
            key: "failed",
            state: "failure" as const,
            text:
              failed.length > 0
                ? `${hiddenFailed} more failed`
                : `${plural(hiddenFailed, "check")} failed`,
          },
        ]
      : []),
    ...(active > 0
      ? [
          {
            key: "active",
            state: "running" as const,
            text: `${plural(active, "check")} running`,
          },
        ]
      : []),
    ...(passed > 0
      ? [
          {
            key: "passed",
            state: "success" as const,
            text: `${plural(passed, "check")} passed`,
          },
        ]
      : []),
  ];
}

function branchLine({ base, mergeStatus }: CodePullRequestDetail): Line {
  const key = "branch";

  switch (mergeStatus) {
    case "conflicts":
      return { key, state: "failure", text: "Has conflicts" };
    case "unknown":
      return { key, state: "waiting", text: "Checking for conflicts" };
    case "behind":
      return { key, state: "failure", text: `Needs the latest ${base}` };
    case "blocked":
      return { key, state: "failure", text: "Branch rules are not met" };
    default:
      return { key, state: "success", text: "No conflicts" };
  }
}

export function StateIcon({ state }: { state: State }) {
  const { className, icon: Icon } =
    state === "waiting" ? WAITING : CHECK_STATES[state];

  return <Icon aria-hidden className={cn("size-4.5 shrink-0", className)} />;
}

export function MergeCard({
  act,
  pullRequest,
}: {
  act: Act;
  pullRequest: CodePullRequestDetail;
}) {
  const { ready = false, state, text } = verdict(pullRequest);

  return pullRequest.state === "open" ? (
    <MergeAccordion
      act={act}
      key={ready ? "ready" : "attention"}
      pullRequest={pullRequest}
      ready={ready}
      state={state}
      text={text}
    />
  ) : null;
}

function MergeAccordion({
  act,
  pullRequest,
  ready,
  state,
  text,
}: {
  act: Act;
  pullRequest: CodePullRequestDetail;
  ready: boolean;
  state: State;
  text: string;
}) {
  const [toggled, setToggled] = useState<boolean | null>(null);

  const open = toggled ?? !ready;
  const listId = useId();

  // oxlint-disable-next-line react-doctor/query-mutation-missing-invalidation -- act() reloads the pull request after every write.
  const rerun = useMutation({
    mutationFn: (runs: number[]) =>
      act(
        ...runs.map((runId) => ({
          action: "rerun" as const,
          runId,
          scope: "failed" as const,
        }))
      ),
  });

  const lines = [
    ...reviewLines(pullRequest),
    ...checkLines(pullRequest),
    branchLine(pullRequest),
  ];

  return (
    <section
      aria-label="Merge"
      className="divide-y overflow-hidden rounded-xl border bg-card text-sm"
    >
      <button
        aria-controls={listId}
        aria-expanded={open}
        className="flex w-full items-center gap-2.5 px-4 py-3 text-left font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        onClick={() => setToggled(!open)}
        type="button"
      >
        <StateIcon state={state} />
        <span className="min-w-0 flex-1 truncate">{text}</span>
        <ArrowDown01Icon
          aria-hidden
          className={cn(
            "size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none",
            open && "rotate-180"
          )}
        />
      </button>
      <ul className="divide-y" hidden={!open} id={listId}>
        {lines.map((line) => (
          <li
            className="flex min-h-10 items-center gap-2.5 px-4 py-1.5"
            key={line.key}
          >
            <StateIcon state={line.state} />
            <span className="min-w-0 flex-1 truncate" title={line.text}>
              {line.text}
            </span>
            {pullRequest.can.rerun && line.runs && line.runs.length > 0 ? (
              <Button
                disabled={rerun.isPending}
                onClick={() => rerun.mutate(line.runs ?? [])}
                size="sm"
                type="button"
                variant="outline"
              >
                Rerun
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {rerun.isError ? (
        <p className="px-4 py-2 text-destructive" role="alert">
          {formatError(rerun.error)}
        </p>
      ) : null}
    </section>
  );
}

/** Update branch, and the merge button or Ready for review on a draft. They sit beside the title. */
export function MergeAction({
  act,
  onOpen,
  pullRequest,
}: {
  act: Act;
  onOpen: (action: OpenAction) => void;
  pullRequest: CodePullRequestDetail;
}) {
  const { can, headSha, isDraft, mergeStatus } = pullRequest;
  const canUpdate = can.updateBranch && mergeStatus === "behind";

  if (pullRequest.state !== "open") {
    return null;
  }

  if (isDraft && can.draft) {
    return (
      <Button onClick={() => onOpen({ kind: "ready" })} type="button">
        Ready for review
      </Button>
    );
  }

  return canUpdate || can.merge ? (
    <div className="flex flex-wrap gap-2">
      {canUpdate ? <UpdateButton act={act} headSha={headSha} /> : null}
      {can.merge ? (
        <MergeButton onOpen={onOpen} pullRequest={pullRequest} />
      ) : null}
    </div>
  ) : null;
}

function MergeButton({
  onOpen,
  pullRequest,
}: {
  onOpen: (action: OpenAction) => void;
  pullRequest: CodePullRequestDetail;
}) {
  const { can, headSha, isDraft, mergeMethods, mergeStatus } = pullRequest;
  const [picked, setPicked] = useState(() => readMergeMethod(pullRequest));
  const allowed = mergeStatus === "clean" || mergeStatus === "unstable";

  const outline =
    mergeStatus === "behind"
      ? can.updateBranch
      : allowed && !verdict(pullRequest).ready;

  const method =
    picked && mergeMethods.includes(picked) ? picked : mergeMethods[0];

  return method ? (
    <SplitButton
      disabled={isDraft || !allowed}
      label={method === "merge" ? "Merge pull request" : MERGE_LABELS[method]}
      menuClassName="w-56"
      menuLabel="Merge method"
      onClick={() => onOpen({ headSha, kind: "merge", method })}
      onPick={setPicked}
      options={mergeMethods.map((value) => ({
        label: MERGE_LABELS[value],
        value,
      }))}
      value={method}
      variant={outline ? "outline" : "default"}
    />
  ) : null;
}

function UpdateButton({ act, headSha }: { act: Act; headSha: string }) {
  const [method, setMethod] = useState<CodePullRequestUpdateMethod>("merge");

  // oxlint-disable-next-line react-doctor/query-mutation-missing-invalidation -- act() reloads the pull request after every write.
  const update = useMutation({
    mutationFn: () => act({ action: "update-branch", headSha, method }),
  });

  return (
    <>
      <SplitButton
        busy={update.isPending}
        disabled={update.isPending}
        label="Update branch"
        menuClassName="w-72"
        menuLabel="Update method"
        onClick={() => update.mutate()}
        onPick={setMethod}
        options={UPDATE_METHODS}
        value={method}
        variant="default"
      />
      {update.isError ? (
        <p
          className="order-last w-0 min-w-full text-destructive text-sm"
          role="alert"
        >
          {formatError(update.error)}
        </p>
      ) : null}
    </>
  );
}

function SplitButton<Value extends string>({
  busy = false,
  disabled,
  label,
  menuClassName,
  menuLabel,
  onClick,
  onPick,
  options,
  value,
  variant,
}: {
  busy?: boolean;
  disabled: boolean;
  label: string;
  menuClassName: string;
  menuLabel: string;
  onClick: () => void;
  onPick: (value: Value) => void;
  options: { description?: string; label: string; value: Value }[];
  value: Value;
  variant: "default" | "outline";
}) {
  return (
    <div className="flex shrink-0">
      <Button
        className={cn(
          "bg-clip-border",
          options.length > 1 &&
            "rounded-r-none active:not-aria-[haspopup]:scale-100",
          options.length > 1 && variant === "default" && "border-r-0"
        )}
        disabled={disabled}
        onClick={onClick}
        type="button"
        variant={variant}
      >
        {busy ? <Spinner className="size-4" /> : null}
        {label}
      </Button>
      {options.length > 1 ? (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                aria-label={menuLabel}
                className={cn(
                  "rounded-l-none bg-clip-border px-2",
                  variant === "default"
                    ? "border-l-primary-foreground/25"
                    : "border-l-0"
                )}
                disabled={disabled}
                type="button"
                variant={variant}
              >
                <ArrowDown01Icon aria-hidden />
              </Button>
            }
          />
          <DropdownMenuContent align="end" className={menuClassName}>
            {options.map((option) => (
              <DropdownMenuItem
                className={cn(option.description && "items-start")}
                key={option.value}
                onClick={() => onPick(option.value)}
              >
                <Tick02Icon
                  aria-hidden
                  className={cn(
                    option.description && "mt-0.5",
                    option.value !== value && "invisible"
                  )}
                />
                <span className="min-w-0">
                  {option.label}
                  {option.description ? (
                    <span className="block text-muted-foreground text-xs">
                      {option.description}
                    </span>
                  ) : null}
                </span>
                {option.value === value ? (
                  <span className="sr-only">Selected</span>
                ) : null}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  );
}
