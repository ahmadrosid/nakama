import type {
  CodePullRequestDetail,
  CodePullRequestDetailResponse,
  CodePullRequestStatus,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { cn } from "@nakama/ui/utils";
import { useQuery } from "@tanstack/react-query";
import { GitPullRequestIcon, LinkSquare02Icon } from "hugeicons-react";
import { Link } from "react-router-dom";
import {
  CODE_SESSIONS_REFRESH_MS,
  PULL_REQUESTS_REFRESH_MS,
} from "@/components/CodeModeProjectSection";
import { useCodeProjects } from "@/components/CodeModeSidebar";
import { client, formatError } from "@/lib/client";
import { PULL_REQUEST_STATES } from "@/lib/code-mode";
import { PAGE_PATHS } from "@/lib/navigation";
import { queryKeys } from "@/lib/query-keys";
import { Avatar } from "@/pages/CodeGithubParts";
import { StateIcon } from "@/pages/CodePullRequestMergeCard";
import { Changes } from "@/pages/CodePullRequestsList";
import {
  ChatStatusRow,
  ChatStatusSection,
} from "@/pages/chat/chat-status-panel";
import { pollInterval, verdict } from "@/pages/code-pull-request.shared";

const PULL_REQUEST_LINK = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/;

const STATUS_TEXT: Partial<Record<CodePullRequestStatus, string>> = {
  missing: "GitHub CLI not found",
  "no-access": "Your GitHub account cannot open this repository",
  "signed-out": "GitHub CLI is not signed in",
};

const ENDED = {
  closed: { state: "cancelled", text: "Closed" },
  merged: { state: "success", text: "Merged" },
} as const;

const LINK_CLASS =
  "rounded-sm outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring";

/** The pull request of a code chat: the one its sidebar row has an icon for. */
export function ChatStatusPullRequest({ sessionId }: { sessionId: string }) {
  const path = useCodeProjects().active?.absolutePath ?? "";

  // The sidebar's own list. It stops when the sidebar is hidden.
  const sessions = useQuery({
    enabled: path !== "",
    queryFn: () => client.listCodeSessions(path),
    queryKey: queryKeys.codeSessions(path),
    refetchInterval: CODE_SESSIONS_REFRESH_MS,
    staleTime: CODE_SESSIONS_REFRESH_MS,
  });

  const url = sessions.data?.sessions.find(
    ({ id }) => id === sessionId
  )?.pullRequestUrl;

  const [, repository, number] = url?.match(PULL_REQUEST_LINK) ?? [];

  return url && repository && number ? (
    <PullRequestSection
      key={url}
      number={Number(number)}
      path={path}
      repository={repository}
      url={url}
    />
  ) : null;
}

function PullRequestSection({
  number,
  path,
  repository,
  url,
}: {
  number: number;
  path: string;
  repository: string;
  url: string;
}) {
  // The chat can link a pull request of another repository. The project's own
  // one with that number is then a different pull request.
  const own = (reply: CodePullRequestDetailResponse | undefined) =>
    reply?.pullRequest?.repository.toLowerCase() === repository.toLowerCase()
      ? reply.pullRequest
      : null;

  const query = useQuery({
    queryFn: ({ signal }) => client.getCodePullRequest(path, number, signal),
    queryKey: queryKeys.codePullRequest(path, number),
    refetchInterval: ({ state }) => {
      const current = own(state.data);

      return (
        pollInterval(current, state.dataUpdateCount) ||
        (current?.state === "open" && PULL_REQUESTS_REFRESH_MS)
      );
    },
    refetchOnWindowFocus: true,
    staleTime: PULL_REQUESTS_REFRESH_MS,
  });

  const pullRequest = own(query.data);
  const message = query.data && STATUS_TEXT[query.data.status];

  return (
    <ChatStatusSection
      aside={
        <a
          aria-label={`Open #${number} on GitHub`}
          className={cn(
            LINK_CLASS,
            "flex items-center gap-1 text-muted-foreground text-xs tabular-nums"
          )}
          href={url}
          rel="noopener noreferrer"
          target="_blank"
          title="Open on GitHub"
        >
          #{number}
          <LinkSquare02Icon aria-hidden className="size-3.5" />
        </a>
      }
      title="Pull request"
    >
      {pullRequest ? (
        <PullRequestRows pullRequest={pullRequest} />
      ) : (
        <ChatStatusRow
          icon={<GitPullRequestIcon aria-hidden className="size-4" />}
        >
          {query.isPending ? "Loading…" : `${repository} #${number}`}
        </ChatStatusRow>
      )}
      {message ? (
        <li className="text-muted-foreground text-sm">{message}</li>
      ) : null}
      {query.isError ? (
        <li
          className="flex items-center gap-2 text-destructive text-sm"
          role="alert"
        >
          <span className="min-w-0 flex-1 break-words">
            {formatError(query.error)}
          </span>
          <Button
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
            size="xs"
            type="button"
            variant="outline"
          >
            Try again
          </Button>
        </li>
      ) : null}
    </ChatStatusSection>
  );
}

function PullRequestRows({
  pullRequest,
}: {
  pullRequest: CodePullRequestDetail;
}) {
  const { additions, author, deletions, number, state, title } = pullRequest;
  const { className, icon: Icon, label } = PULL_REQUEST_STATES[state];
  const status = state === "open" ? verdict(pullRequest) : ENDED[state];

  return (
    <>
      <ChatStatusRow
        icon={
          <Icon
            aria-label={label}
            className={cn("size-4", className)}
            role="img"
          />
        }
      >
        <Link
          className={cn(LINK_CLASS, "font-medium")}
          title={title}
          to={`${PAGE_PATHS["pull-requests"]}/${number}`}
        >
          {title}
        </Link>
      </ChatStatusRow>
      <ChatStatusRow icon={<StateIcon state={status.state} />}>
        {status.text}
      </ChatStatusRow>
      <ChatStatusRow
        icon={<Avatar className="size-4 text-[8px]" name={author} />}
        trailing={
          <span className="text-xs tabular-nums">
            <Changes additions={additions} deletions={deletions} />
          </span>
        }
      >
        {author}
      </ChatStatusRow>
    </>
  );
}
