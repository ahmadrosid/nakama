import type {
  CodeIssueDetail,
  CodeIssueTimelineItem,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@nakama/ui/tooltip";
import { cn } from "@nakama/ui/utils";
import { useIsMutating } from "@tanstack/react-query";
import {
  CheckmarkCircle02Icon,
  Copy01Icon,
  LinkSquare02Icon,
  PencilEdit02Icon,
  RefreshIcon,
  Tag01Icon,
  UnavailableIcon,
  UserAdd01Icon,
  UserMinus01Icon,
} from "hugeicons-react";
import { useEffect, useState } from "react";
import { Virtuoso } from "react-virtuoso";
import { formatSessionRelativeTime } from "@/lib/chat-history";
import { formatError } from "@/lib/client";
import { queryKeys } from "@/lib/query-keys";
import { CommentBox } from "@/pages/CodeGithubForms";
import { Avatar, GithubLink, PullRequestPill } from "@/pages/CodeGithubParts";
import { Markdown } from "@/pages/CodeMarkdown";
import { ScrollSeekPlaceholder } from "@/pages/CodePullRequestConversation";
import { TextForm, useKeptText } from "@/pages/CodePullRequestThread";
import { type Act, REASONS, type useTimeline } from "@/pages/code-issue.shared";
import { SCROLL_SEEK } from "@/pages/code-pull-request.shared";

const TIMELINE_EVENTS = {
  assigned: { icon: UserAdd01Icon, note: "assigned", tip: "Assigned" },
  closed: { icon: CheckmarkCircle02Icon, note: "closed this", tip: "Closed" },
  labeled: { icon: Tag01Icon, note: "added a label", tip: "Label added" },
  referenced: {
    icon: LinkSquare02Icon,
    note: "referenced this",
    tip: "Mentioned in a pull request",
  },
  renamed: {
    icon: PencilEdit02Icon,
    note: "renamed this",
    tip: "Title changed",
  },
  reopened: { icon: RefreshIcon, note: "reopened this", tip: "Reopened" },
  unassigned: { icon: UserMinus01Icon, note: "unassigned", tip: "Unassigned" },
  unlabeled: { icon: Tag01Icon, note: "removed a label", tip: "Label removed" },
} as const;

const TIMELINE_ROW = "grid grid-cols-[1.5rem_minmax(0,1fr)] gap-2.5";

export function Conversation({
  act,
  issue,
  path,
  scroller,
  timeline,
}: {
  act: Act;
  issue: CodeIssueDetail;
  path: string;
  scroller: HTMLElement | null;
  timeline: ReturnType<typeof useTimeline>;
}) {
  const { fetchNextPage, hasNextPage, isFetching } = timeline;
  const [draft, setDraft] = useKeptText("comment");
  const failed = timeline.isError && !isFetching;

  const reloading =
    useIsMutating({
      mutationKey: queryKeys.codeIssueTimelineReload(path, issue.number),
    }) > 0;

  useEffect(() => {
    if (hasNextPage && !isFetching && !failed && !reloading) {
      void fetchNextPage();
    }
  }, [failed, fetchNextPage, hasNextPage, isFetching, reloading]);

  const pages = timeline.data?.pages ?? [];
  const items = pages.flatMap((page) => page.items);
  const cut = !hasNextPage && Boolean(pages.at(-1)?.cursor);

  return (
    <div className="space-y-5">
      <Description act={act} issue={issue} />
      {items.length > 0 && scroller ? (
        <Virtuoso
          components={{ ScrollSeekPlaceholder }}
          computeItemKey={(_index, item) => itemKey(item)}
          customScrollParent={scroller}
          data={items}
          defaultItemHeight={120}
          increaseViewportBy={800}
          itemContent={(index, item) => (
            <div className={cn(index > 0 && "pt-5")}>
              <TimelineItem item={item} repository={issue.repository} />
            </div>
          )}
          scrollSeekConfiguration={SCROLL_SEEK}
        />
      ) : null}
      {cut ? <GithubLink href={issue.url}>More on GitHub</GithubLink> : null}
      {failed ? (
        <div className="flex items-center gap-3 text-sm" role="alert">
          <span className="text-destructive">
            {formatError(timeline.error)}
          </span>
          <Button
            disabled={isFetching}
            onClick={() =>
              void (hasNextPage ? fetchNextPage() : timeline.refetch())
            }
            size="sm"
            type="button"
            variant="outline"
          >
            Try again
          </Button>
        </div>
      ) : null}
      {!failed && (timeline.isPending || hasNextPage) ? (
        <TimelineLoading />
      ) : null}
      {issue.can.comment ? (
        <CommentBox
          draft={draft}
          onDraftChange={setDraft}
          onSend={(body) => act({ action: "comment", body })}
        />
      ) : null}
    </div>
  );
}

function itemKey(item: CodeIssueTimelineItem) {
  return item.kind === "comment" ? item.comment.id : item.id;
}

function TimelineLoading() {
  return (
    <div className="space-y-3" role="status">
      <span className="sr-only">Loading the timeline…</span>
      <div className="skeleton-shimmer h-20 rounded-xl" />
      <div className="skeleton-shimmer h-20 rounded-xl" />
    </div>
  );
}

function Description({ act, issue }: { act: Act; issue: CodeIssueDetail }) {
  const { author, body, can, createdAt, updatedAt } = issue;
  const [editing, setEditing] = useState(false);

  return (
    <section
      aria-label="Description"
      className="overflow-hidden rounded-xl border bg-card"
    >
      <header className="flex min-h-11 items-center gap-2 border-b py-1.5 pr-2 pl-4 text-sm">
        <span className="truncate font-semibold">{author}</span>
        <time
          className="min-w-0 flex-1 truncate text-muted-foreground"
          dateTime={createdAt}
          title={new Date(createdAt).toLocaleString()}
        >
          opened {formatSessionRelativeTime(createdAt)}
        </time>
        <span
          className="truncate text-muted-foreground text-xs"
          title={new Date(updatedAt).toLocaleString()}
        >
          updated {formatSessionRelativeTime(updatedAt)}
        </span>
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
        {editing || body.trim() ? null : (
          <p className="text-muted-foreground text-sm">No description</p>
        )}
        {!editing && body.trim() ? <Markdown>{body}</Markdown> : null}
      </div>
    </section>
  );
}

const NOTE =
  "inline-flex min-w-0 max-w-full items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 font-mono text-foreground text-xs";

type TimelineEvent = Exclude<CodeIssueTimelineItem, { kind: "comment" }>;

function eventIcon(item: TimelineEvent) {
  if (item.kind === "closed" && item.stateReason === "not-planned") {
    return UnavailableIcon;
  }

  if (item.kind === "closed" && item.stateReason === "duplicate") {
    return Copy01Icon;
  }

  return TIMELINE_EVENTS[item.kind].icon;
}

function eventTip(item: TimelineEvent) {
  if (item.kind === "referenced" && !item.pullRequest) {
    return "Mentioned";
  }

  const { tip } = TIMELINE_EVENTS[item.kind];

  return item.kind === "closed" && item.stateReason
    ? `${tip} as ${REASONS[item.stateReason]}`
    : tip;
}

function EventIcon({ item }: { item: TimelineEvent }) {
  const Icon = eventIcon(item);

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            className={cn(
              "flex size-6 items-center justify-center rounded-full bg-muted text-muted-foreground",
              item.kind === "closed" &&
                Icon === CheckmarkCircle02Icon &&
                "text-violet-600 dark:text-violet-400",
              item.kind === "reopened" &&
                "text-emerald-600 dark:text-emerald-400"
            )}
          />
        }
      >
        <Icon aria-hidden className="size-3.5" />
      </TooltipTrigger>
      <TooltipContent>{eventTip(item)}</TooltipContent>
    </Tooltip>
  );
}

