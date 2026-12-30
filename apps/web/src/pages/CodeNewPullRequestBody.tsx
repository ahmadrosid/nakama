import {
  CODE_PULL_REQUEST_ASSIGNEE_LIMIT,
  CODE_PULL_REQUEST_LABEL_LIMIT,
  CODE_PULL_REQUEST_REVIEWER_LIMIT,
  type CodePullRequestCompareResponse,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { AlertCircleIcon, GitBranchIcon, LockIcon } from "hugeicons-react";
import { type ReactNode, useState } from "react";
import { formatError } from "@/lib/client";
import {
  CommitList,
  CompareFiles,
  CompareMessage,
  CompareNotice,
} from "@/pages/CodeCompareView";
import { MarkdownEditor } from "@/pages/CodeMarkdownEditor";
import type { NewPullRequestTab } from "@/pages/CodeNewPullRequestHeader";
import {
  type PeopleToggle,
  PullRequestPeople,
} from "@/pages/CodePullRequestSidePanel";
import { Message } from "@/pages/CodePullRequestsList";
import { StatusBody } from "@/pages/CodePullRequestsPage";
import type {
  ExistingPullRequest,
  NewPullRequestForm,
} from "@/pages/code-new-pull-request.shared";
import type { BranchComparison } from "@/pages/code-new-pull-request-hooks";
import { BODY_MAX_LENGTH } from "@/pages/code-pull-request.shared";

export function NewPullRequestBody({
  body,
  busy,
  children,
  compared,
  form,
  onBody,
  onToggle,
  path,
  selection,
  tab,
}: {
  body: string;
  busy: boolean;
  children: ReactNode;
  compared: CodePullRequestCompareResponse | null;
  form: NewPullRequestForm;
  onBody: (body: string) => void;
  onToggle: PeopleToggle;
  path: string;
  selection: BranchComparison;
  tab: NewPullRequestTab;
}) {
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const showFiles = compared !== null && tab === "files";

  return (
    <div
      // A gutter on each side keeps the tabs in the middle, like the title.
      className="min-h-0 flex-1 overflow-y-auto px-4 pt-5 pb-4 [container-type:size] [scrollbar-gutter:stable_both-edges] sm:px-6"
      ref={setScroller}
    >
      {compared ? null : <div className="mx-auto max-w-6xl">{children}</div>}
      {showFiles && scroller ? (
        <div className="mx-auto max-w-6xl">
          <CompareFiles
            comparison={compared}
            key={selection.pair}
            scroller={scroller}
          />
        </div>
      ) : null}
      {compared && !showFiles ? (
        <div className="mx-auto grid max-w-6xl items-start gap-y-6">
          <div className="min-w-0">
            {tab === "description" ? (
              <MarkdownEditor
                className="min-h-48"
                disabled={busy}
                label="Description"
                maxLength={BODY_MAX_LENGTH}
                onChange={onBody}
                value={body}
              />
            ) : (
              <CommitList
                comparison={compared}
                repository={selection.headRepository}
              />
            )}
          </div>
          {selection.branches?.canTriage ? (
            <aside className="min-w-0">
              <PullRequestPeople
                assignees={form.assignees}
                author={selection.branches.viewer ?? ""}
                disabled={busy}
                labels={form.labels}
                limits={{
                  assignee: CODE_PULL_REQUEST_ASSIGNEE_LIMIT,
                  label: CODE_PULL_REQUEST_LABEL_LIMIT,
                  reviewer: CODE_PULL_REQUEST_REVIEWER_LIMIT,
                }}
                local
                number={0}
                onToggle={onToggle}
                path={path}
                reviewers={form.reviewers.map((name) => ({
                  kind: "user",
                  name,
                  state: "pending",
                }))}
                triage
              />
            </aside>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function NewPullRequestMessage({
  conflicts,
  onChoose,
  onContinue,
  onOpen,
  picking,
  selection,
}: {
  conflicts: boolean;
  onChoose: (side: "base" | "head") => void;
  onContinue: () => void;
  onOpen: (existing: ExistingPullRequest) => void;
  picking: boolean;
  selection: BranchComparison;
}) {
  const { base, branches, branchQuery, canCompare, comparison, head } =
    selection;

  if (!branches) {
    return branchQuery.isError ? (
      <Message
        alert
        busy={branchQuery.isFetching}
        onRetry={() => void branchQuery.refetch()}
        text={formatError(branchQuery.error)}
      />
    ) : null;
  }

  if (branches.status === "not-found") {
    return <Message text="GitHub repository not found" />;
  }

  if (branches.status !== "ready") {
    return (
      <StatusBody
        busy={branchQuery.isFetching}
        ghPath={branches.ghPath}
        onCheckAgain={() => void branchQuery.refetch()}
        status={branches.status}
      />
    );
  }

  if (!branches.canCreate) {
    return (
      <CompareNotice
        icon={LockIcon}
        text={`You need write access to ${selection.headRepository}`}
      />
    );
  }

  if (conflicts) {
    return (
      <CompareNotice icon={AlertCircleIcon} text={`Conflicts with ${base}`}>
        <Button onClick={onContinue} size="sm" type="button" variant="outline">
          Continue anyway
        </Button>
      </CompareNotice>
    );
  }

  if (canCompare) {
    return (
      <CompareMessage
        base={base}
        busy={comparison.isFetching}
        compared={comparison.data}
        error={comparison.error}
        head={head}
        onChoose={onChoose}
        onOpen={onOpen}
        onRetry={() => void comparison.refetch()}
      />
    );
  }

  return picking ? null : (
    <CompareNotice icon={GitBranchIcon} text="Choose a branch" />
  );
}
