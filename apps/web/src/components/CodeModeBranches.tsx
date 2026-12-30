import type {
  CodeBranchesResponse,
  CodeFolderTarget,
  CodeLocalBranch,
  CodeProject,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import {
  Command,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "@nakama/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@nakama/ui/popover";
import { cn } from "@nakama/ui/utils";
import {
  keepPreviousData,
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  Add01Icon,
  ArrowDown01Icon,
  Delete02Icon,
  Folder01Icon,
  GitBranchIcon,
  GitForkIcon,
  LaptopIcon,
  SlidersHorizontalIcon,
} from "hugeicons-react";
import { useEffect, useState } from "react";
import {
  BranchesDialog,
  DeleteBranchDialog,
  NewFromBranchDialog,
} from "@/components/CodeModeBranchesDialog";
import { PICKER_CLASS } from "@/components/CodeModeComposerMenus";
import { client, formatError } from "@/lib/client";
import { queryKeys } from "@/lib/query-keys";

const SEARCH_DELAY_MS = 200;

const ITEM_CLASS = "group/branch h-8 gap-2.5 px-2";

function refreshFolders(queryClient: QueryClient) {
  return Promise.all(
    [
      ["codeBranches"],
      ["codeWorktrees"],
      ["codeSessionFolder"],
      ["codeSessionChanges"],
      queryKeys.codeProjects,
    ].map((queryKey) => queryClient.invalidateQueries({ queryKey }))
  );
}

function trimName(name: string) {
  return name.trim();
}

function folderName(path: string) {
  return path.split(/[\\/]/).at(-1);
}

function BranchNotes({
  data,
  onViewChanges,
  running,
}: {
  data: CodeBranchesResponse;
  onViewChanges?: () => void;
  running: boolean;
}) {
  const { changedFiles, changedFilesCount } = data;
  const unlisted = changedFilesCount - changedFiles.length;

  if (running) {
    return (
      <p className="border-border border-b px-3 py-2 text-muted-foreground text-xs">
        Stop the running session first
      </p>
    );
  }

  if (changedFilesCount === 0) {
    return null;
  }

  return (
    <div className="border-border border-b px-3 py-2 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span>Commit your changes before you switch</span>
        {onViewChanges ? (
          <Button onClick={onViewChanges} size="xs" variant="ghost">
            View changes
          </Button>
        ) : null}
      </div>
      <ul className="max-h-20 overflow-y-auto font-mono text-muted-foreground leading-5">
        {changedFiles.map((file) => (
          <li className="truncate" key={file} title={file}>
            {file}
          </li>
        ))}
        {unlisted > 0 ? <li>and {unlisted} more</li> : null}
      </ul>
    </div>
  );
}

function BranchItem({
  branch,
  current,
  disabled,
  main,
  onDelete,
  onPick,
}: {
  branch: CodeLocalBranch;
  current: boolean;
  disabled: boolean;
  main: boolean;
  onDelete: () => void;
  onPick: () => void;
}) {
  const usedIn = !current && branch.openIn;

  return (
    <div className="group/branch relative">
      <CommandItem
        className={ITEM_CLASS}
        data-checked={current}
        disabled={!current && (disabled || Boolean(usedIn))}
        onSelect={onPick}
        title={branch.name}
        value={`branch:${branch.name}`}
      >
        <GitBranchIcon aria-hidden strokeWidth={1.75} />
        <span className="min-w-0 flex-1 truncate">{branch.name}</span>
        {usedIn ? (
          <CommandShortcut
            className="max-w-36 truncate tracking-normal"
            title={usedIn}
          >
            In use by {folderName(usedIn)}
          </CommandShortcut>
        ) : null}
      </CommandItem>
      {current || usedIn || main ? null : (
        <Button
          aria-label={`Delete ${branch.name}`}
          className="absolute top-1 right-1 opacity-0 focus-visible:opacity-100 group-hover/branch:opacity-100"
          onClick={onDelete}
          size="icon-xs"
          variant="ghost"
        >
          <Delete02Icon aria-hidden className="size-3.5" />
        </Button>
      )}
    </div>
  );
}

async function showCurrentBranch(
  queryClient: QueryClient,
  target: CodeFolderTarget,
  name: string
) {
  queryClient.setQueryData<CodeBranchesResponse>(
    queryKeys.codeBranches(target, ""),
    (last) => last && { ...last, current: name }
  );
  await refreshFolders(queryClient);
}

type BranchDialogKind = CodeLocalBranch | "manage" | "new";

function BranchDialog({
  kind,
  onClose,
  target,
}: {
  kind: BranchDialogKind;
  onClose: () => void;
  target: CodeFolderTarget;
}) {
  const queryClient = useQueryClient();

  if (kind === "manage") {
    return <BranchesDialog onClose={onClose} target={target} />;
  }

  if (kind === "new") {
    return (
      <NewFromBranchDialog
        cleanName={trimName}
        isUsed={(name, all) => all.some((item) => item.name === name)}
        noun="branch"
        onClose={onClose}
        onCreate={(name, base) => client.createCodeBranch(target, name, base)}
        onCreated={async (name) => {
          await showCurrentBranch(queryClient, target, name);
          onClose();
        }}
        target={target}
      />
    );
  }

  return <DeleteBranchDialog branch={kind} onClose={onClose} target={target} />;
}

function BranchList({
  blocked,
  createName,
  data,
  onChange,
  onClose,
  onShow,
  shown,
}: {
  blocked: boolean;
  createName: string | null;
  data: CodeBranchesResponse;
  onChange: (change: { create: boolean; name: string }) => void;
  onClose: () => void;
  onShow: (dialog: BranchDialogKind) => void;
  shown: CodeLocalBranch[];
}) {
  return (
    <>
      <div className="max-h-52 overflow-y-auto">
        {shown.map((item) => (
          <BranchItem
            branch={item}
            current={item.name === data.current}
            disabled={blocked || data.changedFilesCount > 0}
            key={item.name}
            main={item.name === data.main}
            onDelete={() => onShow(item)}
            onPick={() =>
              item.name === data.current
                ? onClose()
                : onChange({ create: false, name: item.name })
            }
          />
        ))}
      </div>
      <CommandSeparator className="my-1" />
      <CommandItem
        className={ITEM_CLASS}
        disabled={blocked}
        onSelect={() =>
          createName
            ? onChange({ create: true, name: createName })
            : onShow("new")
        }
        value="new"
      >
        <Add01Icon aria-hidden strokeWidth={1.75} />
        <span className="truncate">
          {createName ? `Create ${createName}` : "New branch"}
        </span>
      </CommandItem>
      <CommandItem
        className={ITEM_CLASS}
        onSelect={() => onShow("manage")}
        value="manage"
      >
        <SlidersHorizontalIcon aria-hidden strokeWidth={1.75} />
        Manage branches
      </CommandItem>
    </>
  );
}

function BranchMenu({
  busy,
  onClose,
  onShow,
  onViewChanges,
  target,
}: {
  busy: boolean;
  onClose: () => void;
  onShow: (dialog: BranchDialogKind) => void;
  onViewChanges?: () => void;
  target: CodeFolderTarget;
}) {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const needle = search.trim();

  useEffect(() => {
    const timer = setTimeout(() => setQuery(needle), SEARCH_DELAY_MS);

    return () => clearTimeout(timer);
  }, [needle]);

  const branches = useQuery({
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) => client.listCodeBranches(target, query, signal),
    queryKey: queryKeys.codeBranches(target, query),
    staleTime: 0,
  });

  const change = useMutation({
    mutationFn: ({ create, name }: { create: boolean; name: string }) =>
      create
        ? client.createCodeBranch(target, name)
        : client.switchCodeBranch(target, name),
    onError: () => void branches.refetch(),
    onSuccess: async (_, { name }) => {
      onClose();
      await showCurrentBranch(queryClient, target, name);
    },
  });

  const { data } = branches;
  const running = busy || data?.running === true;

  const shown =
    data?.branches.filter(({ name }) =>
      name.toLowerCase().includes(needle.toLowerCase())
    ) ?? [];

  const settled = needle === query && !branches.isPlaceholderData;
  const isNew = settled && shown.every(({ name }) => name !== needle);
  const error = change.error ?? branches.error;

  return (
    <Command className="rounded-lg bg-transparent p-0" shouldFilter={false}>
      {data ? (
        <BranchNotes
          data={data}
          onViewChanges={
            onViewChanges &&
            (() => {
              onClose();
              onViewChanges();
            })
          }
          running={running}
        />
      ) : null}
      <div className="p-1 pb-0 [&_[data-slot=command-input-wrapper]]:p-0">
        <CommandInput
          aria-label="Search or create branch"
          autoFocus
          onValueChange={(value) => {
            setSearch(value);
            change.reset();
          }}
          placeholder="Search or create branch"
          value={search}
        />
      </div>
      <CommandList className="max-h-none p-1" label="Branches">
        {data ? (
          <BranchList
            blocked={running || change.isPending}
            createName={isNew && needle ? needle : null}
            data={data}
            onChange={change.mutate}
            onClose={onClose}
            onShow={onShow}
            shown={shown}
          />
        ) : null}
        {branches.isPending ? (
          <p className="px-2 py-1.5 text-muted-foreground text-sm">Loading…</p>
        ) : null}
      </CommandList>
      {error ? (
        <p
          className="border-border border-t px-3 py-2 text-destructive text-xs"
          role="alert"
        >
          {formatError(error)}
        </p>
      ) : null}
    </Command>
  );
}

export function BranchPicker({
  branch,
  busy = false,
  onViewChanges,
  side = "bottom",
  target,
}: {
  branch: string | null;
  busy?: boolean;
  onViewChanges?: () => void;
  side?: "bottom" | "top";
  target: CodeFolderTarget;
}) {
  const [open, setOpen] = useState(false);
  const [dialog, setDialog] = useState<BranchDialogKind | null>(null);

  const { data, isPending } = useQuery({
    enabled: open || branch === null,
    queryFn: ({ signal }) => client.listCodeBranches(target, "", signal),
    queryKey: queryKeys.codeBranches(target, ""),
    staleTime: 0,
  });

  const label =
    (open ? data?.current : branch) ??
    branch ??
    data?.current ??
    (isPending ? "Branch" : "No branch");

  return (
    <>
      <Popover onOpenChange={setOpen} open={open}>
        <PopoverTrigger
          aria-label={`Branch: ${label}`}
          className={cn(PICKER_CLASS, "sm:shrink-0")}
          title={label}
          type="button"
        >
          <GitBranchIcon
            aria-hidden
            className="size-3.5 shrink-0"
            strokeWidth={1.75}
          />
          <span className="max-w-48 truncate">{label}</span>
          <ArrowDown01Icon
            aria-hidden
            className="size-3.5 shrink-0 text-muted-foreground"
          />
        </PopoverTrigger>
        <PopoverContent
          align="start"
          aria-label="Branches"
          className="w-80 min-w-0 gap-0 overflow-hidden p-0"
          side={side}
        >
          <BranchMenu
            busy={busy}
            onClose={() => setOpen(false)}
            onShow={(next) => {
              setOpen(false);
              setDialog(next);
            }}
            onViewChanges={onViewChanges}
            target={target}
          />
        </PopoverContent>
      </Popover>
      {dialog ? (
        <BranchDialog
          kind={dialog}
          onClose={() => setDialog(null)}
          target={target}
        />
      ) : null}
    </>
  );
}

export function NewSessionBranch({
  picked,
  project,
}: {
  picked: string | undefined;
  project: CodeProject;
}) {
  const projectPath = project.absolutePath;

  return (
    <BranchPicker
      branch={picked ? null : project.branch}
      key={`${projectPath}:${picked ?? ""}`}
      target={picked ? { projectPath, worktree: picked } : { projectPath }}
    />
  );
}

const PLACE_CLASS =
  "flex h-7 min-w-0 items-center gap-1.5 px-2 text-[13px] text-muted-foreground sm:shrink-0";

export function CodeFolderPlace({
  project,
  worktree,
}: {
  project: string;
  worktree: string | boolean;
}) {
  const PlaceIcon = worktree ? GitForkIcon : LaptopIcon;
  const label = worktree ? "Worktree" : "Local";

  return (
    <>
      <span className={cn(PLACE_CLASS, "max-sm:hidden")} title={project}>
        <Folder01Icon
          aria-hidden
          className="size-3.5 shrink-0"
          strokeWidth={1.75}
        />
        <span className="max-w-32 truncate">{project}</span>
      </span>
      <span
        className={cn(PLACE_CLASS, "shrink-0")}
        title={worktree === true ? label : worktree || label}
      >
        <PlaceIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="max-sm:sr-only">{label}</span>
      </span>
    </>
  );
}

export function CodeSessionFolder({
  busy,
  onViewChanges,
  sessionId,
}: {
  busy: boolean;
  onViewChanges?: () => void;
  sessionId: string;
}) {
  const queryClient = useQueryClient();

  const { data } = useQuery({
    queryFn: () => client.getCodeSessionFolder(sessionId),
    queryKey: queryKeys.codeSessionFolder(sessionId),
  });

  useEffect(() => {
    if (busy) {
      return () => void refreshFolders(queryClient);
    }
  }, [busy, queryClient]);

  return (
    <div className="flex min-h-8.5 min-w-0 items-center gap-1 px-1 pt-1.5">
      {data ? (
        <CodeFolderPlace
          project={data.project}
          worktree={data.worktree ?? false}
        />
      ) : null}
      {data?.isGit ? (
        <BranchPicker
          branch={data.branch}
          busy={busy}
          onViewChanges={onViewChanges}
          side="top"
          target={{ sessionId }}
        />
      ) : null}
    </div>
  );
}
