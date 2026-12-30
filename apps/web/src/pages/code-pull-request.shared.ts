import type {
  CodePullRequest,
  CodePullRequestCheck,
  CodePullRequestDetail,
  CodePullRequestMergeMethod,
  CodePullRequestsResponse,
  CodePullRequestUpdateMethod,
  ListCodePullRequestsParams,
} from "@nakama/core/contract";
import {
  type QueryClient,
  type QueryKey,
  type UseQueryResult,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  CancelCircleIcon,
  CheckmarkCircle02Icon,
  Loading03Icon,
  MinusSignCircleIcon,
} from "hugeicons-react";
import type { KeyboardEvent } from "react";
import { createContext, useState } from "react";
import { formatSessionRelativeTime } from "@/lib/chat-history";
import { client } from "@/lib/client";
import { isMacPlatform, isPrimaryKey } from "@/lib/code-mode";
import { type DescriptionKind, descriptionFilename } from "@/lib/pasted-text";
import { queryClient } from "@/lib/query-client";
import { queryKeys } from "@/lib/query-keys";

export const MERGE_LABELS: Record<CodePullRequestMergeMethod, string> = {
  merge: "Create a merge commit",
  rebase: "Rebase and merge",
  squash: "Squash and merge",
};

export const UPDATE_METHODS: {
  description: string;
  label: string;
  value: CodePullRequestUpdateMethod;
}[] = [
  {
    description: "The merge commit will be associated with your account.",
    label: "Update with merge commit",
    value: "merge",
  },
  {
    description:
      "This pull request will be rebased on top of the latest changes and then force pushed.",
    label: "Update with rebase",
    value: "rebase",
  },
];

function mergeMethodKey(repository: string) {
  return `nakama-merge-method:${repository}`;
}

export function readMergeMethod({
  mergeMethods,
  repository,
}: CodePullRequestDetail) {
  try {
    const saved = localStorage.getItem(mergeMethodKey(repository));

    return mergeMethods.find((method) => method === saved) ?? mergeMethods[0];
  } catch {
    return mergeMethods[0];
  }
}

export function saveMergeMethod(
  repository: string,
  method: CodePullRequestMergeMethod
) {
  try {
    localStorage.setItem(mergeMethodKey(repository), method);
  } catch {}
}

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

const MERGE_STATUS_POLL_MS = 3000;

const MERGE_STATUS_TRIES = 5;

const CHECKS_POLL_MS = 30_000;

export function pollInterval(
  pullRequest: CodePullRequestDetail | null | undefined,
  updates: number
) {
  if (pullRequest?.state !== "open") {
    return false;
  }

  if (
    pullRequest.mergeStatus === "unknown" &&
    updates % MERGE_STATUS_TRIES !== 0
  ) {
    return MERGE_STATUS_POLL_MS;
  }

  return pullRequest.checks.some(
    ({ state }) => state === "running" || state === "pending"
  )
    ? CHECKS_POLL_MS
    : false;
}

export function plural(count: number, text: string) {
  return `${count} ${text}${count === 1 ? "" : "s"}`;
}

export type CheckState = CodePullRequestCheck["state"] | "waiting";

interface Verdict {
  ready?: boolean;
  state: CheckState;
  text: string;
}

export function countChecks(
  { checks, hiddenCheckStates }: CodePullRequestDetail,
  ...states: CheckState[]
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

export function requireReady(
  queryKey: readonly unknown[],
  status: string,
  failure: string
) {
  if (status === "ready") {
    return;
  }

  void queryClient.invalidateQueries({ queryKey });

  throw new Error(failure);
}

/**
 * The newest list replies of this project that hold a value for `pick`. A list
 * that an action made old is left out.
 */
export function findInLists<Params extends { path: string }, Reply, Found>(
  cache: QueryClient,
  list: "codeIssues" | "codePullRequests",
  path: string,
  pick: (reply: Reply, params: Params) => Found | undefined
) {
  const lists = cache
    .getQueryCache()
    .findAll({ queryKey: [list] })
    .filter(({ state }) => state.data !== undefined && !state.isInvalidated)
    .sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt);

  for (const { queryKey, state } of lists) {
    // SAFETY: only the list pages write under this key, as [list, params].
    const params = queryKey[1] as Params;

    const found =
      // SAFETY: the list pages store the reply of the same list here.
      params.path === path ? pick(state.data as Reply, params) : undefined;

    if (found) {
      return found;
    }
  }
}

