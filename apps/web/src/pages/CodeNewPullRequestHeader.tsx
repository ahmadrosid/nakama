import type {
  CodePullRequestBranchesResponse,
  CodePullRequestCompareResponse,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { Input } from "@nakama/ui/input";
import type { UseQueryResult } from "@tanstack/react-query";
import { formatError } from "@/lib/client";
import { StatusButton } from "@/pages/CodePullRequestSidePanel";
import { PullRequestTabBar, TabCount } from "@/pages/CodePullRequestTabs";
import {
  preventTitleSubmit,
  TITLE_MAX_LENGTH,
} from "@/pages/code-pull-request.shared";

const CREATE = "Create pull request";

const DRAFT = "Create draft";

export type NewPullRequestTab = "description" | "commits" | "files";

export function NewPullRequestHeader({
  branchQuery,
  busy,
  canCreate,
  compared,
  comparison,
  createError,
  draft,
  onCompare,
  onDraft,
  onSubmit,
  onTab,
  onTitle,
  tab,
  title,
}: {
  branchQuery: UseQueryResult<CodePullRequestBranchesResponse>;
  busy: boolean;
  canCreate: boolean;
  compared: CodePullRequestCompareResponse;
  comparison: UseQueryResult<CodePullRequestCompareResponse>;
  createError: Error | null;
  draft: boolean;
  onCompare: () => void;
  onDraft: (draft: boolean) => void;
  onSubmit: () => void;
  onTab: (tab: NewPullRequestTab) => void;
  onTitle: (title: string) => void;
  tab: NewPullRequestTab;
  title: string;
}) {
  return (
    <>
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <Input
          aria-label="Title"
          className="h-10 min-w-0 flex-1 basis-60 px-3 font-semibold text-xl tracking-tight md:text-xl"
          disabled={busy}
          maxLength={TITLE_MAX_LENGTH}
          onChange={(event) => onTitle(event.target.value)}
          onKeyDown={preventTitleSubmit}
          value={title}
        />
        <div className="shrink-0 [&_button]:h-10">
          <StatusButton
            busy={busy}
            disabled={!canCreate}
            options={[
              {
                label: CREATE,
                onPick: () => onDraft(false),
                onSubmit,
              },
              {
                label: DRAFT,
                onPick: () => onDraft(true),
                onSubmit,
              },
            ]}
            primary
            selected={draft ? DRAFT : CREATE}
          />
        </div>
      </div>
      {createError || branchQuery.error || comparison.error ? (
        <p className="mt-2 text-destructive text-sm" role="alert">
          {formatError(createError ?? branchQuery.error ?? comparison.error)}
        </p>
      ) : null}
      {branchQuery.isError || comparison.isError ? (
        <Button
          className="mt-2"
          disabled={branchQuery.isFetching || comparison.isFetching}
          onClick={onCompare}
          size="sm"
          type="button"
          variant="outline"
        >
          Compare again
        </Button>
      ) : null}
      <PullRequestTabBar<NewPullRequestTab>
        active={tab}
        disabled={busy}
        onChange={onTab}
        tabs={[
          { id: "description", label: "Description" },
          {
            id: "commits",
            label: (
              <>
                Commits <TabCount value={compared.commitCount} />
              </>
            ),
          },
          {
            id: "files",
            label: (
              <>
                Files{" "}
                <TabCount
                  value={
                    compared.filesMissing
                      ? `${compared.files.length}+`
                      : compared.files.length
                  }
                />
              </>
            ),
          },
        ]}
      />
    </>
  );
}
