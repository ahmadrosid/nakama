import type {
  CodePullRequestConversationResponse,
  CodePullRequestDetail,
  CodePullRequestThread,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { buttonVariants } from "@nakama/ui/button-variants";
import { Textarea } from "@nakama/ui/textarea";
import { cn } from "@nakama/ui/utils";
import {
  useInfiniteQuery,
  useIsMutating,
  useMutation,
} from "@tanstack/react-query";
import {
  ArrowDown01Icon,
  LinkSquare02Icon,
  PencilEdit02Icon,
} from "hugeicons-react";
import { useEffect, useId, useState } from "react";
import { Virtuoso } from "react-virtuoso";
import { buildPatchHunks, FileDiff } from "@/components/file-diff";
import { formatSessionRelativeTime } from "@/lib/chat-history";
import { client, formatError } from "@/lib/client";
import { queryKeys } from "@/lib/query-keys";
import type { Act } from "@/pages/CodePullRequestActions";
import {
  Bubble,
  KeyTip,
  Markdown,
  TextForm,
  Thread,
  ThreadBadge,
  useKeptFlag,
} from "@/pages/CodePullRequestThread";
import {
  onFormKeys,
  requireReady,
  sendKeys,
  sendShortcut,
} from "@/pages/code-pull-request.shared";

const COMMENT_MAX_LENGTH = 65_536;

const FIRST_PAGE: string | null = null;

const MAX_PAGES = 50;

const KINDS = {
  approved: (
    <span className="text-emerald-600 dark:text-emerald-400">approved</span>
  ),
  "changes-requested": (
    <span className="text-destructive">requested changes</span>
  ),
  comment: null,
  dismissed: <span>review dismissed</span>,
  reviewed: <span>reviewed</span>,
} as const;

export function useConversation(path: string, number: number) {
  return useInfiniteQuery({
    getNextPageParam: (
      page: CodePullRequestConversationResponse,
      pages: CodePullRequestConversationResponse[]
    ) => (pages.length < MAX_PAGES ? page.cursor : null),
    initialPageParam: FIRST_PAGE,
    queryFn: async ({ pageParam, signal }) => {
      const page = await client.listCodePullRequestConversation(
        path,
        number,
        pageParam,
        signal
      );

      requireReady(
        path,
        number,
        page.status,
        "GitHub did not send the conversation."
      );

      return page;
    },
    queryKey: queryKeys.codePullRequestConversation(path, number),
    staleTime: 60_000,
  });
}

export function PullRequestConversation({
  act,
  draft,
  onDraftChange,
  path,
  pullRequest,
  scroller,
}: {
  act: Act;
  draft: string;
  onDraftChange: (draft: string) => void;
  path: string;
  pullRequest: CodePullRequestDetail;
  scroller: HTMLElement;
}) {
  const { can, number, url } = pullRequest;

  const query = useConversation(path, number);

  const { fetchNextPage, hasNextPage, isFetching } = query;
  const failed = query.isError;

  const reloading =
    useIsMutating({
      mutationKey: queryKeys.codePullRequestReload(path, number),
    }) > 0;

  useEffect(() => {
    if (hasNextPage && !isFetching && !failed && !reloading) {
      void fetchNextPage();
    }
  }, [failed, fetchNextPage, hasNextPage, isFetching, reloading]);

  const pages = query.data?.pages ?? [];
  const items = pages.flatMap((page) => page.items);
  const cut = !hasNextPage && Boolean(pages.at(-1)?.cursor);

  return (
    <div className="space-y-5">
      <Description act={act} pullRequest={pullRequest} />
      {items.length > 0 ? (
        <Virtuoso
          components={{ ScrollSeekPlaceholder: Placeholder }}
          computeItemKey={(_index, item) =>
            item.kind === "event" ? item.event.id : item.thread.id
          }
          customScrollParent={scroller}
          data={items}
          defaultItemHeight={120}
          increaseViewportBy={800}
          itemContent={(index, item) => (
            <div className={cn(index > 0 && "pt-5")}>
              {item.kind === "event" ? (
                <Bubble comment={item.event} note={KINDS[item.event.kind]} />
              ) : (
                <ConversationThread
                  act={act}
                  canComment={can.comment}
                  thread={item.thread}
                />
              )}
            </div>
          )}
          scrollSeekConfiguration={{
            enter: (velocity) => Math.abs(velocity) > 3000,
            exit: (velocity) => Math.abs(velocity) < 200,
          }}
        />
      ) : null}
      {cut ? (
        <a
          className={buttonVariants({ size: "sm", variant: "outline" })}
          href={url}
          rel="noopener noreferrer"
          target="_blank"
        >
          <LinkSquare02Icon aria-hidden />
          More on GitHub
        </a>
      ) : null}
      {failed ? (
        <div className="flex items-center gap-3 text-sm" role="alert">
          <span className="text-destructive">{formatError(query.error)}</span>
          <Button
            disabled={isFetching}
            onClick={() =>
              void (hasNextPage ? fetchNextPage() : query.refetch())
            }
            size="sm"
            type="button"
            variant="outline"
          >
            Try again
          </Button>
        </div>
      ) : null}
      {!failed && (query.isPending || hasNextPage) ? (
        <div className="space-y-3" role="status">
          <span className="sr-only">Loading conversation…</span>
          <div className="skeleton-shimmer h-20 rounded-xl" />
          <div className="skeleton-shimmer h-20 rounded-xl" />
        </div>
      ) : null}
      {can.comment ? (
        <CommentBox act={act} draft={draft} onDraftChange={onDraftChange} />
      ) : null}
    </div>
  );
}

function Placeholder({ height, index }: { height: number; index: number }) {
  return (
    <div className={cn(index > 0 && "pt-5")} style={{ height }}>
      <div className="skeleton-shimmer h-full rounded-xl" />
    </div>
  );
}

function Description({
  act,
  pullRequest,
}: {
  act: Act;
  pullRequest: CodePullRequestDetail;
}) {
  const { author, body, can, createdAt, lastEditedAt } = pullRequest;
  const [editing, setEditing] = useState(false);
  const time = lastEditedAt ?? createdAt;

  return (
    <section
      aria-label="Description"
      className="overflow-hidden rounded-xl border bg-card"
    >
      <header className="flex min-h-11 items-center gap-2 border-b py-1.5 pr-2 pl-4 text-sm">
        <span className="truncate font-semibold">{author}</span>
        <time
          className="min-w-0 flex-1 truncate text-muted-foreground"
          dateTime={time}
          title={new Date(time).toLocaleString()}
        >
          {lastEditedAt ? "updated" : "opened"}{" "}
          {formatSessionRelativeTime(time)}
        </time>
        {can.edit && !editing ? (
          <Button
            aria-label="Edit description"
            onClick={() => setEditing(true)}
            size="icon-sm"
            type="button"
            variant="ghost"
          >
            <PencilEdit02Icon aria-hidden />
          </Button>
        ) : null}
      </header>
      <div className="px-4 py-3">
        {editing ? (
          <TextForm
            className="max-h-[60dvh] min-h-40"
            initial={body}
            label="Description"
            onCancel={() => setEditing(false)}
            onSend={async (text) => {
              await act({ action: "edit", body: text });
              setEditing(false);
            }}
            optional
            submitLabel="Save"
          />
        ) : null}
        {!editing && body.trim() ? <Markdown>{body}</Markdown> : null}
        {editing || body.trim() ? null : (
          <p className="text-muted-foreground text-sm">No description</p>
        )}
      </div>
    </section>
  );
}

function Snippet({ id, patch }: { id?: string; patch: string }) {
  return (
    <div className="mt-1 mb-2 overflow-hidden rounded-[4px] border" id={id}>
      {buildPatchHunks(patch).map(({ header, rows }) => (
        <FileDiff key={header} rows={rows} />
      ))}
    </div>
  );
}

const PLACE =
  "inline-flex min-w-0 max-w-full items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 font-mono text-foreground text-xs";

function ConversationThread({
  act,
  canComment,
  thread,
}: {
  act: Act;
  canComment: boolean;
  thread: CodePullRequestThread;
}) {
  const { id, isOutdated, isResolved, line, path, snippet } = thread;
  const [showCode, setShowCode] = useKeptFlag(`code:${id}`, true);
  const [open, setOpen] = useKeptFlag(`conv-open:${id}:${isResolved}`, false);
  const codeId = useId();
  const place = line === null ? path : `${path}:${line}`;

  const placeText = (
    <span className="truncate" title={place}>
      {place}
    </span>
  );

  if (isResolved || isOutdated) {
    return (
      <details
        className="rounded-xl border"
        onToggle={(event) => setOpen(event.currentTarget.open)}
        open={open}
      >
        <summary className="flex cursor-pointer items-center gap-2 px-4 py-2 text-muted-foreground text-sm">
          <ThreadBadge state={isResolved ? "resolved" : "outdated"} />
          <span className={PLACE}>{placeText}</span>
        </summary>
        <div className="border-t p-4">
          <Thread act={act} canComment={canComment} thread={thread}>
            {snippet ? <Snippet patch={snippet} /> : null}
          </Thread>
        </div>
      </details>
    );
  }

  return (
    <Thread
      act={act}
      canComment={canComment}
      note={
        <>
          <span>on</span>
          {snippet ? (
            <button
              aria-controls={codeId}
              aria-expanded={showCode}
              className={cn(
                PLACE,
                "outline-none focus-visible:ring-2 focus-visible:ring-ring"
              )}
              onClick={() => setShowCode(!showCode)}
              type="button"
            >
              {placeText}
              <ArrowDown01Icon
                aria-hidden
                className={cn(
                  "size-3.5 shrink-0 text-muted-foreground",
                  showCode && "rotate-180"
                )}
              />
            </button>
          ) : (
            <span className={PLACE}>{placeText}</span>
          )}
        </>
      }
      thread={thread}
    >
      {snippet && showCode ? <Snippet id={codeId} patch={snippet} /> : null}
    </Thread>
  );
}

function CommentBox({
  act,
  draft,
  onDraftChange,
}: {
  act: Act;
  draft: string;
  onDraftChange: (draft: string) => void;
}) {
  const send = useMutation({
    mutationFn: () => act({ action: "comment", body: draft }),
    onSuccess: () => onDraftChange(""),
  });

  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();

        if (draft.trim() && !send.isPending) {
          send.mutate();
        }
      }}
    >
      <Textarea
        aria-label="Add a comment"
        className="min-h-24"
        disabled={send.isPending}
        maxLength={COMMENT_MAX_LENGTH}
        onChange={(event) => onDraftChange(event.target.value)}
        onKeyDown={onFormKeys()}
        placeholder="Add a comment"
        value={draft}
      />
      {send.isError ? (
        <p className="text-destructive text-sm" role="alert">
          {formatError(send.error)}
        </p>
      ) : null}
      <div className="flex justify-end">
        <KeyTip keys={sendKeys()}>
          <Button
            aria-keyshortcuts={sendShortcut()}
            disabled={!draft.trim() || send.isPending}
            size="sm"
            type="submit"
          >
            Comment
          </Button>
        </KeyTip>
      </div>
    </form>
  );
}
