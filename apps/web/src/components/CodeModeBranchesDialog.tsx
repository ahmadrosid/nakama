import type {
  CodeBranchesResponse,
  CodeFolderTarget,
  CodeLocalBranch,
  CodeProject,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from "@nakama/ui/dialog";
import { Input } from "@nakama/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@nakama/ui/input-group";
import { Spinner } from "@nakama/ui/spinner";
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  ArrowDown01Icon,
  Delete02Icon,
  GitBranchIcon,
  Search01Icon,
  Tick02Icon,
} from "hugeicons-react";
import {
  type KeyboardEvent,
  useDeferredValue,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { client, formatError } from "@/lib/client";
import { queryKeys } from "@/lib/query-keys";

const SEARCH_DELAY_MS = 200;

function commitCount(count: number) {
  return `${count} unmerged ${count === 1 ? "commit" : "commits"}`;
}

export function DeleteBranchDialog({
  branch,
  onClose,
  target,
}: {
  branch: CodeLocalBranch;
  onClose: () => void;
  target: CodeFolderTarget;
}) {
  const queryClient = useQueryClient();
  const count = branch.commitsNotInMain;

  const commits = useQuery({
    enabled: count !== 0,
    queryFn: () => client.getCodeBranchCommits(target, branch.name),
    queryKey: queryKeys.codeBranchCommits(target, branch.name, branch.head),
  });

  const titles = commits.data?.titles ?? [];
  const total = count ?? titles.length;

  const branchLists = { queryKey: ["codeBranches"] };

  const remove = useMutation({
    mutationFn: () => client.deleteCodeBranch(target, branch.name, branch.head),
    onSettled: () => queryClient.invalidateQueries(branchLists),
    onSuccess: onClose,
  });

  const error = remove.error ?? commits.error;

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
        <DialogTitle
          className="truncate pr-8 leading-normal"
          title={branch.name}
        >
          Delete {branch.name}?
        </DialogTitle>
        {total > 0 ? (
          <details className="group rounded-lg border">
            <summary className="flex cursor-pointer list-none items-center gap-2.5 px-3 py-2 font-medium [&::-webkit-details-marker]:hidden">
              {commitCount(total)}
              <ArrowDown01Icon
                aria-hidden
                className="ml-auto size-4 shrink-0 text-muted-foreground group-open:rotate-180"
              />
            </summary>
            <ul className="max-h-44 overflow-y-auto border-t px-3 py-2 text-sm leading-6">
              {titles.map((title, index) => (
                <li className="truncate" key={`${index}-${title}`}>
                  {title}
                </li>
              ))}
              {total > titles.length && commits.data ? (
                <li>and {total - titles.length} more</li>
              ) : null}
            </ul>
          </details>
        ) : null}
        {error ? (
          <p className="text-destructive" role="alert">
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
            disabled={remove.isPending || commits.isLoading}
            onClick={() => remove.mutate()}
            variant="destructive"
          >
            {remove.isPending ? <Spinner className="size-4" /> : null}
            Delete
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function useBranches(target: CodeFolderTarget, query: string) {
  return useQuery({
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) => client.listCodeBranches(target, query, signal),
    queryKey: queryKeys.codeBranches(target, query),
    staleTime: 0,
  });
}

function BaseBranchField({
  autoFocus,
  base,
  onPick,
  onPickFirst,
  target,
}: {
  autoFocus: boolean;
  base: string | null | undefined;
  onPick: (name: string) => void;
  onPickFirst: (name: string) => void;
  target: CodeFolderTarget;
}) {
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const needle = search.trim().toLowerCase();
  const branches = useBranches(target, query);

  useEffect(() => {
    const timer = setTimeout(() => setQuery(needle), SEARCH_DELAY_MS);

    return () => clearTimeout(timer);
  }, [needle]);

  const shown = branches.data?.branches.filter((branch) =>
    branch.name.toLowerCase().includes(needle)
  );

  const settled = query === needle && !branches.isFetching;

  const pickFirst = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) {
      return;
    }

    event.preventDefault();

    if (shown?.[0]) {
      onPickFirst(shown[0].name);
    }
  };

  return (
    <div className="grid gap-1.5">
      <span className="font-medium">Base branch</span>
      <InputGroup>
        <InputGroupAddon>
          <Search01Icon aria-hidden />
        </InputGroupAddon>
        <InputGroupInput
          aria-label="Search branches"
          autoFocus={autoFocus}
          onChange={(event) => setSearch(event.target.value)}
          onKeyDown={pickFirst}
          placeholder="Search branches"
          value={search}
        />
      </InputGroup>
      <div className="max-h-46 divide-y overflow-y-auto rounded-lg border">
        {shown?.map((branch) => (
          <button
            aria-pressed={branch.name === base}
            className="flex h-9 w-full items-center gap-2.5 px-3 text-left hover:bg-muted aria-pressed:bg-muted"
            key={branch.name}
            onClick={() => onPick(branch.name)}
            title={branch.name}
            type="button"
          >
            <GitBranchIcon aria-hidden className="size-4 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{branch.name}</span>
            {branch.name === base ? (
              <Tick02Icon aria-hidden className="size-4 shrink-0" />
            ) : null}
          </button>
        ))}
        {settled && shown?.length === 0 ? (
          <p className="px-3 py-2 text-muted-foreground">No matching branch</p>
        ) : null}
      </div>
    </div>
  );
}

function startBranch({ branches, current }: CodeBranchesResponse) {
  return branches.length === 0 || branches.some(({ name }) => name === current)
    ? current
    : null;
}

function NameField({
  autoFocus,
  onBlur,
  onChange,
  used,
  value,
}: {
  autoFocus: boolean;
  onBlur: () => void;
  onChange: (value: string) => void;
  used: boolean;
  value: string;
}) {
  const id = useId();

  return (
    <div className="grid gap-1.5">
      <label className="font-medium" htmlFor={id}>
        Name
      </label>
      <Input
        aria-invalid={used || undefined}
        autoFocus={autoFocus}
        id={id}
        onBlur={onBlur}
        onChange={(event) => onChange(event.target.value)}
        value={value}
      />
      {used ? (
        <p className="text-destructive" role="alert">
          This name is already used.
        </p>
      ) : null}
    </div>
  );
}

export function NewFromBranchDialog({
  cleanName,
  isUsed,
  noun,
  onClose,
  onCreate,
  onCreated,
  startName = "",
  target,
}: {
  cleanName: (name: string) => string;
  isUsed: (name: string, branches: CodeLocalBranch[]) => boolean;
  noun: "branch" | "worktree";
  onClose: () => void;
  onCreate: (name: string, base: string) => Promise<void>;
  onCreated: (name: string) => Promise<void> | void;
  startName?: string;
  target: CodeFolderTarget;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(() => cleanName(startName));
  const createRef = useRef<HTMLButtonElement>(null);
  const [picked, setPicked] = useState<string | null>(null);

  const branches = useBranches(target, "");
  const all = branches.data;

  const cleaned = cleanName(name);

  const used = isUsed(cleaned, all?.branches ?? []);

  const noBranches = all?.branches.length === 0;

  const base = picked ?? (all && startBranch(all));

  const create = useMutation({
    mutationFn: (branch: string) => onCreate(cleaned, branch),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["codeBranches"] });
      await onCreated(cleaned);
    },
  });

  const error = branches.error ?? create.error;

  const ready = !!(base && cleaned) && !used && !create.isPending;

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!(open || create.isPending)) {
          onClose();
        }
      }}
      open
    >
      <DialogContent className="sm:max-w-md">
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();

            if (ready && base) {
              create.mutate(base);
            }
          }}
        >
          <DialogTitle>New {noun}</DialogTitle>
          <NameField
            autoFocus={!startName}
            onBlur={() => setName(cleaned)}
            onChange={(value) => {
              setName(value);
              create.reset();
            }}
            used={used}
            value={name}
          />
          {noBranches ? null : (
            <BaseBranchField
              autoFocus={Boolean(startName)}
              base={base}
              onPick={setPicked}
              onPickFirst={(name) => {
                setPicked(name);
                createRef.current?.focus();
              }}
              target={target}
            />
          )}
          {noBranches && all.changedFilesCount > 0 ? (
            <p>This project has no commit, so the {noun} starts empty.</p>
          ) : null}
          {error ? (
            <p className="text-destructive" role="alert">
              {formatError(error)}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              disabled={create.isPending}
              onClick={onClose}
              type="button"
              variant="outline"
            >
              Cancel
            </Button>
            <Button disabled={!ready} ref={createRef} type="submit">
              {create.isPending ? <Spinner className="size-4" /> : null}
              Create {noun}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function BranchesDialog({
  onClose,
  target,
}: {
  onClose: () => void;
  target: CodeFolderTarget;
}) {
  const [search, setSearch] = useState("");
  const query = useDeferredValue(search.trim());
  const [deleting, setDeleting] = useState<CodeLocalBranch | null>(null);

  const branches = useBranches(target, query);

  if (deleting) {
    return (
      <DeleteBranchDialog
        branch={deleting}
        onClose={() => setDeleting(null)}
        target={target}
      />
    );
  }

  const { data } = branches;

  return (
    <Dialog onOpenChange={(open) => (open ? undefined : onClose())} open>
      <DialogContent className="sm:max-w-xl">
        <DialogTitle>Manage branches</DialogTitle>
        <Input
          aria-label="Search branches"
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search branches"
          value={search}
        />
        {branches.error ? (
          <p className="text-destructive" role="alert">
            {formatError(branches.error)}
          </p>
        ) : null}
        {branches.isPending ? <Spinner className="size-4" /> : null}
        {data?.branches.length === 0 ? (
          <p className="text-muted-foreground">No matching branch</p>
        ) : null}
        {data?.branches.length ? (
          <ul className="max-h-96 divide-y overflow-y-auto rounded-lg border">
            {data.branches.map((branch) => (
              <li className="flex items-center gap-3 p-3" key={branch.name}>
                <GitBranchIcon
                  aria-hidden
                  className="size-4 shrink-0 text-muted-foreground"
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate" title={branch.name}>
                    {branch.name}
                  </span>
                  {branch.openIn ? (
                    <span
                      className="block truncate text-muted-foreground text-xs"
                      title={branch.openIn}
                    >
                      Open in {branch.openIn}
                    </span>
                  ) : null}
                </span>
                {branch.commitsNotInMain ? (
                  <span className="shrink-0 text-muted-foreground text-xs">
                    {commitCount(branch.commitsNotInMain)}
                  </span>
                ) : null}
                <Button
                  aria-label={`Delete ${branch.name}`}
                  disabled={branch.name === data.main || branch.openIn !== null}
                  onClick={() => setDeleting(branch)}
                  size="icon-sm"
                  variant="ghost"
                >
                  <Delete02Icon aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

export function BranchesButton({ project }: { project: CodeProject }) {
  const [open, setOpen] = useState(false);
  const label = `Branches in ${project.name}`;

  if (!project.isGit) {
    return null;
  }

  return (
    <>
      <Button
        aria-label={label}
        className="pointer-coarse:opacity-100 size-5 rounded-sm text-muted-foreground opacity-0 hover:text-foreground focus-visible:opacity-100 group-hover/section:opacity-100 max-md:opacity-100"
        onClick={() => setOpen(true)}
        size="icon-xs"
        title={label}
        variant="ghost"
      >
        <GitBranchIcon aria-hidden className="size-3.5" strokeWidth={1.75} />
      </Button>
      {open ? (
        <BranchesDialog
          onClose={() => setOpen(false)}
          target={{ projectPath: project.absolutePath }}
        />
      ) : null}
    </>
  );
}
