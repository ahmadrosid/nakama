import type {
  CodeBranch,
  CodePullRequestBranchesResponse,
  CodePullRequestConflictsResponse,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@nakama/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@nakama/ui/popover";
import { type UseQueryResult, useQuery } from "@tanstack/react-query";
import {
  AlertCircleIcon,
  ArrowDown01Icon,
  GitBranchIcon,
} from "hugeicons-react";
import { type Dispatch, type SetStateAction, useEffect, useState } from "react";
import { client, formatError } from "@/lib/client";
import { queryKeys } from "@/lib/query-keys";
import { Changes, Message } from "@/pages/CodePullRequestsList";
import { updatedLabel } from "@/pages/code-pull-request.shared";

const BRANCH_PAGE_SIZE = 100;

export function BranchBar({
  base,
  branches,
  busy,
  changes,
  conflictQuery,
  conflicts,
  head,
  onPick,
  onPicker,
  path,
  picker,
  valid,
}: {
  base: string;
  branches: CodePullRequestBranchesResponse;
  busy: boolean;
  changes: { additions: number; deletions: number } | null;
  conflictQuery: UseQueryResult<CodePullRequestConflictsResponse>;
  conflicts: boolean;
  head: string;
  onPick: (values: { base: string } | { head: string }) => void;
  onPicker: Dispatch<SetStateAction<"base" | "head" | null>>;
  path: string;
  picker: "base" | "head" | null;
  valid: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 text-muted-foreground text-sm sm:flex-nowrap">
      <BranchPicker
        branches={branches.bases}
        disabled={busy}
        hidden={branches.hiddenBases}
        kind="base"
        onOpenChange={(open) =>
          onPicker((current) =>
            open ? "base" : current === "base" ? null : current
          )
        }
        onPick={(name) => onPick({ base: name })}
        open={picker === "base"}
        path={path}
        value={base}
      />
      <span aria-label="from">←</span>
      <BranchPicker
        branches={branches.heads}
        disabled={busy}
        hidden={branches.hiddenHeads}
        kind="head"
        onOpenChange={(open) =>
          onPicker((current) =>
            open ? "head" : current === "head" ? null : current
          )
        }
        onPick={(name) => onPick({ head: name })}
        open={picker === "head" && branches.canCreate}
        path={path}
        value={head}
      />
      {changes ? (
        <span className="text-xs tabular-nums">
          <Changes {...changes} />
        </span>
      ) : null}
      {valid && conflictQuery.isFetching ? (
        <span className="text-xs" role="status">
          Checking for conflicts…
        </span>
      ) : null}
      {conflicts ? (
        <span className="flex min-w-0 items-center gap-1 text-destructive text-xs">
          <AlertCircleIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate">Conflicts with {base}</span>
        </span>
      ) : null}
      {valid && conflictQuery.isError ? (
        <span className="flex items-center gap-2 text-xs">
          Could not check for conflicts
          <Button
            className="h-6 text-xs"
            disabled={busy}
            onClick={() => void conflictQuery.refetch()}
            size="sm"
            type="button"
            variant="outline"
          >
            Try again
          </Button>
        </span>
      ) : null}
    </div>
  );
}

export function BranchLoading() {
  return (
    <div className="flex gap-3" role="status">
      <span className="sr-only">Loading branches…</span>
      <div className="skeleton-shimmer h-6 w-24 rounded-lg" />
      <div className="skeleton-shimmer h-6 w-36 rounded-lg" />
    </div>
  );
}

function useBranchSearch({
  branches,
  kind,
  open,
  path,
}: {
  branches: CodeBranch[];
  kind: "base" | "head";
  open: boolean;
  path: string;
}) {
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");

  const wanted = search.trim().toLowerCase();

  const known = wanted
    ? branches.filter(({ name }) => name.toLowerCase().includes(wanted))
    : branches;

  const searching =
    !!wanted && (branches.length >= BRANCH_PAGE_SIZE || known.length === 0);

  const query = useQuery({
    enabled: open && searching && search.trim() === term,
    queryFn: ({ signal }) =>
      client.listCodePullRequestBranches(path, term, signal),
    queryKey: queryKeys.codePullRequestBranches(path, term),
    retry: false,
    staleTime: 30_000,
  });

  useEffect(() => {
    const timer = setTimeout(() => setTerm(search.trim()), 250);

    return () => clearTimeout(timer);
  }, [search]);

  const loading = searching && (search.trim() !== term || query.isFetching);

  const found = query.data?.[kind === "base" ? "bases" : "heads"] ?? [];

  return {
    choices: searching && !loading ? mergeBranches(known, found) : known,
    onClose: () => {
      setSearch("");
      setTerm("");
    },
    onSearch: setSearch,
    query,
    search,
    status: loading
      ? "loading"
      : searching && branchReadFailed(query)
        ? "failed"
        : "done",
  } as const;
}

function branchReadFailed({
  data,
  isError,
}: UseQueryResult<CodePullRequestBranchesResponse>) {
  return isError || data?.status !== "ready";
}

function mergeBranches(known: CodeBranch[], found: CodeBranch[]) {
  const names = new Set(known.map(({ name }) => name));

  return [...known, ...found.filter(({ name }) => !names.has(name))];
}

function BranchPicker({
  branches,
  disabled,
  hidden,
  kind,
  onOpenChange,
  onPick,
  open,
  path,
  value,
}: {
  branches: CodeBranch[];
  disabled: boolean;
  hidden: number;
  kind: "base" | "head";
  onOpenChange: (open: boolean) => void;
  onPick: (name: string) => void;
  open: boolean;
  path: string;
  value: string;
}) {
  const { choices, onClose, onSearch, query, search, status } = useBranchSearch(
    { branches, kind, open, path }
  );

  function setOpen(next: boolean) {
    onOpenChange(next);

    if (!next) {
      onClose();
    }
  }

  const label = kind === "base" ? "Base branch" : "Head branch";

  return (
    <Popover onOpenChange={setOpen} open={open && !disabled}>
      <PopoverTrigger
        render={
          <Button
            aria-label={value ? `${label}: ${value}` : label}
            className="h-6 min-w-0 max-w-full text-xs sm:max-w-64 sm:shrink"
            disabled={disabled}
            size="sm"
            title={value || undefined}
            type="button"
            variant="outline"
          >
            <GitBranchIcon
              aria-hidden
              className="shrink-0 text-muted-foreground"
            />
            <span className="truncate font-mono">
              {value || "Choose branch"}
            </span>
            <ArrowDown01Icon
              aria-hidden
              className="shrink-0 text-muted-foreground"
            />
          </Button>
        }
      />
      <PopoverContent>
        <Command shouldFilter={false}>
          <CommandInput
            aria-label={`Search ${kind} branches`}
            maxLength={256}
            onValueChange={onSearch}
            placeholder="Search branches"
            value={search}
          />
          <CommandList className="mt-2 px-1">
            {status === "done" ? (
              <CommandEmpty>Nothing found</CommandEmpty>
            ) : null}
            {choices.map(({ name, updatedAt }) => (
              <CommandItem
                data-checked={name === value}
                key={name}
                onSelect={() => {
                  onPick(name);
                  setOpen(false);
                }}
                value={name}
              >
                <GitBranchIcon aria-hidden className="shrink-0" />
                <span
                  className="min-w-0 flex-1 truncate font-mono"
                  title={name}
                >
                  {name}
                </span>
                <time
                  className="shrink-0 text-muted-foreground text-xs"
                  dateTime={updatedAt}
                >
                  {updatedLabel(updatedAt)}
                </time>
              </CommandItem>
            ))}
            {status === "loading" ? (
              <p
                className="px-2 py-1.5 text-muted-foreground text-sm"
                role="status"
              >
                Loading branches…
              </p>
            ) : null}
            {status === "failed" ? (
              <Message
                alert
                onRetry={() => void query.refetch()}
                text={
                  query.isError
                    ? formatError(query.error)
                    : "GitHub did not send the branches."
                }
              />
            ) : null}
          </CommandList>
          {hidden > 0 && !search.trim() ? (
            <p className="px-2 py-1.5 text-muted-foreground text-xs">
              Search to find {hidden} more
            </p>
          ) : null}
        </Command>
      </PopoverContent>
    </Popover>
  );
}
