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
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy01Icon, MoreHorizontalIcon, RefreshIcon } from "hugeicons-react";
import { useEffect, useRef, useState } from "react";
import { Link, Navigate, useParams } from "react-router-dom";
import { useCodeProjects } from "@/components/CodeModeSidebar";
import { client, formatError } from "@/lib/client";
import { useCodeModePage } from "@/lib/code-mode";
import { PAGE_PATHS } from "@/lib/navigation";
import { queryKeys } from "@/lib/query-keys";
import { Conversation } from "@/pages/CodeIssueConversation";
import { ListedSummary, Summary } from "@/pages/CodeIssueHeader";
import { IssueFacts, IssueStatus } from "@/pages/CodeIssueSidePanel";
import { IssueStatusBody } from "@/pages/CodeIssuesPage";
import {
  BackButton,
  OpenOnGithub,
  StartSessionButton,
} from "@/pages/CodePullRequestActions";
import { PullRequestPeople } from "@/pages/CodePullRequestSidePanel";
import { Message } from "@/pages/CodePullRequestsList";
import { KeptProvider } from "@/pages/CodePullRequestThread";
import {
  useListedIssue,
  useTimeline,
  useTimelineReload,
} from "@/pages/code-issue.shared";
import { RepositoryContext } from "@/pages/code-pull-request.shared";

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
        header={
          <>
            {query.isError ? (
              <p className="mb-3 text-destructive text-sm" role="alert">
                {formatError(query.error)}
              </p>
            ) : null}
            <Summary act={act} issue={issue} />
          </>
        }
        scrollRef={setScroller}
        title={`${repository} · #${number}`}
      >
        <div className="grid items-start gap-x-9 gap-y-6 @4xl:grid-cols-[minmax(0,1fr)_18.5rem]">
          <div className="min-w-0">
            <Conversation
              act={act}
              issue={issue}
              path={path}
              scroller={scroller}
              timeline={timeline}
            />
          </div>
          <aside className="flex min-w-0 flex-col gap-4 @4xl:sticky @4xl:top-0 @4xl:max-h-[calc(100cqh-2rem)] @4xl:overflow-y-auto">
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
      <StartSessionButton />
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
    <div className="space-y-4">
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
  header,
  scrollRef,
  title = "Issue",
}: {
  actions?: React.ReactNode;
  children: React.ReactNode;
  header?: React.ReactNode;
  scrollRef?: React.Ref<HTMLDivElement>;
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
      {header ? (
        <div className="shrink-0 border-b px-4 py-4 sm:px-6">{header}</div>
      ) : null}
      <div
        className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4 [container-type:size] sm:px-6"
        ref={scrollRef}
      >
        {children}
      </div>
    </div>
  );
}
