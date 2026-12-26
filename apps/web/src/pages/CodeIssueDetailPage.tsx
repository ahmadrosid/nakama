import type {
  CodeIssue,
  CodeIssueAction,
  CodeIssueDetail,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { buttonVariants } from "@nakama/ui/button-variants";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@nakama/ui/dropdown-menu";
import { toast } from "@nakama/ui/toast";
import { cn } from "@nakama/ui/utils";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy01Icon, MoreHorizontalIcon, RefreshIcon } from "hugeicons-react";
import { useEffect, useRef, useState } from "react";
import { Link, Navigate, useParams } from "react-router-dom";
import { SessionComposer } from "@/components/CodeModeNewSession";
import { useCodeProjects } from "@/components/CodeModeSidebar";
import { client, formatError } from "@/lib/client";
import { useCodeModePage } from "@/lib/code-mode";
import { PAGE_PATHS } from "@/lib/navigation";
import { queryKeys } from "@/lib/query-keys";
import { Conversation } from "@/pages/CodeIssueConversation";
import { ListedSummary, Summary } from "@/pages/CodeIssueHeader";
import { IssueFacts, IssueStatus } from "@/pages/CodeIssueSidePanel";
import { IssueStatusBody } from "@/pages/CodeIssuesPage";
import { BackButton, OpenOnGithub } from "@/pages/CodePullRequestActions";
import { PullRequestPeople } from "@/pages/CodePullRequestSidePanel";
import { Message } from "@/pages/CodePullRequestsList";
import { KeptProvider } from "@/pages/CodePullRequestThread";
import {
  useListedIssue,
  useTimeline,
  useTimelineReload,
} from "@/pages/code-issue.shared";
import {
  descriptionFile,
  RepositoryContext,
} from "@/pages/code-pull-request.shared";

const SESSION_PROMPTS = [
  "Summarize the issue",
  "Find the cause",
  "Plan a fix",
  "Fix the issue",
] as const;

export function CodeIssueDetailPage() {
  const state = useCodeModePage();
  const number = Number(useParams().number);

  if (state === "opening") {
    return null;
  }

  return state === "ready" ? (
    <ProjectIssue key={number} number={number} />
  ) : (
    <Navigate replace to={PAGE_PATHS.chat} />
  );
}

function ProjectIssue({ number }: { number: number }) {
  const { active, failed, loading, retry } = useCodeProjects();
  const path = active?.absolutePath;
  const [openedPath, setOpenedPath] = useState(path);

  if (path && !openedPath) {
    setOpenedPath(path);
  }

  if (path && openedPath && path !== openedPath) {
    return <Navigate replace to={PAGE_PATHS.issues} />;
  }

  if (path && Number.isInteger(number) && number > 0) {
    return (
      <KeptProvider key={`${path}:${number}`} scope={`${path}:${number}`}>
        <Issue number={number} path={path} />
      </KeptProvider>
    );
  }

  if (loading) {
    return (
      <Frame>
        <Loading />
      </Frame>
    );
  }

  if (failed) {
    return (
      <Frame>
        <Message
          alert
          onRetry={() => void retry()}
          text="Projects did not load"
        />
      </Frame>
    );
  }

  return (
    <Frame>
      <Message
        text={path ? "Issue not found" : "Add a project to see issues"}
      />
    </Frame>
  );
}

