import type {
  CodePullRequestAction,
  CodePullRequestDetail,
  CodePullRequestMergeMethod,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import {
  ConfirmDialog,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@nakama/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@nakama/ui/dropdown-menu";
import { Input } from "@nakama/ui/input";
import { Spinner } from "@nakama/ui/spinner";
import { Textarea } from "@nakama/ui/textarea";
import { toast } from "@nakama/ui/toast";
import { useMutation } from "@tanstack/react-query";
import {
  ArrowRight02Icon,
  Comment01Icon,
  Copy01Icon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  LinkSquare02Icon,
  MoreHorizontalIcon,
  RefreshIcon,
} from "hugeicons-react";
import { type ReactNode, useState } from "react";
import { formatError } from "@/lib/client";
import {
  KeyTip,
  onFormKeys,
  sendKeys,
  sendShortcut,
} from "@/pages/CodePullRequestThread";

export type Act = (...actions: CodePullRequestAction[]) => Promise<void>;

type ReviewEvent = Extract<
  CodePullRequestAction,
  { action: "review" }
>["event"];

const BODY_MAX_LENGTH = 65_536;

export const MERGE_LABELS: Record<CodePullRequestMergeMethod, string> = {
  merge: "Create a merge commit",
  rebase: "Rebase and merge",
  squash: "Squash and merge",
};

function mergeMethodKey(repository: string) {
  return `nakama-merge-method:${repository}`;
}

export function readMergeMethod({
  mergeMethods,
  repository,
}: CodePullRequestDetail) {
  try {
    const saved = localStorage.getItem(mergeMethodKey(repository));

    return mergeMethods.find((method) => method === saved) ?? mergeMethods[0];
  } catch {
    return mergeMethods[0];
  }
}

function saveMergeMethod(
  repository: string,
  method: CodePullRequestMergeMethod
) {
  try {
    localStorage.setItem(mergeMethodKey(repository), method);
  } catch {}
}

const REVIEW_EVENTS: { event: ReviewEvent; label: string }[] = [
  { event: "comment", label: "Comment" },
  { event: "approve", label: "Approve" },
  { event: "request-changes", label: "Request changes" },
];

const CONFIRMS = {
  close: { label: "Close", title: "Close this pull request?" },
  draft: { label: "Convert", title: "Convert to draft?" },
  ready: { label: "Mark ready", title: "Mark as ready for review?" },
  reopen: { label: "Reopen", title: "Reopen this pull request?" },
} as const;

export type OpenAction =
  | { headSha: string; kind: "merge"; method: CodePullRequestMergeMethod }
  | { headSha: string; kind: "review" }
  | { kind: keyof typeof CONFIRMS };

export function StartSessionButton() {
  return (
    <Button disabled size="sm" type="button" variant="outline">
      <ArrowRight02Icon aria-hidden />
      <span className="max-sm:sr-only">Start session</span>
    </Button>
  );
}

export function PullRequestActions({
  onOpen,
  onRefresh,
  pullRequest,
}: {
  onOpen: (action: OpenAction) => void;
  onRefresh: () => void;
  pullRequest: CodePullRequestDetail;
}) {
  const { can, headSha, isDraft, url } = pullRequest;

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(url);
      toast("Link copied");
    } catch {
      toast("Could not copy link");
    }
  }

  return (
    <>
      {pullRequest.state === "open" && can.comment ? (
        <Button
          onClick={() => onOpen({ headSha, kind: "review" })}
          size="sm"
          type="button"
          variant="outline"
        >
          <Comment01Icon aria-hidden />
          {pullRequest.hasPendingReview ? "Finish review" : "Review"}
        </Button>
      ) : null}
      <StartSessionButton />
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
          <DropdownMenuItem onClick={() => void copyLink()}>
            <Copy01Icon aria-hidden />
            Copy GitHub link
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => window.open(url, "_blank", "noopener")}
          >
            <LinkSquare02Icon aria-hidden />
            Open on GitHub
          </DropdownMenuItem>
          {can.draft ? (
            <DropdownMenuItem
              onClick={() => onOpen({ kind: isDraft ? "ready" : "draft" })}
            >
              {isDraft ? (
                <GitPullRequestIcon aria-hidden />
              ) : (
                <GitPullRequestDraftIcon aria-hidden />
              )}
              {isDraft ? "Ready for review" : "Convert to draft"}
            </DropdownMenuItem>
          ) : null}
          {can.close || can.reopen ? <DropdownMenuSeparator /> : null}
          {can.close ? (
            <DropdownMenuItem
              onClick={() => onOpen({ kind: "close" })}
              variant="destructive"
            >
              <GitPullRequestClosedIcon aria-hidden />
              Close pull request
            </DropdownMenuItem>
          ) : null}
          {can.reopen ? (
            <DropdownMenuItem onClick={() => onOpen({ kind: "reopen" })}>
              <GitPullRequestIcon aria-hidden />
              Reopen pull request
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

export function ActionDialog({
  act,
  onClose,
  open,
  pullRequest,
}: {
  act: Act;
  onClose: () => void;
  open: OpenAction;
  pullRequest: CodePullRequestDetail;
}) {
  if (open.kind === "review") {
    return (
      <ReviewDialog
        act={act}
        canDecide={pullRequest.can.review}
        hasPendingReview={pullRequest.hasPendingReview}
        headSha={open.headSha}
        onClose={onClose}
      />
    );
  }

  const name = `${pullRequest.title} #${pullRequest.number}`;

  if (open.kind === "merge") {
    return (
      <MergeDialog
        act={act}
        headSha={open.headSha}
        method={open.method}
        onClose={onClose}
        pullRequest={pullRequest}
      />
    );
  }

  const { kind } = open;

  return (
    <ConfirmDialog
      confirmLabel={CONFIRMS[kind].label}
      description={name}
      onClose={onClose}
      onConfirm={() => act({ action: kind })}
      title={CONFIRMS[kind].title}
    />
  );
}

const COMMIT_TITLE_MAX_LENGTH = 1000;

function commitDefaults(
  { body, head, number, repository, title }: CodePullRequestDetail,
  method: CodePullRequestMergeMethod
) {
  if (method === "merge") {
    const branch = head.includes(":")
      ? head.replace(":", "/")
      : `${repository.split("/")[0]}/${head}`;

    return {
      message: title,
      title: `Merge pull request #${number} from ${branch}`,
    };
  }

  return { message: body, title: `${title} (#${number})` };
}

function MergeDialog({
  act,
  headSha,
  method,
  onClose,
  pullRequest,
}: {
  act: Act;
  headSha: string;
  method: CodePullRequestMergeMethod;
  onClose: () => void;
  pullRequest: CodePullRequestDetail;
}) {
  const [commit, setCommit] = useState(() =>
    commitDefaults(pullRequest, method)
  );

  const hasMessage = method !== "rebase";

  return (
    <FormDialog
      disabled={hasMessage && !commit.title.trim()}
      onClose={onClose}
      onSubmit={async () => {
        await act({
          action: "merge",
          commitMessage: hasMessage ? commit.message : undefined,
          commitTitle: hasMessage ? commit.title.trim() : undefined,
          headSha,
          method,
        });
        saveMergeMethod(pullRequest.repository, method);
      }}
      submitLabel="Confirm merge"
      title={`Merge into ${pullRequest.base}?`}
    >
      {pullRequest.mergeStatus === "unstable" ? (
        <p className="text-muted-foreground">Some checks are not passing.</p>
      ) : null}
      {hasMessage ? (
        <>
          <label className="grid gap-1.5 font-medium text-sm">
            Commit message
            <Input
              autoFocus
              maxLength={COMMIT_TITLE_MAX_LENGTH}
              onChange={(event) =>
                setCommit({ ...commit, title: event.target.value })
              }
              value={commit.title}
            />
          </label>
          <label className="grid gap-1.5 font-medium text-sm">
            Extended description
            <Textarea
              className="max-h-[40dvh] min-h-28 font-normal"
              maxLength={BODY_MAX_LENGTH}
              onChange={(event) =>
                setCommit({ ...commit, message: event.target.value })
              }
              value={commit.message}
            />
          </label>
        </>
      ) : null}
    </FormDialog>
  );
}

function FormDialog({
  children,
  disabled,
  onClose,
  onSubmit,
  submitLabel,
  title,
}: {
  children: ReactNode;
  disabled: boolean;
  onClose: () => void;
  onSubmit: () => Promise<void>;
  submitLabel: string;
  title: string;
}) {
  // oxlint-disable-next-line react-doctor/query-mutation-missing-invalidation -- act() reloads the pull request after every write.
  const submit = useMutation({ mutationFn: onSubmit, onSuccess: onClose });

  return (
    <Dialog
      onOpenChange={(next) => !(next || submit.isPending) && onClose()}
      open
    >
      <DialogContent
        className="sm:max-w-xl"
        showCloseButton={!submit.isPending}
      >
        <form
          className="grid gap-4"
          onKeyDown={onFormKeys()}
          onSubmit={(event) => {
            event.preventDefault();

            if (!(disabled || submit.isPending)) {
              submit.mutate();
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
          {children}
          {submit.isError ? (
            <p className="text-destructive" role="alert">
              {formatError(submit.error)}
            </p>
          ) : null}
          <DialogFooter>
            <KeyTip keys={["Esc"]}>
              <Button
                aria-keyshortcuts="Escape"
                disabled={submit.isPending}
                onClick={onClose}
                type="button"
                variant="outline"
              >
                Cancel
              </Button>
            </KeyTip>
            <KeyTip keys={sendKeys()}>
              <Button
                aria-keyshortcuts={sendShortcut()}
                disabled={disabled || submit.isPending}
                type="submit"
              >
                {submit.isPending ? <Spinner className="size-4" /> : null}
                {submitLabel}
              </Button>
            </KeyTip>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ReviewDialog({
  act,
  canDecide,
  hasPendingReview,
  headSha,
  onClose,
}: {
  act: Act;
  canDecide: boolean;
  hasPendingReview: boolean;
  headSha: string;
  onClose: () => void;
}) {
  const [body, setBody] = useState("");
  const [event, setEvent] = useState<ReviewEvent>("comment");

  return (
    <FormDialog
      disabled={
        !body.trim() &&
        (event === "request-changes" ||
          (event === "comment" && !hasPendingReview))
      }
      onClose={onClose}
      onSubmit={() => act({ action: "review", body, event, headSha })}
      submitLabel="Submit review"
      title={hasPendingReview ? "Finish review" : "Review"}
    >
      <Textarea
        aria-label="Review comment"
        className="min-h-32"
        maxLength={BODY_MAX_LENGTH}
        onChange={(change) => setBody(change.target.value)}
        value={body}
      />
      {canDecide ? (
        <fieldset className="flex flex-wrap gap-4">
          <legend className="sr-only">Decision</legend>
          {REVIEW_EVENTS.map((option) => (
            <label
              className="flex items-center gap-2 text-sm"
              key={option.event}
            >
              <input
                checked={event === option.event}
                className="accent-primary"
                name="review-event"
                onChange={() => setEvent(option.event)}
                type="radio"
              />
              {option.label}
            </label>
          ))}
        </fieldset>
      ) : null}
    </FormDialog>
  );
}
