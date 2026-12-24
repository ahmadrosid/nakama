import type { CodePullRequestDetail } from "@nakama/core/contract";
import { cn } from "@nakama/ui/utils";
import {
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
} from "hugeicons-react";
import { formatSessionRelativeTime } from "@/lib/chat-history";
import { EditableTitle, Title } from "@/pages/CodeGithubForms";
import { Avatar } from "@/pages/CodeGithubParts";
import type { Act } from "@/pages/CodePullRequestActions";
import { Changes } from "@/pages/CodePullRequestsList";
import type { ListedPullRequest } from "@/pages/code-pull-request.shared";

const STATES = {
  closed: { icon: GitPullRequestClosedIcon, label: "Closed" },
  draft: { icon: GitPullRequestDraftIcon, label: "Draft" },
  merged: { icon: GitMergeIcon, label: "Merged" },
  open: { icon: GitPullRequestIcon, label: "Open" },
} as const;

export function Summary({
  act,
  pullRequest,
}: {
  act: Act;
  pullRequest: CodePullRequestDetail;
}) {
  const time =
    pullRequest.mergedAt ?? pullRequest.closedAt ?? pullRequest.updatedAt;

  return (
    <div className="space-y-2">
      <EditableTitle
        canEdit={pullRequest.can.edit}
        onSave={(title) => act({ action: "edit", title })}
        title={pullRequest.title}
      />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-muted-foreground text-sm">
        <StateAndAuthor pullRequest={pullRequest} />
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <Branch name={pullRequest.base} />
          <span aria-label="from">←</span>
          <Branch name={pullRequest.head} />
        </span>
        <span className="text-xs tabular-nums">
          <Changes
            additions={pullRequest.additions}
            deletions={pullRequest.deletions}
          />
        </span>
        <time
          className="text-xs"
          dateTime={time}
          title={new Date(time).toLocaleString()}
        >
          {formatSessionRelativeTime(time)}
        </time>
      </div>
    </div>
  );
}

/** The title and state from the list, with no checks, merge state or actions. */
export function ListedSummary({
  pullRequest,
}: {
  pullRequest: ListedPullRequest;
}) {
  return (
    <div className="space-y-2">
      <Title>{pullRequest.title}</Title>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-muted-foreground text-sm">
        <StateAndAuthor pullRequest={pullRequest} />
      </div>
    </div>
  );
}

function StateAndAuthor({
  pullRequest: { author, isDraft, state },
}: {
  pullRequest: ListedPullRequest;
}) {
  const draft = isDraft && state === "open";
  const { icon: Icon, label } = STATES[draft ? "draft" : state];

  return (
    <>
      <span
        className={cn(
          "inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium text-xs",
          draft || state === "closed"
            ? "bg-muted text-muted-foreground"
            : "bg-primary/10 text-primary"
        )}
      >
        <Icon aria-hidden className="size-3.5" />
        {label}
      </span>
      <span className="inline-flex items-center gap-1.5">
        <Avatar name={author} />
        {author}
      </span>
    </>
  );
}

function Branch({ name }: { name: string }) {
  return (
    <span
      className="max-w-60 truncate rounded-md bg-muted px-1.5 py-0.5 font-mono text-xs"
      title={name}
    >
      {name}
    </span>
  );
}
