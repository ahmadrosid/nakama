import type {
  CodeIssueAction,
  CodeIssueStateReason,
  CodeIssuesResponse,
  CodeIssueTimelineResponse,
  ListCodeIssuesParams,
} from "@nakama/core/contract";
import {
  type InfiniteData,
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { useState } from "react";
import { client } from "@/lib/client";
import { queryKeys } from "@/lib/query-keys";
import { findInLists, requireReady } from "@/pages/code-pull-request.shared";

const FIRST_PAGE: string | null = null;

// The first page has 10 events and the others 50, so this keeps about 500.
const MAX_PAGES = 11;

export const REASONS: Record<CodeIssueStateReason & string, string> = {
  completed: "completed",
  duplicate: "duplicate",
  "not-planned": "not planned",
  reopened: "reopened",
};

/** What the list shows of this issue, for the time its detail loads. */
export function useListedIssue(path: string, number: number) {
  const cache = useQueryClient();

  const [listed] = useState(() =>
    findInLists(
      cache,
      "codeIssues",
      path,
      (reply: CodeIssuesResponse, _params: ListCodeIssuesParams) =>
        reply.issues.find((issue) => issue.number === number)
    )
  );

  return listed;
}

export function useTimeline(path: string, number: number) {
  return useInfiniteQuery({
    getNextPageParam: (
      page: CodeIssueTimelineResponse,
      pages: CodeIssueTimelineResponse[]
    ) => (pages.length < MAX_PAGES ? page.cursor : null),
    initialPageParam: FIRST_PAGE,
    queryFn: async ({ pageParam, signal }) => {
      const page = await client.listCodeIssueTimeline(
        path,
        number,
        pageParam,
        signal
      );

      requireReady(
        queryKeys.codeIssue(path, number),
        page.status,
        "GitHub did not send the issue timeline."
      );

      return page;
    },
    queryKey: queryKeys.codeIssueTimeline(path, number),
    staleTime: 60_000,
  });
}

/** Reloads the last loaded page, where new events land, not the whole timeline. */
export function useTimelineReload(path: string, number: number) {
  const queryClient = useQueryClient();
  const queryKey = queryKeys.codeIssueTimeline(path, number);

  // oxlint-disable-next-line react-doctor/query-mutation-missing-invalidation -- It is the cache reload.
  const { mutate } = useMutation({
    mutationFn: async () => {
      const state = queryClient.getQueryState(queryKey);
      const walking = state?.fetchStatus === "fetching" && !state.fetchMeta;

      await queryClient.cancelQueries({ queryKey });

      const data =
        queryClient.getQueryData<
          InfiniteData<CodeIssueTimelineResponse, string | null>
        >(queryKey);

      if (walking || !data || data.pages.length === 0) {
        void queryClient.invalidateQueries({ queryKey });

        return;
      }

      const at = data.pages.length - 1;

      try {
        const page = await client.listCodeIssueTimeline(
          path,
          number,
          data.pageParams[at] ?? null
        );

        if (page.status !== "ready") {
          throw new Error(`GitHub sent the page as ${page.status}.`);
        }

        queryClient.setQueryData<typeof data>(queryKey, (old) =>
          old?.pages[at] === data.pages[at]
            ? { ...old, pages: old.pages.with(at, page) }
            : old
        );
      } catch (error) {
        console.error("Could not reload the issue timeline", error);
        void queryClient.invalidateQueries({ queryKey });
      }
    },
    mutationKey: queryKeys.codeIssueTimelineReload(path, number),
    scope: { id: `codeIssueTimelineReload:${path}:${number}` },
  });

  return mutate;
}

export type Act = (...actions: CodeIssueAction[]) => Promise<void>;

export type Field = "assignee" | "label" | "reviewer";

export interface Toggle {
  color?: string;
  field: Field;
  name: string;
  on: boolean;
}

export function applyToggles(names: string[], toggles: Toggle[], field: Field) {
  let next = names;

  for (const { field: changed, name, on } of toggles) {
    if (changed === field) {
      const others = next.filter((item) => item !== name);

      const present = others.length < next.length;

      next = on ? (present ? next : [...next, name]) : others;
    }
  }

  return next;
}
