import type { CodeIssue, CodeIssueDetail } from "@nakama/core/contract";
import { cn } from "@nakama/ui/utils";
import { CheckmarkCircle02Icon, RecordIcon } from "hugeicons-react";
import { formatSessionRelativeTime } from "@/lib/chat-history";
import { EditableTitle, Title } from "@/pages/CodeGithubForms";
import { Avatar } from "@/pages/CodeGithubParts";
import { type Act, REASONS } from "@/pages/code-issue.shared";

const STATES = {
  closed: {
    className: "bg-muted text-muted-foreground",
    icon: CheckmarkCircle02Icon,
    label: "Closed",
  },
  open: {
    className: "bg-emerald-600/10 text-emerald-700 dark:text-emerald-400",
    icon: RecordIcon,
    label: "Open",
  },
} as const;

export function Summary({ act, issue }: { act: Act; issue: CodeIssueDetail }) {
  const { state } = issue;

  const time =
    state === "closed" ? (issue.closedAt ?? issue.updatedAt) : issue.updatedAt;

  return (
    <div className="space-y-2">
      <EditableTitle
        canEdit={issue.can.edit}
        onSave={(title) => act({ action: "edit", title })}
        title={issue.title}
      />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-muted-foreground text-sm">
        <StateAndAuthor issue={issue} />
        <time
          className="text-xs"
          dateTime={time}
          title={new Date(time).toLocaleString()}
        >
          {state === "closed" ? "closed " : "updated "}
          {formatSessionRelativeTime(time)}
        </time>
        <span className="text-xs tabular-nums">
          {issue.comments} {issue.comments === 1 ? "comment" : "comments"}
        </span>
      </div>
    </div>
  );
}

/** The title and state from the list, with no actions. */
export function ListedSummary({ issue }: { issue: CodeIssue }) {
  return (
    <div className="space-y-2">
      <Title>{issue.title}</Title>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-muted-foreground text-sm">
        <StateAndAuthor issue={issue} />
      </div>
    </div>
  );
}

function StateAndAuthor({
  issue: { author, state, stateReason },
}: {
  issue: Pick<CodeIssue, "author" | "state" | "stateReason">;
}) {
  const { className, icon: Icon, label } = STATES[state];

  return (
    <>
      <span
        className={cn(
          "inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium text-xs",
          className
        )}
      >
        <Icon aria-hidden className="size-3.5" />
        {label}
        {state === "closed" && stateReason ? ` as ${REASONS[stateReason]}` : ""}
      </span>
      <span className="inline-flex items-center gap-1.5">
        <Avatar name={author} />
        {author}
      </span>
    </>
  );
}
