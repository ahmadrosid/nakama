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
  FileOrderSwitch,
  useReadingOrder,
} from "@/pages/CodePullRequestReadingOrder";
import {
  PullRequestIssues,
  PullRequestPeople,
  StatusButton,
  type StatusOption,
} from "@/pages/CodePullRequestSidePanel";
import { useKeptText } from "@/pages/CodePullRequestThread";
import { descriptionFile } from "@/pages/code-pull-request.shared";

const TABS = ["conversation", "checks", "files"] as const;

const SESSION_PROMPTS = [
  "Summarize the changes",
  "Review the changes",
  "Find risky files",
  "Write a follow-up",
] as const;

const NO_PROMPTS: readonly string[] = [];

type Tab = (typeof TABS)[number];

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
  path,
  pullRequest,
}: {
  isLight: boolean;
  path: string;
  pullRequest: CodePullRequestDetail;
}) {
  const { setTab, tab } = useTab();
  const reading = useReadingOrder(path, pullRequest, tab === "files");

  const labels: Record<Tab, ReactNode> = {
    checks: (
      <>
        Checks{" "}
        {isLight ? null : (
          <TabCount
            value={pullRequest.checks.length + pullRequest.hiddenChecks}
          />
        )}
      </>
    ),
    conversation: "Conversation",
    files: (
      <>
        Files <TabCount value={pullRequest.changedFiles} />
      </>
    ),
  };

  return (
    <PullRequestTabBar
      action={
        reading.available ? (
          <FileOrderSwitch
            byFolder={reading.byFolder}
            onChange={reading.setByFolder}
          />
        ) : null
      }
      active={tab}
      onChange={setTab}
      tabs={TABS.map((id) => ({ id, label: labels[id] }))}
    />
  );
}

export function PullRequestTabBar<T extends string>({
  action,
  active,
  disabled,
  onChange,
  tabs,
}: {
  action?: ReactNode;
  active: T;
  disabled?: boolean;
  onChange: (tab: T) => void;
  tabs: { id: T; label: ReactNode }[];
}) {
  return (
    <div className="mt-4 flex items-center gap-4 border-b">
      <div
        aria-label="Pull request"
        className="flex min-w-0 flex-1 gap-5 overflow-x-auto"
        role="tablist"
      >
        {tabs.map(({ id, label }) => (
          <button
            aria-selected={active === id}
            className={cn(
              "flex shrink-0 items-center gap-1.5 border-b-2 border-b-transparent py-2 text-sm tabular-nums outline-none focus-visible:border-b-foreground focus-visible:text-foreground",
              active === id
                ? "border-b-primary font-medium text-foreground"
                : "text-muted-foreground hover:text-foreground"
            )}
            disabled={disabled}
            key={id}
            onClick={() => onChange(id)}
            role="tab"
            type="button"
          >
            {label}
          </button>
        ))}
      </div>
      {action}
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
  const { order } = useReadingOrder(path, pullRequest, tab === "files");

  // Files by folder takes the full width and hides the task box.
  const column = tab !== "files" || order !== null;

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
                order={order}
                path={path}
                pullRequest={pullRequest}
                scroller={scroller}
              />
            ) : null}
          </div>
          {tab === "files" ? null : (
            <SidePanel
              act={act}
              failed={failed}
              isLight={isLight}
              onOpen={onOpen}
              path={path}
              pullRequest={pullRequest}
            />
          )}
        </div>
      </div>
      {isLight ? null : (
        <div className="shrink-0 px-4 pt-2 pb-4 sm:px-6" hidden={!column}>
          <div className="mx-auto max-w-3xl">
            <SessionComposer
              context={`Pull request: ${pullRequest.url}`}
              contextFile={descriptionFile("Pull request", pullRequest)}
              placeholder="Ask about this pull request…"
              projectPath={path}
              prompts={order ? NO_PROMPTS : SESSION_PROMPTS}
              shortcuts={column}
            />
          </div>
        </div>
      )}
    </>
  );
}

function SidePanel({
  act,
  failed,
  isLight,
  onOpen,
  path,
  pullRequest,
}: {
  act: Act;
  failed: boolean;
  isLight: boolean;
  onOpen: (action: OpenAction) => void;
  path: string;
  pullRequest: CodePullRequestDetail;
}) {
  if (isLight) {
    return failed ? null : <StateLoading />;
  }

  return (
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

export function TabCount({ value }: { value: number | string }) {
  return (
    <span className="rounded-md bg-muted px-1.5 py-0.5 text-muted-foreground text-xs tabular-nums">
      {value}
    </span>
  );
}
