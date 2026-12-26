import type { CodePullRequestDetail } from "@nakama/core/contract";
import { cn } from "@nakama/ui/utils";
import { type ReactNode, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { SessionComposer } from "@/components/CodeModeNewSession";
import type { Act, OpenAction } from "@/pages/CodePullRequestActions";
import { PullRequestChecks } from "@/pages/CodePullRequestChecks";
import { PullRequestConversation } from "@/pages/CodePullRequestConversation";
import { PullRequestFiles } from "@/pages/CodePullRequestFiles";
import { MergeCard } from "@/pages/CodePullRequestMergeCard";
import {
  PullRequestIssues,
  PullRequestPeople,
  StatusButton,
  type StatusOption,
} from "@/pages/CodePullRequestSidePanel";
import { useKeptText } from "@/pages/CodePullRequestThread";

const TABS = ["conversation", "checks", "files"] as const;

const SESSION_PROMPTS = [
  "Summarize the changes",
  "Review the changes",
  "Find risky files",
  "Write a follow-up",
] as const;

type Tab = (typeof TABS)[number];

/** The description goes last and names its author: it is not the user's text. */
function sessionContext({ author, body, url }: CodePullRequestDetail) {
  const link = `Pull request: ${url}`;
  const description = body.trim();

  return description
    ? `${link}\n\nPull request description by ${author}:\n\n${description}`
    : link;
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

export function TabBar({
  isLight,
  pullRequest,
}: {
  isLight: boolean;
  pullRequest: CodePullRequestDetail;
}) {
  const { setTab, tab } = useTab();

  const labels: Record<Tab, ReactNode> = {
    checks: (
      <>
        Checks{" "}
        {isLight ? null : (
          <Count value={pullRequest.checks.length + pullRequest.hiddenChecks} />
        )}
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

export function TabBody({
  act,
  busy,
  failed,
  isLight,
  onOpen,
  onRefresh,
  path,
  pullRequest,
}: {
  act: Act;
  busy: boolean;
  failed: boolean;
  isLight: boolean;
  onOpen: (action: OpenAction) => void;
  onRefresh: () => void;
  path: string;
  pullRequest: CodePullRequestDetail;
}) {
  const { tab } = useTab();
  const [draft, setDraft] = useKeptText("comment");
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  // Files takes the full width and has no side panel. It hides the task box.
  const column = tab !== "files";
  const full = column && !isLight;

  return (
    <>
      <div
        className={cn(
          "min-h-0 flex-1 overflow-y-auto px-4 pt-5 pb-4 [container-type:size] sm:px-6",
          // A gutter on each side keeps the column in line with the title.
          column && "[scrollbar-gutter:stable_both-edges]"
        )}
        ref={setScroller}
      >
        <div
          className={cn(
            "grid items-start gap-y-6",
            column && "mx-auto max-w-3xl"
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
            {tab === "checks" && !isLight ? (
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
          {column && isLight && !failed ? <StateLoading /> : null}
          {full ? (
            <aside className="flex min-w-0 flex-col gap-5">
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
              <div className="order-first empty:hidden">
                <MergeCard act={act} pullRequest={pullRequest} />
              </div>
            </aside>
          ) : null}
        </div>
      </div>
      {isLight ? null : (
        <div className="shrink-0 px-4 pt-2 pb-4 sm:px-6" hidden={!column}>
          <div className="mx-auto max-w-3xl">
            <SessionComposer
              context={sessionContext(pullRequest)}
              placeholder="Ask about this pull request…"
              projectPath={path}
              prompts={SESSION_PROMPTS}
              shortcuts={column}
            />
          </div>
        </div>
      )}
    </>
  );
}

/** Checks, reviews and merge state are not known yet, so none is shown. */
function StateLoading() {
  return (
    <div className="space-y-4" role="status">
      <span className="sr-only">Loading checks and reviews…</span>
      <div className="skeleton-shimmer h-9 rounded-lg" />
      <div className="skeleton-shimmer h-28 rounded-lg" />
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