function Issue({ number, path }: { number: number; path: string }) {
  const queryClient = useQueryClient();
  const queryKey = queryKeys.codeIssue(path, number);

  const query = useQuery({
    queryFn: ({ signal }) => client.getCodeIssue(path, number, signal),
    queryKey,
    refetchOnWindowFocus: true,
    staleTime: 60_000,
  });

  const timeline = useTimeline(path, number);
  const listed = useListedIssue(path, number);
  const reloadTimeline = useTimelineReload(path, number);

  const { data } = query;
  const ready = data?.status === "ready" && Boolean(data.issue);
  const wasReady = useRef(false);
  const [scroller, setScroller] = useState<HTMLElement | null>(null);

  useEffect(() => {
    if (
      ready &&
      !wasReady.current &&
      timeline.isError &&
      !timeline.isFetching
    ) {
      void timeline.refetch();
    }

    wasReady.current = ready;
  }, [ready, timeline.isError, timeline.isFetching, timeline.refetch]);

  function refresh() {
    void query.refetch();
    void timeline.refetch();
    void queryClient.invalidateQueries({
      queryKey: queryKeys.codePullRequestOptions(path),
    });
  }

  if (!data) {
    return (
      <Frame>
        {query.isError ? (
          <Message
            alert
            busy={query.isFetching}
            onRetry={() => void query.refetch()}
            text={formatError(query.error)}
          />
        ) : (
          <Loading issue={listed} />
        )}
      </Frame>
    );
  }

  const { issue, status } = data;

  if (!issue) {
    if (status === "is-pull-request") {
      return (
        <Navigate replace to={`${PAGE_PATHS["pull-requests"]}/${number}`} />
      );
    }

    return (
      <Frame>
        {status === "not-found" || status === "ready" ? (
          <NotFound />
        ) : (
          <IssueStatusBody
            busy={query.isFetching}
            ghPath={data.ghPath}
            onCheckAgain={refresh}
            repository={data.repository}
            status={status}
          />
        )}
      </Frame>
    );
  }

  const { repository } = issue;

  async function act(...actions: CodeIssueAction[]) {
    try {
      for (const action of actions) {
        // oxlint-disable-next-line react-doctor/async-await-in-loop -- Actions run in order and stop at the first failure.
        await client.actOnCodeIssue({ number, path, repository }, action);
      }
    } finally {
      void queryClient.invalidateQueries({ queryKey: ["codeIssues"] });
      reloadTimeline();
      await queryClient.invalidateQueries({ queryKey });
    }
  }

  return (
    <RepositoryContext value={repository}>
      <Frame
        actions={<IssueActions issue={issue} onRefresh={refresh} />}
        fixed
        title={`${repository} · #${number}`}
      >
        <div className="shrink-0 px-4 pt-5 sm:px-6">
          <div className="mx-auto max-w-3xl border-b pb-4">
            {query.isError ? (
              <p className="mb-3 text-destructive text-sm" role="alert">
                {formatError(query.error)}
              </p>
            ) : null}
            <Summary act={act} issue={issue} />
          </div>
        </div>
        {/* A gutter on each side keeps the column in line with the title. */}
        <div
          className="min-h-0 flex-1 overflow-y-auto px-4 pt-5 pb-4 [container-type:size] [scrollbar-gutter:stable_both-edges] sm:px-6"
          ref={setScroller}
        >
          <div className="mx-auto grid max-w-3xl items-start gap-y-6">
            <div className="min-w-0">
              <Conversation
                act={act}
                issue={issue}
                path={path}
                scroller={scroller}
                timeline={timeline}
              />
            </div>
            <aside className="flex min-w-0 flex-col gap-5">
              <IssueStatus act={act} issue={issue} />
              <PullRequestPeople
                assignees={issue.assignees}
                author={issue.author}
                labels={issue.labels}
                number={issue.number}
                onToggle={async ({ field, name, on }) => {
                  if (field !== "reviewer") {
                    await act({ action: "toggle", field, name, on });
                  }
                }}
                path={path}
                triage={issue.can.triage}
              />
              <IssueFacts issue={issue} />
            </aside>
          </div>
        </div>
        <div className="shrink-0 px-4 pt-2 pb-4 sm:px-6">
          <div className="mx-auto max-w-3xl">
            <SessionComposer
              context={`Issue: ${issue.url}`}
              contextFile={descriptionFile("Issue", issue)}
              placeholder="Ask about this issue…"
              projectPath={path}
              prompts={SESSION_PROMPTS}
              shortcuts
            />
          </div>
        </div>
      </Frame>
    </RepositoryContext>
  );
}

function IssueActions({
  issue,
  onRefresh,
}: {
  issue: CodeIssueDetail;
  onRefresh: () => void;
}) {
  const { url } = issue;
  const prompt = promptFor(issue);

  async function copyPrompt() {
    try {
      await navigator.clipboard.writeText(prompt);
      toast("Prompt copied");
    } catch {
      toast("Could not copy prompt");
    }
  }

  return (
    <>
      <OpenOnGithub url={url} />
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              aria-label="More actions"
              size="icon-sm"
              type="button"
              variant="ghost"
            >
              <MoreHorizontalIcon aria-hidden />
            </Button>
          }
        />
        <DropdownMenuContent align="end" className="w-52">
          <DropdownMenuItem onClick={onRefresh}>
            <RefreshIcon aria-hidden />
            Refresh
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => void copyPrompt()}>
            <Copy01Icon aria-hidden />
            Copy prompt
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => void copyLink(url)}>
            <Copy01Icon aria-hidden />
            Copy GitHub link
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

async function copyLink(url: string) {
  try {
    await navigator.clipboard.writeText(url);
    toast("Link copied");
  } catch {
    toast("Could not copy link");
  }
}

function promptFor(issue: CodeIssueDetail) {
  return [
    `Work on GitHub issue #${issue.number}: ${issue.title}`,
    issue.url,
    `Read it with gh issue view ${issue.number}.`,
  ].join("\n");
}

function NotFound() {
  return (
    <div className="flex flex-col items-center gap-3 px-4 py-16 text-center">
      <p className="text-muted-foreground text-sm">Issue not found</p>
      <Link
        className={buttonVariants({ size: "sm", variant: "outline" })}
        to={PAGE_PATHS.issues}
      >
        Back to issues
      </Link>
    </div>
  );
}

export function Loading({ issue }: { issue?: CodeIssue }) {
  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      {issue ? (
        <ListedSummary issue={issue} />
      ) : (
        <>
          <div className="skeleton-shimmer h-7 w-2/3 rounded" />
          <div className="skeleton-shimmer h-5 w-1/2 rounded" />
        </>
      )}
      <span className="sr-only" role="status">
        Loading issue…
      </span>
      <div className="skeleton-shimmer h-32 rounded-lg" />
      <div className="skeleton-shimmer h-24 rounded-lg" />
    </div>
  );
}

function Frame({
  actions,
  children,
  fixed = false,
  title = "Issue",
}: {
  actions?: React.ReactNode;
  children: React.ReactNode;
  fixed?: boolean;
  title?: string;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="app-shell-header justify-between gap-4 px-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-2">
          <BackButton label="Back to issues" to={PAGE_PATHS.issues} />
          <span className="truncate text-muted-foreground text-sm">
            {title}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">{actions}</div>
      </header>
      <div
        className={cn(
          "flex min-h-0 flex-1 flex-col",
          !fixed && "overflow-y-auto p-4 sm:px-6"
        )}
      >
        {children}
      </div>
    </div>
  );
}
