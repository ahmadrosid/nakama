import type {
  CodePullRequestCheck,
  CodePullRequestDetail,
  CodePullRequestMergeMethod,
} from "@nakama/core/contract";
import { useQuery } from "@tanstack/react-query";
import {
  CancelCircleIcon,
  CheckmarkCircle02Icon,
  Loading03Icon,
  MinusSignCircleIcon,
} from "hugeicons-react";
import type { KeyboardEvent } from "react";
import { createContext } from "react";
import { formatSessionRelativeTime } from "@/lib/chat-history";
import { client } from "@/lib/client";
import { isMacPlatform, isPrimaryKey } from "@/lib/code-mode";
import { queryClient } from "@/lib/query-client";
import { queryKeys } from "@/lib/query-keys";

export const MERGE_LABELS: Record<CodePullRequestMergeMethod, string> = {
  merge: "Create a merge commit",
  rebase: "Rebase and merge",
  squash: "Squash and merge",
};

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

export function plural(count: number, text: string) {
  return `${count} ${text}${count === 1 ? "" : "s"}`;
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

export function sendKeys() {
  return isMacPlatform() ? ["⌘", "Enter"] : ["Ctrl", "Enter"];
}

export function sendShortcut() {
  return isMacPlatform() ? "Meta+Enter" : "Control+Enter";
}

export function onFormKeys(onCancel?: () => void) {
  return (event: KeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing) {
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
