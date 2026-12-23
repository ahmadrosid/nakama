import type {
  CodePullRequestAction,
  CodePullRequestCheck,
  CodePullRequestConversationResponse,
  CodePullRequestDetail,
  CodePullRequestThreadsResponse,
} from "@nakama/core/contract";
import { cn } from "@nakama/ui/utils";
import {
  type InfiniteData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { type ReactNode, useRef, useState } from "react";
import { Navigate, useParams, useSearchParams } from "react-router-dom";
import { useCodeProjects } from "@/components/CodeModeSidebar";
import { client, formatError } from "@/lib/client";
import { useCodeModePage } from "@/lib/code-mode";
import { PAGE_PATHS } from "@/lib/navigation";
import { queryKeys } from "@/lib/query-keys";
import {
  type Act,
  ActionDialog,
  BackButton,
  type OpenAction,
  PullRequestActions,
} from "@/pages/CodePullRequestActions";
import { PullRequestChecks } from "@/pages/CodePullRequestChecks";
import {
  PullRequestConversation,
  useConversation,
} from "@/pages/CodePullRequestConversation";
import { PullRequestFiles } from "@/pages/CodePullRequestFiles";
import { Summary } from "@/pages/CodePullRequestHeader";
import { MergeCard } from "@/pages/CodePullRequestMergeCard";
import {
  PullRequestIssues,
  PullRequestPeople,
  StatusButton,
  type StatusOption,
} from "@/pages/CodePullRequestSidePanel";
import { Message } from "@/pages/CodePullRequestsList";
import { StatusBody } from "@/pages/CodePullRequestsPage";
import { KeptProvider, useKeptText } from "@/pages/CodePullRequestThread";
import { RepositoryContext } from "@/pages/code-pull-request.shared";

const CONVERSATION_ACTIONS = new Set<CodePullRequestAction["action"]>([
  "comment",
  "line-comment",
  "reply",
  "resolve",
]);

const THREAD_ACTIONS = new Set<CodePullRequestAction["action"]>([
  "line-comment",
  "reply",
  "resolve",
]);

type Pages<T> = InfiniteData<T, string | null>;

function pageOf<T>(
  pages: T[],
  threadId: string | null,
  has: (page: T, threadId: string) => boolean
) {
  const index =
    threadId === null ? -1 : pages.findIndex((page) => has(page, threadId));

  return index >= 0 ? index : pages.length - 1;
}

const MERGE_STATUS_POLL_MS = 3000;

const MERGE_STATUS_TRIES = 5;

const CHECKS_POLL_MS = 30_000;

const RERUN_POLL_MS = 3000;

const RERUN_WAIT_MS = 60_000;

const TABS = ["conversation", "checks", "files"] as const;

type Tab = (typeof TABS)[number];

export function CodePullRequestDetailPage() {
  const state = useCodeModePage();
  const number = Number(useParams().number);

  if (state === "opening") {
    return null;
  }

  return state === "ready" ? (
    <ProjectPullRequest key={number} number={number} />
  ) : (
    <Navigate replace to={PAGE_PATHS.chat} />
  );
}

function ProjectPullRequest({ number }: { number: number }) {
  const { active, failed, loading, retry } = useCodeProjects();
  const path = active?.absolutePath;
  const [openedPath, setOpenedPath] = useState(path);

  if (path && !openedPath) {
    setOpenedPath(path);
  }

  if (path && openedPath && path !== openedPath) {
    return <Navigate replace to={PAGE_PATHS["pull-requests"]} />;
  }

  if (path && Number.isInteger(number) && number > 0) {
    return (
      <KeptProvider key={`${path}:${number}`} scope={`${path}:${number}`}>
        <PullRequest number={number} path={path} />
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
        text={
          path ? "Pull request not found" : "Add a project to see pull requests"
        }
      />
    </Frame>
  );
}

function pollInterval(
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

interface Rerun {
  checks: CodePullRequestCheck[];
  runId: number;
  until: number;
}

function rerunChecks(
  checks: CodePullRequestCheck[],
  runId: number,
  scope: "all" | "failed"
) {
  return checks.flatMap((check) => {
    if (check.runId !== runId) {
      return [];
    }

    return scope === "all" ||
      check.state === "failure" ||
      check.state === "cancelled"
      ? [{ ...check, state: "pending" as const }]
      : [check];
  });
}

function isListed({ checks, runId }: Rerun, current: CodePullRequestCheck[]) {
  const before = new Set(checks.map(({ id }) => id));

  return current.some(
    (check) => check.runId === runId && !before.has(check.id)
  );
}

function PullRequest({ number, path }: { number: number; path: string }) {
  const queryClient = useQueryClient();

  // oxlint-disable-next-line react-doctor/query-mutation-missing-invalidation -- The job it runs is the cache reload.
  const reload = useMutation({
    mutationFn: (job: () => Promise<void>) => job(),
    mutationKey: queryKeys.codePullRequestReload(path, number),
    scope: { id: `codePullRequestReload:${path}:${number}` },
  });

  const refresh = useMutation({
    mutationFn: async () => {
      for (const key of [
        queryKeys.codePullRequestConversation(path, number),
        queryKeys.codePullRequestThreads(path, number),
        ["codePullRequestFiles", path, number],
        queryKeys.codePullRequest(path, number),
      ]) {
        // oxlint-disable-next-line react-doctor/async-await-in-loop -- One gh call at a time keeps the Refresh memory peak low.
        await queryClient.invalidateQueries({ queryKey: key });
      }
    },
    mutationKey: queryKeys.codePullRequestReload(path, number),
  });

  const [open, setOpen] = useState<OpenAction | null>(null);
  const queryKey = queryKeys.codePullRequest(path, number);
  const reruns = useRef<Rerun[]>([]);

  async function readPullRequest(signal: AbortSignal) {
    const reply = await client.getCodePullRequest(path, number, signal);
    const { pullRequest } = reply;

    if (!pullRequest) {
      return reply;
    }

    const waiting = reruns.current.filter(
      (rerun) =>
        Date.now() < rerun.until && !isListed(rerun, pullRequest.checks)
    );

    reruns.current = waiting;

    return {
      ...reply,
      pullRequest: {
        ...pullRequest,
        checks: [
          ...pullRequest.checks.filter(
            (check) => !waiting.some(({ runId }) => runId === check.runId)
          ),
          ...waiting.flatMap(({ checks }) => checks),
        ],
      },
    };
  }

  const query = useQuery({
    queryFn: ({ signal }) => readPullRequest(signal),
    queryKey,
    refetchInterval: ({ state }) =>
      reruns.current.length > 0
        ? RERUN_POLL_MS
        : pollInterval(state.data?.pullRequest, state.dataUpdateCount),
    refetchOnWindowFocus: true,
    staleTime: 60_000,
  });

  const conversation = useConversation(path, number);
  const { tab } = useTab();
  const { data } = query;

  if (
    !data ||
    (data.pullRequest &&
      tab === "conversation" &&
      conversation.isPending &&
      conversation.errorUpdateCount === 0)
  ) {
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
          <Loading />
        )}
      </Frame>
    );
  }

  const { pullRequest, status } = data;

  if (!pullRequest) {
    return (
      <Frame>
        {status === "not-found" || status === "ready" ? (
          <Message text="Pull request not found" />
        ) : (
          <StatusBody
            busy={query.isFetching}
            ghPath={query.data?.ghPath}
            onCheckAgain={() => void query.refetch()}
            status={status}
          />
        )}
      </Frame>
    );
  }

  const { checks, repository } = pullRequest;

  async function act(...actions: CodePullRequestAction[]) {
    try {
      for (const action of actions) {
        // oxlint-disable-next-line react-doctor/async-await-in-loop -- Actions run in order and stop at the first failure.
        await client.actOnCodePullRequest({ number, path, repository }, action);

        if (action.action === "rerun") {
          const { runId, scope } = action;

          reruns.current = [
            ...reruns.current.filter((rerun) => rerun.runId !== runId),
            {
              checks: rerunChecks(checks, runId, scope),
              runId,
              until: Date.now() + RERUN_WAIT_MS,
            },
          ];
        }
      }
    } finally {
      void queryClient.invalidateQueries({ queryKey: ["codePullRequests"] });

      for (const action of actions) {
        reloadLists(action);
      }

      await queryClient.invalidateQueries({ queryKey });
    }
  }

  async function reloadPage<T extends { status: string }>(
    key: readonly unknown[],
    index: (pages: T[]) => number,
    read: (cursor: string | null) => Promise<T>
  ) {
    const state = queryClient.getQueryState(key);
    const walking = state?.fetchStatus === "fetching" && !state.fetchMeta;

    await queryClient.cancelQueries({ queryKey: key });

    if (walking) {
      void queryClient.invalidateQueries({ queryKey: key });

      return;
    }

    const data = queryClient.getQueryData<Pages<T>>(key);

    if (!data || data.pages.length === 0) {
      return;
    }

    const at = index(data.pages);
    const cursor = data.pageParams[at] ?? null;

    try {
      const page = await read(cursor);

      if (page.status !== "ready") {
        throw new Error(`GitHub sent the page as ${page.status}.`);
      }

      queryClient.setQueryData<Pages<T>>(key, (old) =>
        old && at < old.pages.length && (old.pageParams[at] ?? null) === cursor
          ? { ...old, pages: old.pages.with(at, page) }
          : old
      );
    } catch (error) {
      console.error("Could not reload a pull request page", error);
      void queryClient.invalidateQueries({ queryKey: key });
    }
  }

  function reloadLists(action: CodePullRequestAction) {
    const conversationKey = queryKeys.codePullRequestConversation(path, number);
    const threadsKey = queryKeys.codePullRequestThreads(path, number);

    if (action.action === "review") {
      void queryClient.invalidateQueries({ queryKey: conversationKey });
      void queryClient.invalidateQueries({ queryKey: threadsKey });

      return;
    }

    const threadId = "threadId" in action ? action.threadId : null;

    if (CONVERSATION_ACTIONS.has(action.action)) {
      reload.mutate(() =>
        reloadPage<CodePullRequestConversationResponse>(
          conversationKey,
          (pages) =>
            pageOf(pages, threadId, (page, id) =>
              page.items.some(
                (item) => item.kind === "thread" && item.thread.id === id
              )
            ),
          (cursor) =>
            client.listCodePullRequestConversation(path, number, cursor)
        )
      );
    }

    if (THREAD_ACTIONS.has(action.action)) {
      reload.mutate(() =>
        reloadPage<CodePullRequestThreadsResponse>(
          threadsKey,
          (pages) =>
            pageOf(pages, threadId, (page, id) =>
              page.threads.some((thread) => thread.id === id)
            ),
          (cursor) => client.listCodePullRequestThreads(path, number, cursor)
        )
      );
    }
  }

  return (
    <RepositoryContext value={repository}>
      <Frame
        actions={
          <PullRequestActions
            onOpen={setOpen}
            onRefresh={() =>
              queryClient.isMutating({
                mutationKey: queryKeys.codePullRequestReload(path, number),
              }) === 0 && refresh.mutate()
            }
            pullRequest={pullRequest}
          />
        }
        fixed
        title={`${repository} · #${number}`}
      >
        <div className="shrink-0 px-4 pt-4 sm:px-6">
          {query.isError ? (
            <p className="mb-3 text-destructive text-sm" role="alert">
              {formatError(query.error)}
            </p>
          ) : null}
          <Summary act={act} pullRequest={pullRequest} />
          <TabBar pullRequest={pullRequest} />
        </div>
        <TabBody
          act={act}
          busy={query.isFetching}
          onOpen={setOpen}
          onRefresh={() => void query.refetch()}
          path={path}
          pullRequest={pullRequest}
        />
        {open ? (
          <ActionDialog
            act={act}
            onClose={() => setOpen(null)}
            open={open}
            pullRequest={pullRequest}
          />
        ) : null}
      </Frame>
    </RepositoryContext>
  );
}

