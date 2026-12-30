import {
  type CodeWorktree,
  type CodeWorktreeStatusResponse,
  cleanWorktreeName,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from "@nakama/ui/dialog";
import { Spinner } from "@nakama/ui/spinner";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert02Icon,
  ArrowDown01Icon,
  Delete02Icon,
  GitForkIcon,
} from "hugeicons-react";
import { useState } from "react";
import { NewFromBranchDialog } from "@/components/CodeModeBranchesDialog";
import { client, formatError } from "@/lib/client";
import { queryKeys } from "@/lib/query-keys";

function plural(count: number, noun: string) {
  return `${count || "No"} ${noun}${count === 1 ? "" : "s"}`;
}

export function NewWorktreeDialog({
  folder,
  onClose,
  onCreate,
  task,
  trees,
}: {
  folder: string;
  onClose: () => void;
  onCreate: (name: string) => void;
  task: string;
  trees: CodeWorktree[];
}) {
  const cache = useQueryClient();

  return (
    <NewFromBranchDialog
      cleanName={cleanWorktreeName}
      isUsed={(name, branches) =>
        trees.some((tree) => tree.name === name) ||
        branches.some((branch) => branch.name === `nakama/${name}`)
      }
      noun="worktree"
      onClose={onClose}
      onCreate={(name, base) => client.createCodeWorktree(folder, name, base)}
      onCreated={async (name) => {
        await cache.invalidateQueries({
          queryKey: queryKeys.codeWorktrees(folder),
        });
        onCreate(name);
      }}
      startName={task}
      target={{ projectPath: folder }}
    />
  );
}