export const SCROLL_SEEK = {
  enter: (velocity: number) => Math.abs(velocity) > 3000,
  exit: (velocity: number) => Math.abs(velocity) < 200,
};

/** The fields that come after the rows. A failed read leaves them blank. */
export type Slow = "failed" | "loading" | "ready";

export function slowFields(failed: boolean): Slow {
  return failed ? "failed" : "loading";
}

// A light reply only fills the wait for the full one, so it is not kept long.
const LIGHT_KEEP_MS = 10_000;

/**
 * Shows a light reply, without the fields GitHub is slow to give, until the
 * full one arrives. Its key sits under the full one, so an action resets both.
 */
export function useLightFirst<T>(
  full: UseQueryResult<T>,
  queryKey: QueryKey,
  read: (signal: AbortSignal) => Promise<T>
) {
  const waiting = full.data === undefined || full.isPlaceholderData;

  // A failure here needs no message: the full read reports its own.
  const light = useQuery({
    enabled: waiting && !full.isError,
    gcTime: LIGHT_KEEP_MS,
    queryFn: ({ signal }) => read(signal),
    queryKey: [...queryKey, "light"],
    retry: false,
    staleTime: LIGHT_KEEP_MS,
  });

  const early = waiting ? light.data : undefined;

  return {
    data: early ?? full.data,
    isLight: early !== undefined,
    isPlaceholderData: full.isPlaceholderData && early === undefined,
  };
}

export type ListedPullRequest = Pick<
  CodePullRequest,
  "author" | "isDraft" | "title"
> &
  Pick<CodePullRequestDetail, "state">;

/** What the list shows of this pull request, for the time its detail loads. */
export function useListedPullRequest(path: string, number: number) {
  const cache = useQueryClient();

  const [listed] = useState(() =>
    findInLists(
      cache,
      "codePullRequests",
      path,
      (
        reply: CodePullRequestsResponse,
        { state }: ListCodePullRequestsParams
      ): ListedPullRequest | undefined => {
        const row = reply.pullRequests.find((item) => item.number === number);

        return row && { ...row, state };
      }
    )
  );

  return listed;
}

/** The description as a file, so a long one does not fill the chat. */
export function descriptionFile(
  kind: DescriptionKind,
  { body, number }: { body: string; number: number }
) {
  return body.trim()
    ? { filename: descriptionFilename(kind, number), text: body }
    : null;
}

export function sendKeys() {
  return isMacPlatform() ? ["⌘", "Enter"] : ["Ctrl", "Enter"];
}

export function sendShortcut() {
  return isMacPlatform() ? "Meta+Enter" : "Control+Enter";
}

export function onFormKeys(onCancel?: () => void) {
  return (event: KeyboardEvent<HTMLElement>) => {
    if (
      event.nativeEvent.isComposing ||
      !(event.target instanceof Node) ||
      !event.currentTarget.contains(event.target)
    ) {
      return;
    }

    if (event.key === "Enter" && isPrimaryKey(event.nativeEvent)) {
      event.preventDefault();
      event.currentTarget.closest("form")?.requestSubmit();
    } else if (event.key === "Escape" && onCancel) {
      event.preventDefault();
      onCancel();
    }
  };
}

export const TITLE_MAX_LENGTH = 256;

export const BODY_MAX_LENGTH = 65_536;

export function preventTitleSubmit(event: KeyboardEvent<HTMLElement>) {
  if (event.key === "Enter" && !event.nativeEvent.isComposing) {
    event.preventDefault();
  }
}

export const RepositoryContext = createContext<string | null>(null);

export const PreviewContext = createContext(false);

export function useEmojis(enabled = true) {
  return useQuery({
    enabled,
    queryFn: ({ signal }) => client.listCodeEmojis(signal),
    queryKey: queryKeys.codeEmojis,
    staleTime: (query) =>
      query.state.data?.status === "ready" ? Number.POSITIVE_INFINITY : 0,
  });
}

/** From here on `formatSessionRelativeTime` gives a date and time, too long for the column. */
const DATE_AFTER_MS = 6.5 * 24 * 60 * 60 * 1000;

export function updatedLabel(value: string) {
  const date = new Date(value);

  return Date.now() - date.getTime() < DATE_AFTER_MS
    ? formatSessionRelativeTime(value)
    : date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}
