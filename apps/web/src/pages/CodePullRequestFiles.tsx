import type {
  CodePullRequestDetail,
  CodePullRequestFile,
  CodePullRequestThread,
  CodePullRequestThreadsResponse,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { buttonVariants } from "@nakama/ui/button-variants";
import { cn } from "@nakama/ui/utils";
import {
  type UseInfiniteQueryResult,
  useInfiniteQuery,
  useIsMutating,
} from "@tanstack/react-query";
import { ArrowDown01Icon, LinkSquare02Icon } from "hugeicons-react";
import {
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Virtuoso, type VirtuosoHandle } from "react-virtuoso";
import { buildPatchHunks, FileDiff } from "@/components/file-diff";
import { client, formatError } from "@/lib/client";
import { queryKeys } from "@/lib/query-keys";
import { GithubLink } from "@/pages/CodeGithubParts";
import type { Act } from "@/pages/CodePullRequestActions";
import { FileList } from "@/pages/CodePullRequestFileList";
import {
  type ReadingOrderQuery,
  ReadingSteps,
} from "@/pages/CodePullRequestReadingOrder";
import { Changes, Message } from "@/pages/CodePullRequestsList";
import {
  TextForm,
  Thread,
  ThreadBadge,
  useKeptFlag,
  useKeptLines,
} from "@/pages/CodePullRequestThread";
import { plural, requireReady } from "@/pages/code-pull-request.shared";

const FILES_PER_PAGE = 20;

const MAX_PAGES = 150;

const MAX_THREAD_PAGES = 50;

const FIRST_THREADS: string | null = null;

const SETTLE_MS = 150;

const SETTLE_TRIES = 20;

const SETTLE_STILL = 8;

const LINE_CARD = "my-2 mr-4 ml-4 rounded-xl border bg-background sm:ml-20";

const SKELETON_ROWS = ["a", "b", "c", "d", "e"] as const;

const NO_THREADS: CodePullRequestThread[] = [];

async function readFiles(
  path: string,
  number: number,
  page: number,
  signal: AbortSignal
) {
  const reply = await client.listCodePullRequestFiles(
    path,
    number,
    page,
    signal
  );

  requireReady(
    queryKeys.codePullRequest(path, number),
    reply.status,
    "GitHub did not send the changed files."
  );

  return reply.files;
}

async function readThreads(
  path: string,
  number: number,
  cursor: string | null,
  signal: AbortSignal
) {
  const reply = await client.listCodePullRequestThreads(
    path,
    number,
    cursor,
    signal
  );

  requireReady(
    queryKeys.codePullRequest(path, number),
    reply.status,
    "GitHub did not send the review threads."
  );

  return reply;
}

function FilesLoading() {
  return (
    <div className="space-y-2" role="status">
      <span className="sr-only">Loading files…</span>
      {SKELETON_ROWS.map((row) => (
        <div className="skeleton-shimmer h-10 rounded-xl" key={row} />
      ))}
    </div>
  );
}

function Placeholder({ height }: { height: number }) {
  return (
    <div className="pb-3" style={{ height }}>
      <div className="skeleton-shimmer h-full rounded-xl" />
    </div>
  );
}

function useFileThreads(path: string, number: number, reloading: boolean) {
  const threadQuery = useInfiniteQuery({
    getNextPageParam: (
      last: CodePullRequestThreadsResponse,
      pages: CodePullRequestThreadsResponse[]
    ) => (pages.length < MAX_THREAD_PAGES ? last.cursor : null),
    initialPageParam: FIRST_THREADS,
    queryFn: ({ pageParam, signal }) =>
      readThreads(path, number, pageParam, signal),
    queryKey: queryKeys.codePullRequestThreads(path, number),
    staleTime: 60_000,
  });

  const {
    fetchNextPage: fetchThreads,
    hasNextPage: moreThreads,
    isError: threadsFailed,
    isFetching: fetchingThreads,
  } = threadQuery;

  useEffect(() => {
    if (moreThreads && !fetchingThreads && !threadsFailed && !reloading) {
      void fetchThreads();
    }
  }, [fetchThreads, fetchingThreads, moreThreads, reloading, threadsFailed]);

  const threadPages = threadQuery.data?.pages ?? [];

  const current = threadPages
    .flatMap((page) => page.threads)
    .filter(({ isOutdated, line }) => line !== null || !isOutdated);

  const byPath = Map.groupBy(current, (thread) => thread.path);

  const loadedThreads = threadPages.reduce(
    (count, page) => count + page.threads.length,
    0
  );

  const hiddenThreads =
    !moreThreads && threadPages.at(-1)?.cursor
      ? (threadPages.at(-1)?.total ?? 0) - loadedThreads
      : 0;

  return { byPath, hiddenThreads, threadQuery };
}

function FilesInOrder({
  before,
  failure,
  files,
  headSha,
  order,
  query,
  renderFile,
}: {
  before: ReactNode;
  failure: ReactNode;
  files: CodePullRequestFile[];
  headSha: string;
  order: ReadingOrderQuery;
  query: UseInfiniteQueryResult;
  renderFile: (file: CodePullRequestFile) => ReactNode;
}) {
  const { fetchNextPage, hasNextPage, isError, isFetching } = query;

  // Each step needs its files, so this order reads all pages.
  useEffect(() => {
    if (hasNextPage && !isFetching && !isError) {
      void fetchNextPage();
    }
  }, [fetchNextPage, hasNextPage, isError, isFetching]);

  if (failure && (hasNextPage || files.length === 0)) {
    return failure;
  }

  if (order.isError) {
    return (
      <Message
        alert
        busy={order.isFetching}
        onRetry={() => void order.refetch()}
        text={formatError(order.error)}
      />
    );
  }

  if (!order.data || hasNextPage) {
    return <FilesLoading />;
  }

  return (
    <>
      {before}
      <ReadingSteps
        files={files}
        headSha={headSha}
        key={headSha}
        renderFile={renderFile}
        steps={order.data.steps}
      />
      {failure}
    </>
  );
}

export function PullRequestFiles({
  act,
  order,
  path,
  pullRequest,
  scroller,
}: {
  act: Act;
  /** The order to read the files in; null shows them by folder. */
  order: ReadingOrderQuery | null;
  path: string;
  pullRequest: CodePullRequestDetail;
  scroller: HTMLElement;
}) {
  const { changedFiles, headSha, number, url } = pullRequest;

  const wantMore = useRef(false);
  const fileState = useState<Record<string, boolean>>({});

  const reloading =
    useIsMutating({
      mutationKey: queryKeys.codePullRequestReload(path, number),
    }) > 0;

  const { byPath, hiddenThreads, threadQuery } = useFileThreads(
    path,
    number,
    reloading
  );

  const query = useInfiniteQuery({
    getNextPageParam: (
      _last: CodePullRequestFile[],
      pages: CodePullRequestFile[][]
    ) =>
      pages.length * FILES_PER_PAGE < changedFiles && pages.length < MAX_PAGES
        ? pages.length + 1
        : undefined,
    initialPageParam: 1,
    queryFn: ({ pageParam, signal }) =>
      readFiles(path, number, pageParam, signal),
    queryKey: queryKeys.codePullRequestFiles(path, number, headSha),
    staleTime: 5 * 60_000,
  });

  const {
    fetchNextPage: fetchFiles,
    hasNextPage: moreFiles,
    isError: filesFailed,
    isFetching: fetchingFiles,
  } = query;

  useEffect(() => {
    if (wantMore.current && !fetchingFiles) {
      wantMore.current = false;

      if (moreFiles && !filesFailed) {
        void fetchFiles();
      }
    }
  }, [fetchFiles, fetchingFiles, filesFailed, moreFiles]);

  const files = query.data?.pages.flat() ?? [];

  if (query.isPending) {
    return <FilesLoading />;
  }

  const before = (
    <>
      {hiddenThreads > 0 ? (
        <a
          className={cn(
            buttonVariants({ size: "sm", variant: "outline" }),
            "mb-3"
          )}
          href={`${url}/files`}
          rel="noopener noreferrer"
          target="_blank"
        >
          <LinkSquare02Icon aria-hidden />
          {plural(hiddenThreads, "more thread")} on GitHub
        </a>
      ) : null}
      {threadQuery.isError ? (
        <div className="mb-3">
          <Message
            alert
            busy={threadQuery.isFetching}
            onRetry={() =>
              void (threadQuery.hasNextPage
                ? threadQuery.fetchNextPage()
                : threadQuery.refetch())
            }
            text={formatError(threadQuery.error)}
          />
        </div>
      ) : null}
    </>
  );

  const failure = query.isError ? (
    <Message
      alert
      busy={query.isFetching}
      onRetry={() =>
        void (query.hasNextPage ? query.fetchNextPage() : query.refetch())
      }
      text={formatError(query.error)}
    />
  ) : null;

  const renderFile = (file: CodePullRequestFile) => (
    <Patch
      act={act}
      file={file}
      pullRequest={pullRequest}
      threads={byPath.get(file.path) ?? NO_THREADS}
      tinted={order !== null}
    />
  );

  if (order) {
    return (
      <FilesInOrder
        before={before}
        failure={failure}
        files={files}
        headSha={headSha}
        order={order}
        query={query}
        renderFile={renderFile}
      />
    );
  }

  const canLoad = query.hasNextPage && !query.isError;

  const more = canLoad ? (
    <Button
      disabled={query.isFetchingNextPage}
      onClick={() => void query.fetchNextPage()}
      size="sm"
      type="button"
      variant="outline"
    >
      Show more files
    </Button>
  ) : null;

  return (
    <PullRequestFileViewer
      after={
        <>
          {query.isFetchingNextPage ? (
            <div className="space-y-3" role="status">
              <span className="sr-only">Loading files…</span>
              <div className="skeleton-shimmer h-40 rounded-xl" />
            </div>
          ) : null}
          {failure}
          {files.length === 0 && !query.isError ? (
            <Message text="No changed files" />
          ) : null}
        </>
      }
      before={before}
      fileState={fileState}
      files={files}
      more={more}
      onEndReached={() => {
        if (!canLoad) {
          return;
        }

        if (query.isFetching) {
          wantMore.current = true;
        } else {
          void query.fetchNextPage();
        }
      }}
      renderFile={renderFile}
      scroller={scroller}
      threads={byPath}
    />
  );
}

const NO_THREADS_BY_PATH = new Map<string, CodePullRequestThread[]>();

export function PullRequestFileViewer({
  after,
  before,
  files,
  fileState,
  more,
  onEndReached,
  renderFile,
  scroller,
  threads = NO_THREADS_BY_PATH,
}: {
  after?: ReactNode;
  before?: ReactNode;
  files: CodePullRequestFile[];
  fileState?: [
    Record<string, boolean>,
    Dispatch<SetStateAction<Record<string, boolean>>>,
  ];
  more?: ReactNode;
  onEndReached?: () => void;
  renderFile: (file: CodePullRequestFile) => ReactNode;
  scroller: HTMLElement;
  threads?: Map<string, CodePullRequestThread[]>;
}) {
  const ownFileState = useState<Record<string, boolean>>({});
  const [toggled, setToggled] = fileState ?? ownFileState;
  const list = useRef<VirtuosoHandle>(null);
  const box = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  const isOpen = (file: CodePullRequestFile) => toggled[file.path] ?? true;

  function jumpTo(file: string) {
    const index = files.findIndex(({ path }) => path === file);

    setToggled((files) => ({ ...files, [file]: true }));

    clearTimeout(timer.current);

    if (index < 0) {
      return;
    }

    let step = 0;
    let still = 0;

    const settle = () => {
      const card = box.current?.querySelector(`[data-index="${index}"]`);

      const drift = card
        ? card.getBoundingClientRect().top -
          scroller.getBoundingClientRect().top
        : null;

      if (drift === null) {
        list.current?.scrollToIndex({ align: "start", index });
      } else if (Math.abs(drift) >= 1) {
        scroller.scrollTop += drift;
      }

      still = drift !== null && Math.abs(drift) < 1 ? still + 1 : 0;
      step += 1;

      if (still < SETTLE_STILL && step < SETTLE_TRIES) {
        timer.current = setTimeout(settle, SETTLE_MS);
      }
    };

    list.current?.scrollToIndex({ align: "start", index });
    timer.current = setTimeout(settle, SETTLE_MS);
  }

  return (
    <div
      className={cn(
        "grid items-start gap-5",
        files.length > 0 && "@4xl:grid-cols-[14.5rem_minmax(0,1fr)]"
      )}
    >
      {files.length > 0 ? (
        <FileList files={files} more={more} onPick={jumpTo} threads={threads} />
      ) : null}
      <div className="min-w-0">
        {before}
        <div ref={box}>
          <Virtuoso
            components={{ ScrollSeekPlaceholder: Placeholder }}
            computeItemKey={(_index, file) => file.path}
            customScrollParent={scroller}
            data={files}
            endReached={onEndReached}
            increaseViewportBy={800}
            itemContent={(_index, file) => {
              const open = isOpen(file);

              return (
                <div className="pb-3">
                  <FileCard
                    file={file}
                    onToggle={() =>
                      setToggled((files) => ({ ...files, [file.path]: !open }))
                    }
                    open={open}
                  >
                    {open ? renderFile(file) : null}
                  </FileCard>
                </div>
              );
            }}
            ref={list}
            scrollSeekConfiguration={{
              enter: (velocity) => Math.abs(velocity) > 3000,
              exit: (velocity) => Math.abs(velocity) < 200,
            }}
          />
        </div>
        {after}
      </div>
    </div>
  );
}

function FileCard({
  children,
  file,
  onToggle,
  open,
}: {
  children: ReactNode;
  file: CodePullRequestFile;
  onToggle: () => void;
  open: boolean;
}) {
  return (
    <section className="overflow-hidden rounded-xl border bg-card">
      <button
        aria-expanded={open}
        className="flex w-full items-center gap-2.5 px-4 py-2.5 text-left text-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        onClick={onToggle}
        type="button"
      >
        <ArrowDown01Icon
          aria-hidden
          className={cn(
            "size-4 shrink-0 text-muted-foreground",
            open && "rotate-180"
          )}
        />
        <span className="min-w-0 flex-1 truncate font-mono" title={file.path}>
          {file.previousPath
            ? `${file.previousPath} → ${file.path}`
            : file.path}
        </span>
        <span className="shrink-0 tabular-nums">
          <Changes additions={file.additions} deletions={file.deletions} />
        </span>
      </button>
      {open ? <div className="border-t">{children}</div> : null}
    </section>
  );
}

type Hunk = ReturnType<typeof buildPatchHunks>[number];

type Side = CodePullRequestThread["side"];

interface Target {
  key: string;
  line: number;
  side: Side;
}

function toTarget({ cur, old, type }: Hunk["rows"][number]): Target | null {
  const side = type === "del" ? "left" : "right";
  const line = side === "left" ? old : cur;

  return line == null ? null : { key: lineName(side, line), line, side };
}

function lineName(side: Side, line: number) {
  return `${side === "left" ? "L" : "R"}${line}`;
}

function splitHunk(
  { rows }: Hunk,
  threads: CodePullRequestThread[],
  openLines: string[]
) {
  const parts: {
    rows: Hunk["rows"];
    target: Target | null;
    threads: CodePullRequestThread[];
  }[] = [];

  let start = 0;

  const opened = new Set(openLines);

  for (const [index, row] of rows.entries()) {
    const here = threads.filter(
      ({ line, side }) =>
        line !== null && line === (side === "left" ? row.old : row.cur)
    );

    const target = toTarget(row);
    const open = target !== null && opened.has(target.key);

    if (here.length > 0 || open) {
      parts.push({
        rows: rows.slice(start, index + 1),
        target: open ? target : null,
        threads: here,
      });
      start = index + 1;
    }
  }

  if (start < rows.length) {
    parts.push({ rows: rows.slice(start), target: null, threads: [] });
  }

  return parts;
}

function LineThread({
  act,
  canComment,
  thread,
}: {
  act: Act;
  canComment: boolean;
  thread: CodePullRequestThread;
}) {
  const [open, setOpen] = useKeptFlag(
    `file-open:${thread.id}:${thread.isResolved}`,
    !thread.isResolved
  );

  return (
    <details
      className={LINE_CARD}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      open={open}
    >
      <summary className="cursor-pointer px-3 py-2 text-muted-foreground text-sm">
        {thread.line === null
          ? "Comment on file"
          : `Comment on line ${lineName(thread.side, thread.line)}`}
        {thread.isResolved ? (
          <span className="ml-2 inline-flex align-middle">
            <ThreadBadge state="resolved" />
          </span>
        ) : null}
      </summary>
      <div className="border-t p-3">
        <Thread act={act} canComment={canComment} thread={thread} />
      </div>
    </details>
  );
}

function Patch({
  act,
  file,
  pullRequest,
  threads,
  tinted,
}: {
  act: Act;
  file: CodePullRequestFile;
  pullRequest: CodePullRequestDetail;
  threads: CodePullRequestThread[];
  tinted: boolean;
}) {
  const { can, headSha, url } = pullRequest;

  const [openLines, setOpenLines] = useKeptLines(`lines:${file.path}`);

  const parsed = useMemo(
    () => (file.patch === null ? null : buildPatchHunks(file.patch)),
    [file.patch]
  );

  const hunks = parsed?.map((hunk) => ({
    header: hunk.header,
    parts: splitHunk(hunk, threads, openLines),
  }));

  const placed = new Set(
    hunks?.flatMap(({ parts }) =>
      parts.flatMap((part) => part.threads.map(({ id }) => id))
    )
  );

  function openLine(row: Hunk["rows"][number]) {
    const key = toTarget(row)?.key;

    if (key && !openLines.includes(key)) {
      setOpenLines((lines) => [...lines, key]);
    }
  }

  const without = (key: string) => (lines: string[]) =>
    lines.filter((line) => line !== key);

  const closeLine = (key: string) => setOpenLines(without(key));

  const renderThread = (thread: CodePullRequestThread) => (
    <LineThread
      act={act}
      canComment={can.comment}
      key={`${thread.id}:${thread.isResolved}`}
      thread={thread}
    />
  );

  return (
    <>
      {hunks?.map(({ header, parts }) => (
        <PullRequestDiffHunk header={header} key={header} tinted={tinted}>
          {parts.flatMap(({ rows, target, threads: here }) => [
            <FileDiff
              key={`${rows[0]?.old}:${rows[0]?.cur}`}
              newFile={file.status === "added"}
              onComment={can.comment ? openLine : undefined}
              rows={rows}
              variant={tinted ? "tinted" : "stripe"}
              wrap={tinted}
            />,
            ...here.map(renderThread),
            target ? (
              <div className={cn(LINE_CARD, "p-3")} key={target.key}>
                <TextForm
                  keep={`line:${file.path}:${target.key}`}
                  label={`Comment on line ${target.key}`}
                  onCancel={() => closeLine(target.key)}
                  onSend={async (body) => {
                    await act({
                      action: "line-comment",
                      body,
                      file: file.path,
                      headSha,
                      line: target.line,
                      side: target.side,
                    });
                    closeLine(target.key);
                  }}
                  showLabel
                  submitLabel="Comment"
                />
              </div>
            ) : null,
          ])}
        </PullRequestDiffHunk>
      ))}
      {threads.filter(({ id }) => !placed.has(id)).map(renderThread)}
      <PullRequestDiffNotice file={file} url={`${url}/files`} />
    </>
  );
}

export function PullRequestDiffHunk({
  children,
  header,
  tinted = false,
}: {
  children: ReactNode;
  header: string;
  tinted?: boolean;
}) {
  return (
    <div>
      <p
        className={cn(
          "truncate px-4 py-1 font-mono text-xs sm:pl-20",
          tinted
            ? "bg-diff-hunk-bg text-diff-hunk"
            : "bg-muted text-muted-foreground"
        )}
      >
        {header}
      </p>
      {children}
    </div>
  );
}

function missingDiffLabel({
  additions,
  deletions,
  empty,
  status,
}: CodePullRequestFile) {
  if (additions + deletions > 0) {
    return "Diff too large.";
  }

  if (status === "renamed") {
    return "File renamed without changes.";
  }

  if (empty) {
    return "Empty file.";
  }

  return ["added", "modified", "removed"].includes(status)
    ? "Binary file not shown."
    : "No text diff.";
}

export function PullRequestDiffNotice({
  file,
  url,
}: {
  file: CodePullRequestFile;
  url: string | null;
}) {
  if (file.patch && !file.cut) {
    return null;
  }

  return (
    <p className="flex flex-wrap gap-1 px-4 py-6 text-muted-foreground text-sm">
      {file.patch ? "Diff cut." : missingDiffLabel(file)}
      {url ? <GithubLink href={url}>View on GitHub</GithubLink> : null}
    </p>
  );
}
