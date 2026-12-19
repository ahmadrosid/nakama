import type { CodePullRequestDetail } from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { Textarea } from "@nakama/ui/textarea";
import { cn } from "@nakama/ui/utils";
import { useMutation } from "@tanstack/react-query";
import {
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  PencilEdit02Icon,
} from "hugeicons-react";
import { useState } from "react";
import { formatSessionRelativeTime } from "@/lib/chat-history";
import { formatError } from "@/lib/client";
import type { Act } from "@/pages/CodePullRequestActions";
import { TITLE_MAX_LENGTH } from "@/pages/CodePullRequestDetailPage";
import { Changes } from "@/pages/CodePullRequestsList";
import { Avatar, KeyTip } from "@/pages/CodePullRequestThread";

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
  const { isDraft, state } = pullRequest;
  const draft = isDraft && state === "open";
  const { icon: Icon, label } = STATES[draft ? "draft" : state];

  const time =
    pullRequest.mergedAt ?? pullRequest.closedAt ?? pullRequest.updatedAt;

  return (
    <div className="space-y-2">
      <Title act={act} pullRequest={pullRequest} />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-muted-foreground text-sm">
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
          <Avatar name={pullRequest.author} />
          {pullRequest.author}
        </span>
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

function Title({
  act,
  pullRequest: { can, title },
}: {
  act: Act;
  pullRequest: CodePullRequestDetail;
}) {
  const [draft, setDraft] = useState<string | null>(null);

  // oxlint-disable-next-line react-doctor/query-mutation-missing-invalidation -- act() reloads the pull request after every write.
  const save = useMutation({
    mutationFn: (text: string) => act({ action: "edit", title: text }),
    onSuccess: () => setDraft(null),
  });

  if (draft === null) {
    return (
      <div className="flex items-start gap-3">
        <h1 className="min-w-0 flex-1 break-words font-semibold text-foreground text-xl tracking-tight">
          {title}
        </h1>
        {can.edit ? (
          <Button
            aria-label="Edit title"
            className="shrink-0"
            onClick={() => {
              save.reset();
              setDraft(title);
            }}
            size="icon-sm"
            type="button"
            variant="ghost"
          >
            <PencilEdit02Icon aria-hidden />
          </Button>
        ) : null}
      </div>
    );
  }

  const text = draft.trim();
  const disabled = save.isPending || !text || text === title;

  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();

        if (!disabled) {
          save.mutate(text);
        }
      }}
    >
      <div className="flex items-start gap-1.5">
        <Textarea
          aria-label="Title"
          autoFocus
          className="-my-px -ml-[9px] min-h-7 min-w-0 flex-1 resize-none px-2 py-0 font-semibold text-xl tracking-tight md:text-xl"
          disabled={save.isPending}
          maxLength={TITLE_MAX_LENGTH}
          onChange={(event) =>
            setDraft(event.target.value.replaceAll("\n", " "))
          }
          onFocus={({ currentTarget }) => {
            currentTarget.setSelectionRange(
              currentTarget.value.length,
              currentTarget.value.length
            );
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) {
              return;
            }

            if (event.key === "Enter") {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            } else if (event.key === "Escape" && !save.isPending) {
              setDraft(null);
            }
          }}
          rows={1}
          value={draft}
        />
        <KeyTip keys={["Esc"]}>
          <Button
            aria-keyshortcuts="Escape"
            disabled={save.isPending}
            onClick={() => setDraft(null)}
            size="sm"
            type="button"
            variant="ghost"
          >
            Cancel
          </Button>
        </KeyTip>
        <KeyTip keys={["Enter"]}>
          <Button
            aria-keyshortcuts="Enter"
            disabled={disabled}
            size="sm"
            type="submit"
          >
            Save
          </Button>
        </KeyTip>
      </div>
      {save.isError ? (
        <p className="text-destructive text-sm" role="alert">
          {formatError(save.error)}
        </p>
      ) : null}
    </form>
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