function useTab() {
  const [params, setParams] = useSearchParams();
  const tab = TABS.find((name) => name === params.get("tab")) ?? TABS[0];

  return {
    setTab: (name: Tab) =>
      setParams(name === TABS[0] ? {} : { tab: name }, { replace: true }),
    tab,
  };
}

function TabBar({ pullRequest }: { pullRequest: CodePullRequestDetail }) {
  const { setTab, tab } = useTab();

  const labels: Record<Tab, ReactNode> = {
    checks: (
      <>
        Checks{" "}
        <Count value={pullRequest.checks.length + pullRequest.hiddenChecks} />
      </>
    ),
    conversation: "Conversation",
    files: (
      <>
        Files <Count value={pullRequest.changedFiles} />
      </>
    ),
  };

  return (
    <div
      aria-label="Pull request"
      className="mt-4 flex gap-5 overflow-x-auto border-b"
      role="tablist"
    >
      {TABS.map((name) => (
        <button
          aria-selected={tab === name}
          className={cn(
            "flex shrink-0 items-center gap-1.5 border-b-2 border-b-transparent py-2 text-sm tabular-nums outline-none focus-visible:border-b-foreground focus-visible:text-foreground",
            tab === name
              ? "border-b-primary font-medium text-foreground"
              : "text-muted-foreground hover:text-foreground"
          )}
          key={name}
          onClick={() => setTab(name)}
          role="tab"
          type="button"
        >
          {labels[name]}
        </button>
      ))}
    </div>
  );
}