export function ManageWorktreesDialog({
  folder,
  onClose,
  trees,
}: {
  folder: string;
  onClose: () => void;
  trees: CodeWorktree[];
}) {
  const [target, setTarget] = useState<string | null>(null);

  if (target) {
    return (
      <RemoveWorktreeDialog
        folder={folder}
        name={target}
        onClose={() => setTarget(null)}
      />
    );
  }

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      open
    >
      <DialogContent className="sm:max-w-xl">
        <DialogTitle>Manage worktrees</DialogTitle>
        {trees.length === 0 ? (
          <p className="text-muted-foreground">No worktrees</p>
        ) : (
          <ul className="max-h-96 divide-y overflow-y-auto rounded-lg border">
            {trees.map((tree) => (
              <WorktreeRow
                folder={folder}
                key={tree.name}
                onRemove={() => setTarget(tree.name)}
                tree={tree}
              />
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}

function WorktreeRow({
  folder,
  onRemove,
  tree,
}: {
  folder: string;
  onRemove: () => void;
  tree: CodeWorktree;
}) {
  const status = useQuery({
    enabled: !tree.missing,
    queryFn: ({ signal }) =>
      client.getCodeWorktreeStatus(folder, tree.name, signal),
    queryKey: queryKeys.codeWorktreeStatus(folder, tree.name),
    retry: false,
  });

  const count = status.data?.changedFilesCount;

  const changes = status.error
    ? formatError(status.error)
    : count === 0
      ? "No changes"
      : count && plural(count, "changed file");

  return (
    <li className="flex items-center gap-3 p-3">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted">
        <GitForkIcon aria-hidden className="size-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium" title={tree.name}>
          {tree.name}
        </span>
        <span
          className="block truncate text-muted-foreground"
          title={tree.branch ?? undefined}
        >
          {tree.missing ? "Missing" : (tree.branch ?? "No branch")}
        </span>
      </span>
      <span className="shrink-0 text-right text-muted-foreground">
        <span className="flex items-center justify-end gap-2">
          {plural(tree.sessionCount, "session")}
          {tree.running ? (
            <span className="flex items-center gap-1 text-primary">
              <span aria-hidden className="size-1.5 rounded-full bg-primary" />
              Running
            </span>
          ) : null}
        </span>
        {changes ? <span className="block">{changes}</span> : null}
      </span>
      <Button
        aria-label={`Remove ${tree.name}`}
        disabled={tree.running}
        onClick={onRemove}
        size="icon-sm"
        variant="ghost"
      >
        <Delete02Icon aria-hidden />
      </Button>
    </li>
  );
}

function removeText({ missing, sessionCount }: CodeWorktreeStatusResponse) {
  const sessions = `${sessionCount} session${sessionCount === 1 ? "" : "s"}`;

  if (missing) {
    return `This deletes ${sessions}.`;
  }

  return `This deletes ${sessionCount ? `${sessions} and ` : ""}the worktree folder, including ignored files such as .env.`;
}

function RemoveStatus({ status }: { status: CodeWorktreeStatusResponse }) {
  const {
    branch,
    changedFiles,
    changedFilesCount: changed,
    commitsOnNoBranch: commits,
    missing,
    submodules,
  } = status;

  const unlisted = changed - changedFiles.length;

  return (
    <>
      <p>{removeText(status)}</p>
      {missing ? null : <p>Its terminals and background jobs stop.</p>}
      {branch ? (
        <p className="break-words">The branch {branch} stays.</p>
      ) : null}
      {changed > 0 ? (
        <details className="group rounded-lg border">
          <summary className="flex cursor-pointer list-none items-center gap-2.5 px-3 py-2 font-medium [&::-webkit-details-marker]:hidden">
            <Alert02Icon
              aria-hidden
              className="size-4 shrink-0 text-destructive"
            />
            {changed} uncommitted {changed === 1 ? "file" : "files"} will be
            lost
            <ArrowDown01Icon
              aria-hidden
              className="ml-auto size-4 shrink-0 text-muted-foreground group-open:rotate-180"
            />
          </summary>
          <ul className="max-h-44 overflow-auto border-t px-3 py-2 font-mono text-xs leading-6">
            {changedFiles.map((file) => (
              <li key={file}>{file}</li>
            ))}
            {unlisted > 0 ? <li>and {unlisted} more</li> : null}
          </ul>
        </details>
      ) : null}
      {commits > 0 ? (
        <p className="text-destructive">
          {commits} {commits === 1 ? "commit" : "commits"} on no branch will be
          lost.
        </p>
      ) : null}
      {submodules ? (
        <p className="text-destructive">
          Submodule commits that are not pushed will be lost.
        </p>
      ) : null}
    </>
  );
}

export function RemoveWorktreeDialog({
  folder,
  name,
  onClose,
  onRemove,
}: {
  folder: string;
  name: string;
  onClose: () => void;
  /** Gets the chats that went with the worktree. */
  onRemove?: (sessionIds: string[]) => void;
}) {
  const cache = useQueryClient();

  const status = useQuery({
    gcTime: 0,
    queryFn: ({ signal }) => client.getCodeWorktreeStatus(folder, name, signal),
    queryKey: queryKeys.codeWorktreeStatus(folder, name),
    refetchOnWindowFocus: false,
  });

  const reload = () =>
    Promise.all([
      cache.invalidateQueries({ queryKey: queryKeys.codeWorktrees(folder) }),
      cache.invalidateQueries({ queryKey: queryKeys.codeSessions(folder) }),
      cache.invalidateQueries({ queryKey: ["codeBranches"] }),
    ]);

  const remove = useMutation({
    mutationFn: (snapshot: string) =>
      client.removeCodeWorktree(folder, name, snapshot),
    onError: () => {
      void status.refetch();
      void reload();
    },
    onSuccess: async ({ sessionIds }) => {
      onRemove?.(sessionIds);
      await reload();
      onClose();
    },
  });

  const error = remove.error ?? status.error;
  const shown = status.isSuccess && !status.isFetching ? status.data : null;

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!(open || remove.isPending)) {
          onClose();
        }
      }}
      open
    >
      <DialogContent className="sm:max-w-md">
        <DialogTitle className="truncate pr-8 leading-normal" title={name}>
          Remove {name}?
        </DialogTitle>
        {status.data ? <RemoveStatus status={status.data} /> : null}
        {status.isPending ? <Spinner className="size-4" /> : null}
        {error ? (
          <p className="break-words text-destructive" role="alert">
            {formatError(error)}
          </p>
        ) : null}
        <DialogFooter>
          <Button
            disabled={remove.isPending}
            onClick={onClose}
            variant="outline"
          >
            Cancel
          </Button>
          <Button
            disabled={!shown || shown.running || remove.isPending}
            onClick={() => {
              if (shown) {
                remove.mutate(shown.snapshot);
              }
            }}
            variant="destructive"
          >
            {remove.isPending ? <Spinner className="size-4" /> : null}
            Remove
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
