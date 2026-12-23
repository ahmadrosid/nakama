import type { CodeIssueDetail } from "@nakama/core/contract";
import { cn } from "@nakama/ui/utils";
import { CheckmarkCircle02Icon, RecordIcon } from "hugeicons-react";
import { formatSessionRelativeTime } from "@/lib/chat-history";
import { EditableTitle } from "@/pages/CodeGithubForms";
import { Avatar } from "@/pages/CodeGithubParts";
import { type Act, REASONS } from "@/pages/code-issue.shared";

const STATES = {
  closed: { icon: CheckmarkCircle02Icon, label: "Closed" },
  open: { icon: RecordIcon, label: "Open" },
} as const;

export function Summary({ act, issue }: { act: Act; issue: CodeIssueDetail }) {
  const { state } = issue;
  const { icon: Icon, label } = STATES[state];

  const time =
    state === "closed" ? (issue.closedAt ?? issue.updatedAt) : issue.createdAt;

  return (
    <div className="space-y-2">
      <EditableTitle
        canEdit={issue.can.edit}
        onSave={(title) => act({ action: "edit", title })}
        title={issue.title}
      />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-muted-foreground text-sm">
        <span
          className={cn(
            "inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium text-xs",
            state === "closed"
              ? "bg-muted text-muted-foreground"
              : "bg-primary/10 text-primary"
          )}
        >
          <Icon aria-hidden className="size-3.5" />
          {label}
          {state === "closed" && issue.stateReason
            ? ` as ${REASONS[issue.stateReason]}`
            : ""}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Avatar name={issue.author} />
          {issue.author}
        </span>
        <time
          className="text-xs"
          dateTime={time}
          title={new Date(time).toLocaleString()}
        >
          {state === "closed" ? "closed " : "opened "}
          {formatSessionRelativeTime(time)}
        </time>
        <span className="text-xs tabular-nums">
          {issue.comments} {issue.comments === 1 ? "comment" : "comments"}
        </span>
      </div>
    </div>
  );
}
