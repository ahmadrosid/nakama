import type {
  CodeIssueAction,
  CodeIssueStateReason,
  CodeIssueTimelineResponse,
} from "@nakama/core/contract";
import { useInfiniteQuery } from "@tanstack/react-query";
import { client } from "@/lib/client";
import { queryKeys } from "@/lib/query-keys";
import { requireReady } from "@/pages/code-pull-request.shared";

const FIRST_PAGE: string | null = null;

const MAX_PAGES = 50;

export const REASONS: Record<CodeIssueStateReason & string, string> = {
  completed: "completed",
  duplicate: "duplicate",
  "not-planned": "not planned",
  reopened: "reopened",
};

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

export type Act = (...actions: CodeIssueAction[]) => Promise<void>;