function TabBody({
  act,
  busy,
  onOpen,
  onRefresh,
  path,
  pullRequest,
}: {
  act: Act;
  busy: boolean;
  onOpen: (action: OpenAction) => void;
  onRefresh: () => void;
  path: string;
  pullRequest: CodePullRequestDetail;
}) {
  const { tab } = useTab();
  const [draft, setDraft] = useKeptText("comment");
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);

  return (
    <div
      className="min-h-0 flex-1 overflow-y-auto px-4 pt-5 pb-4 [container-type:size] sm:px-6"
      ref={setScroller}
    >
      <div
        className={cn(
          "grid items-start gap-x-9 gap-y-6",
          tab !== "files" && "@4xl:grid-cols-[minmax(0,1fr)_18.5rem]"
        )}
      >
        <div className="min-w-0">
          {tab === "conversation" && scroller ? (
            <PullRequestConversation
              act={act}
              draft={draft}
              onDraftChange={setDraft}
              path={path}
              pullRequest={pullRequest}
              scroller={scroller}
            />
          ) : null}
          {tab === "checks" ? (
            <PullRequestChecks
              act={act}
              busy={busy}
              onRefresh={onRefresh}
              pullRequest={pullRequest}
            />
          ) : null}
          {tab === "files" && scroller ? (
            <PullRequestFiles
              act={act}
              path={path}
              pullRequest={pullRequest}
              scroller={scroller}
            />
          ) : null}
        </div>
        {tab === "files" ? null : (
          <aside className="flex min-w-0 flex-col gap-5 @4xl:sticky @4xl:top-0 @4xl:max-h-[calc(100cqh-2.25rem)] @4xl:overflow-y-auto">
            <PullRequestStatus onOpen={onOpen} pullRequest={pullRequest} />
            <PullRequestPeople
              assignees={pullRequest.assignees}
              author={pullRequest.author}
              labels={pullRequest.labels}
              number={pullRequest.number}
              onToggle={(change) => act({ action: "toggle", ...change })}
              path={path}
              reviewers={pullRequest.reviewers}
              triage={pullRequest.can.triage}
            />
            <PullRequestIssues
              closingIssueCount={pullRequest.closingIssueCount}
              closingIssues={pullRequest.closingIssues}
              repository={pullRequest.repository}
            />
            <div className="order-first empty:hidden @4xl:order-none">
              <MergeCard act={act} onOpen={onOpen} pullRequest={pullRequest} />
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}

function PullRequestStatus({
  onOpen,
  pullRequest: { can, isDraft },
}: {
  onOpen: (action: OpenAction) => void;
  pullRequest: CodePullRequestDetail;
}) {
  const options: StatusOption[] = [];

  if (can.reopen) {
    options.push({
      label: "Reopen pull request",
      onSubmit: () => onOpen({ kind: "reopen" }),
    });
  }

  if (can.draft && isDraft) {
    options.push({
      label: "Ready for review",
      onSubmit: () => onOpen({ kind: "ready" }),
    });
  }

  if (can.close) {
    options.push({
      label: "Close pull request",
      onSubmit: () => onOpen({ kind: "close" }),
    });
  }

  if (can.draft && !isDraft) {
    options.push({
      label: "Convert to draft",
      onSubmit: () => onOpen({ kind: "draft" }),
    });
  }

  return <StatusButton options={options} />;
}

function Count({ value }: { value: number }) {
  return (
    <span className="rounded-md bg-muted px-1.5 py-0.5 text-muted-foreground text-xs tabular-nums">
      {value}
    </span>
  );
}

function Loading() {
  return (
    <div className="space-y-4" role="status">
      <span className="sr-only">Loading pull request…</span>
      <div className="skeleton-shimmer h-7 w-2/3 rounded" />
      <div className="skeleton-shimmer h-5 w-1/2 rounded" />
      <div className="skeleton-shimmer h-32 rounded-lg" />
      <div className="skeleton-shimmer h-24 rounded-lg" />
    </div>
  );
}

function Frame({
  actions,
  children,
  fixed = false,
  title = "Pull request",
}: {
  actions?: ReactNode;
  children: ReactNode;
  fixed?: boolean;
  title?: string;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="app-shell-header justify-between gap-4 px-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-2">
          <BackButton
            label="Back to pull requests"
            to={PAGE_PATHS["pull-requests"]}
          />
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