function EventDetail({ item }: { item: TimelineEvent }) {
  switch (item.kind) {
    case "labeled":
    case "unlabeled":
      return (
        <span className={NOTE}>
          <span
            aria-hidden
            className="size-2 shrink-0 rounded-full"
            style={{ backgroundColor: `#${item.color ?? "999999"}` }}
          />
          <span className="truncate">{item.name}</span>
        </span>
      );
    case "assigned":
    case "unassigned":
      return <span className={NOTE}>{item.name}</span>;
    case "closed":
      return item.stateReason ? (
        <span className="text-xs">as {REASONS[item.stateReason]}</span>
      ) : null;
    case "renamed":
      return (
        <span className="min-w-0 truncate text-foreground">{item.title}</span>
      );
    default:
      return null;
  }
}

function TimelineItem({
  item,
  repository,
}: {
  item: CodeIssueTimelineItem;
  repository: string;
}) {
  if (item.kind === "comment") {
    return <Comment item={item.comment} />;
  }

  const actor = item.actor ?? "ghost";

  return (
    <article className={TIMELINE_ROW}>
      <EventIcon item={item} />
      <div className="min-w-0">
        <header className="flex min-h-6 flex-wrap items-center gap-x-2 text-muted-foreground text-sm">
          <Avatar className="size-5 text-[10px]" name={actor} />
          <span className="truncate font-semibold text-foreground">
            {actor}
          </span>
          <span>{TIMELINE_EVENTS[item.kind].note}</span>
          <EventDetail item={item} />
          <time
            dateTime={item.createdAt}
            title={new Date(item.createdAt).toLocaleString()}
          >
            {formatSessionRelativeTime(item.createdAt)}
          </time>
        </header>
        {item.kind === "referenced" && item.pullRequest ? (
          <PullRequestPill
            pullRequest={item.pullRequest}
            repository={repository}
            titled
          />
        ) : null}
      </div>
    </article>
  );
}

function Comment({
  item,
}: {
  item: Extract<CodeIssueTimelineItem, { kind: "comment" }>["comment"];
}) {
  return (
    <article className={TIMELINE_ROW}>
      <Avatar name={item.author} />
      <div className="min-w-0">
        <header className="flex min-h-6 flex-wrap items-center gap-x-2 text-muted-foreground text-sm">
          <span className="truncate font-semibold text-foreground">
            {item.author}
          </span>
          <time
            dateTime={item.createdAt}
            title={new Date(item.createdAt).toLocaleString()}
          >
            {formatSessionRelativeTime(item.createdAt)}
          </time>
        </header>
        <div className="mt-1 w-fit max-w-full rounded-2xl rounded-tl-sm bg-muted px-3.5 py-2">
          <Markdown>{item.body}</Markdown>
          {item.cut ? (
            <GithubLink href={item.url}>Read all on GitHub</GithubLink>
          ) : null}
        </div>
      </div>
    </article>
  );
}
