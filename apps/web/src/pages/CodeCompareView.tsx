import type {
  CodePullRequestCompareResponse,
  CodePullRequestFile,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import {
  GitBranchIcon,
  GitCommitIcon,
  GitPullRequestIcon,
} from "hugeicons-react";
import { type ReactNode, useState } from "react";
import { buildPatchHunks, FileDiff } from "@/components/file-diff";
import { formatError } from "@/lib/client";
import { Avatar, GithubLink, KeyTip } from "@/pages/CodeGithubParts";
import {
  PullRequestDiffHunk,
  PullRequestDiffNotice,
  PullRequestFileViewer,
} from "@/pages/CodePullRequestFiles";
import { Message } from "@/pages/CodePullRequestsList";
import { StatusBody } from "@/pages/CodePullRequestsPage";
import { updatedLabel } from "@/pages/code-pull-request.shared";

const DIFF_AUTO_LOAD_LINES = 400;

export function CompareMessage({
  base,
  busy,
  compared,
  error,
  head,
  onChoose,
  onOpen,
  onRetry,
}: {
  base: string;
  busy: boolean;
  compared?: CodePullRequestCompareResponse;
  error: Error | null;
  head: string;
  onChoose: (side: "base" | "head") => void;
  onOpen: (
    existing: NonNullable<CodePullRequestCompareResponse["existing"]>
  ) => void;
  onRetry: () => void;
}) {
  if (error) {
    return (
      <Message alert busy={busy} onRetry={onRetry} text={formatError(error)} />
    );
  }

  if (!compared) {
    return (
      <div className="space-y-3" role="status">
        <span className="sr-only">Comparing branches…</span>
        <div className="skeleton-shimmer h-8 w-3/5 rounded-lg" />
        <div className="skeleton-shimmer h-40 rounded-lg" />
      </div>
    );
  }

  if (compared.status === "no-common-history") {
    return (
      <CompareNotice
        icon={GitBranchIcon}
        text="These branches have no common history"
      />
    );
  }

  if (compared.status !== "not-found" && compared.status !== "ready") {
    return (
      <StatusBody
        busy={busy}
        ghPath={compared.ghPath}
        onCheckAgain={onRetry}
        status={compared.status}
      />
    );
  }

  const existing = compared.existing;

  if (existing) {
    return (
      <CompareNotice
        icon={GitPullRequestIcon}
        text="A pull request already exists"
      >
        <button
          className="flex max-w-full items-center gap-2 rounded-xl border px-4 py-3 text-left text-sm outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => onOpen(existing)}
          type="button"
        >
          <GitPullRequestIcon
            aria-hidden
            className="size-4 shrink-0 text-primary"
          />
          <span className="min-w-0 break-words font-medium">
            {existing.title}
          </span>
          <span className="shrink-0 text-muted-foreground">
            #{existing.number}
          </span>
        </button>
      </CompareNotice>
    );
  }

  if (compared.status === "not-found") {
    const side = compared.missingBranch ?? "head";

    return (
      <CompareNotice
        icon={GitBranchIcon}
        text={`${side === "base" ? base : head} is not on GitHub`}
      >
        <Button
          onClick={() => onChoose(side)}
          size="sm"
          type="button"
          variant="outline"
        >
          Choose another branch
        </Button>
      </CompareNotice>
    );
  }

  return compared.commitCount ? null : (
    <CompareNotice icon={GitCommitIcon} text={`No new commits on ${head}`} />
  );
}

export function CompareNotice({
  children,
  icon: Icon,
  text,
}: {
  children?: ReactNode;
  icon: typeof GitBranchIcon;
  text: string;
}) {
  return (
    <div className="grid justify-items-center gap-4 py-16 text-center">
      <Icon aria-hidden className="size-8 text-muted-foreground" />
      <h2 className="max-w-full break-words font-semibold text-lg">{text}</h2>
      {children}
    </div>
  );
}

export function CommitList({
  comparison,
  repository,
}: {
  comparison: CodePullRequestCompareResponse;
  repository: string | null;
}) {
  return (
    <div className="space-y-3">
      <ol className="divide-y overflow-hidden rounded-xl border">
        {comparison.commits.map(({ author, date, login, sha, title }) => (
          <li
            className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm"
            key={sha}
          >
            <Avatar login={login} name={author} />
            <span className="max-w-full truncate text-muted-foreground">
              {author}
            </span>
            <span
              className="min-w-24 flex-1 truncate font-medium"
              title={title}
            >
              {title}
            </span>
            <KeyTip keys={["View on GitHub"]}>
              <a
                aria-label={`View commit ${sha.slice(0, 7)} on GitHub`}
                className="rounded-sm font-mono text-muted-foreground text-xs underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                href={`https://github.com/${repository}/commit/${sha}`}
                rel="noopener noreferrer"
                target="_blank"
              >
                {sha.slice(0, 7)}
              </a>
            </KeyTip>
            {date ? (
              <time className="text-muted-foreground text-xs" dateTime={date}>
                {updatedLabel(date)}
              </time>
            ) : null}
          </li>
        ))}
      </ol>
      {comparison.commitCount > comparison.commits.length && comparison.url ? (
        <GithubLink href={comparison.url}>
          View all commits on GitHub
        </GithubLink>
      ) : null}
    </div>
  );
}

export function CompareFiles({
  comparison,
  scroller,
}: {
  comparison: CodePullRequestCompareResponse;
  scroller: HTMLElement;
}) {
  const [loaded, setLoaded] = useState<string[]>([]);
  const { files, filesMissing, url } = comparison;

  const more =
    filesMissing && url ? (
      <GithubLink href={url}>View all files on GitHub</GithubLink>
    ) : null;

  return (
    <PullRequestFileViewer
      after={
        files.length ? (
          more && <div className="py-3">{more}</div>
        ) : (
          <Message text="No changed files" />
        )
      }
      files={files}
      more={more}
      renderFile={(file) =>
        file.patch &&
        file.additions + file.deletions > DIFF_AUTO_LOAD_LINES &&
        !loaded.includes(file.path) ? (
          <div className="px-4 py-6">
            <Button
              aria-label={`Load diff of ${file.path}`}
              className="dark:border-foreground/25 dark:bg-foreground/10 dark:hover:bg-foreground/15"
              onClick={() => setLoaded((paths) => [...paths, file.path])}
              size="sm"
              type="button"
              variant="outline"
            >
              Load diff
            </Button>
          </div>
        ) : (
          <ComparePatch file={file} url={url} />
        )
      }
      scroller={scroller}
    />
  );
}

function ComparePatch({
  file,
  url,
}: {
  file: CodePullRequestFile;
  url: string | null;
}) {
  const hunks = file.patch ? buildPatchHunks(file.patch) : null;

  return (
    <>
      {hunks?.map(({ header, rows }) => (
        <PullRequestDiffHunk header={header} key={header}>
          <FileDiff newFile={file.status === "added"} rows={rows} />
        </PullRequestDiffHunk>
      ))}
      <PullRequestDiffNotice file={file} url={url} />
    </>
  );
}
