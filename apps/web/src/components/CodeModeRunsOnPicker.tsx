import type { CodeProject, CodeWorktree } from "@nakama/core/contract";
import {
  Command,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@nakama/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@nakama/ui/popover";
import { Switch } from "@nakama/ui/switch";
import { cn } from "@nakama/ui/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Add01Icon,
  ArrowDown01Icon,
  CloudIcon,
  GitBranchIcon,
  GitForkIcon,
  LaptopIcon,
  SlidersHorizontalIcon,
  Tick02Icon,
} from "hugeicons-react";
import {
  type ComponentProps,
  type RefObject,
  useId,
  useRef,
  useState,
} from "react";
import {
  MENU_ITEM_CLASS,
  PICKER_CLASS,
  PickedTick,
} from "@/components/CodeModeComposerMenus";
import {
  ManageWorktreesDialog,
  NewWorktreeDialog,
} from "@/components/CodeModeWorktrees";
import { client, formatError } from "@/lib/client";
import { setCodeWorktree } from "@/lib/code-mode";
import { queryKeys } from "@/lib/query-keys";

const LABEL_CLASS =
  "flex h-7 items-center px-2 font-medium text-muted-foreground text-xs";

const ROW_CLASS =
  "flex h-8 w-full items-center gap-2.5 rounded-sm px-2 text-left text-sm";

function worktreeNote(tree: CodeWorktree) {
  if (tree.missing) {
    return "Missing";
  }

  return tree.branch === `nakama/${tree.name}` ? "" : tree.branch;
}

function InitializeGit({ folder }: { folder: string }) {
  const queryClient = useQueryClient();

  const init = useMutation({
    mutationFn: () => client.initCodeProjectGit(folder),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: queryKeys.codeProjects }),
  });

  return (
    <>
      <div className={LABEL_CLASS}>Worktrees</div>
      <p className="flex min-h-8 items-center px-2 text-muted-foreground text-sm">
        Not a Git repository
      </p>
      <hr className="my-1 border-border" />
      <button
        className={`${ROW_CLASS} hover:bg-muted disabled:opacity-50`}
        disabled={init.isPending}
        onClick={() => init.mutate()}
        type="button"
      >
        <GitBranchIcon
          aria-hidden
          className="size-4 shrink-0"
          strokeWidth={1.75}
        />
        Initialize Git
      </button>
      {init.error ? (
        <p className="p-2 text-destructive text-xs" role="alert">
          {formatError(init.error)}
        </p>
      ) : null}
    </>
  );
}

function WorktreeList({
  loaded,
  onPick,
  onShow,
  picked,
  searchRef,
  worktrees,
}: {
  loaded: boolean;
  onPick: (name: string) => void;
  onShow: (dialog: "manage" | "new") => void;
  picked: string | undefined;
  searchRef: RefObject<HTMLInputElement | null>;
  worktrees: CodeWorktree[];
}) {
  const [search, setSearch] = useState("");
  const needle = search.trim().toLowerCase();

  const shown = worktrees.filter((tree) =>
    `${tree.name} ${tree.branch}`.toLowerCase().includes(needle)
  );

  if (worktrees.length === 0) {
    return (
      <>
        <div className={LABEL_CLASS}>Worktrees</div>
        {loaded ? (
          <p className="flex min-h-8 items-center px-2 text-muted-foreground text-sm">
            No worktrees
          </p>
        ) : null}
        <hr className="my-1 border-border" />
        <button
          className={`${ROW_CLASS} hover:bg-muted disabled:opacity-50`}
          onClick={() => onShow("new")}
          type="button"
        >
          <Add01Icon
            aria-hidden
            className="size-4 shrink-0"
            strokeWidth={1.75}
          />
          New worktree
        </button>
      </>
    );
  }

  return (
    <Command className="rounded-none bg-transparent p-0" shouldFilter={false}>
      <div className={LABEL_CLASS}>Worktrees</div>
      <CommandInput
        aria-label="Search worktrees"
        autoFocus
        onValueChange={setSearch}
        placeholder="Search worktrees"
        ref={searchRef}
        value={search}
      />
      <CommandList className="max-h-none pt-1" label="Worktrees">
        <div className="max-h-52 overflow-y-auto">
          {shown.map((tree) => (
            <CommandItem
              className={MENU_ITEM_CLASS}
              disabled={tree.missing}
              key={tree.name}
              onSelect={() => onPick(tree.name)}
              title={tree.name}
              value={`tree:${tree.name}`}
            >
              <GitForkIcon aria-hidden />
              <span className="truncate">{tree.name}</span>
              <span className="min-w-0 flex-1 truncate text-muted-foreground text-xs">
                {worktreeNote(tree)}
              </span>
              {picked === tree.name ? <PickedTick /> : null}
            </CommandItem>
          ))}
        </div>
        {needle && shown.length === 0 ? (
          <p className="flex h-8 items-center px-2 text-muted-foreground text-sm">
            No matching worktree
          </p>
        ) : null}
        <CommandSeparator className="my-1" />
        <CommandItem
          className={MENU_ITEM_CLASS}
          onSelect={() => onShow("new")}
          value="new"
        >
          <Add01Icon aria-hidden strokeWidth={1.75} />
          New worktree
        </CommandItem>
        <CommandItem
          className={MENU_ITEM_CLASS}
          onSelect={() => onShow("manage")}
          value="manage"
        >
          <SlidersHorizontalIcon aria-hidden strokeWidth={1.75} />
          Manage worktrees
        </CommandItem>
      </CommandList>
    </Command>
  );
}

function WorktreeDialog({
  folder,
  kind,
  onClose,
  onPick,
  picked,
  task,
  worktrees,
}: {
  folder: string;
  kind: "manage" | "new";
  onClose: () => void;
  onPick: (name: string | null) => void;
  picked: string | undefined;
  task: string;
  worktrees: CodeWorktree[];
}) {
  return kind === "new" ? (
    <NewWorktreeDialog
      folder={folder}
      onClose={onClose}
      onCreate={(name) => {
        onClose();
        onPick(name);
      }}
      task={task}
      trees={worktrees}
    />
  ) : (
    <ManageWorktreesDialog
      folder={folder}
      onClose={onClose}
      onRemove={(name) => {
        if (name === picked) {
          onPick(null);
        }
      }}
      trees={worktrees}
    />
  );
}

function WorktreeSection({
  error,
  folder,
  isGit,
  ...list
}: ComponentProps<typeof WorktreeList> & {
  error: Error | null;
  folder: string;
  isGit: boolean;
}) {
  if (!isGit) {
    return <InitializeGit folder={folder} />;
  }

  return (
    <>
      <WorktreeList {...list} />
      {error ? (
        <p className="p-2 text-destructive text-xs" role="alert">
          {formatError(error)}
        </p>
      ) : null}
    </>
  );
}

function PlaceRows({
  branch,
  isLocal,
  onPickLocal,
}: {
  branch: string | null | undefined;
  isLocal: boolean;
  onPickLocal: () => void;
}) {
  return (
    <>
      <div className={LABEL_CLASS}>Runs on</div>
      <button
        className={`${ROW_CLASS} hover:bg-muted`}
        onClick={onPickLocal}
        type="button"
      >
        <LaptopIcon aria-hidden className="size-4 shrink-0" />
        Local
        <span className="min-w-0 flex-1 truncate text-muted-foreground text-xs">
          {branch}
        </span>
        {isLocal ? (
          <Tick02Icon aria-hidden className="size-3.5" strokeWidth={1.75} />
        ) : null}
      </button>
      <button className={`${ROW_CLASS} opacity-50`} disabled type="button">
        <CloudIcon aria-hidden className="size-4 shrink-0" />
        <span className="flex-1">Cloud</span>
        <span className="flex h-6 items-center rounded-sm border border-border bg-background px-2 font-medium text-foreground text-xs">
          Set up
        </span>
      </button>
    </>
  );
}

export function RunsOnPicker({
  onPick,
  picked,
  project,
  task,
  worktree,
}: {
  onPick: (name: string | null) => void;
  picked: string | undefined;
  project: CodeProject | null;
  task: string;
  worktree: boolean;
}) {
  const switchId = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [dialog, setDialog] = useState<"manage" | "new" | null>(null);
  const folder = project?.absolutePath ?? "";
  const isGit = project?.isGit === true;

  const trees = useQuery({
    enabled: isGit && (open || dialog !== null),
    queryFn: ({ signal }) => client.listCodeWorktrees(folder, signal),
    queryKey: queryKeys.codeWorktrees(folder),
    staleTime: 0,
  });

  const worktrees = trees.data?.worktrees ?? [];
  const label = picked ?? (worktree ? "Worktree" : "Local");
  const isLocal = !(picked || worktree);
  const Icon = isLocal ? LaptopIcon : GitForkIcon;

  const pick = (name: string | null) => {
    setOpen(false);
    onPick(name);
  };

  return (
    <>
      <Popover onOpenChange={setOpen} open={open}>
        <PopoverTrigger
          aria-label={`Runs on: ${label}`}
          className={cn(PICKER_CLASS, "sm:shrink-0")}
          title={label}
          type="button"
        >
          <Icon aria-hidden className="size-3.5 shrink-0" />
          <span className="max-w-40 truncate">{label}</span>
          <ArrowDown01Icon
            aria-hidden
            className="size-3.5 shrink-0 text-muted-foreground"
          />
        </PopoverTrigger>
        <PopoverContent
          align="start"
          aria-label="Runs on"
          className="w-72 min-w-0 gap-0 overflow-hidden p-1"
          initialFocus={isGit ? searchRef : undefined}
        >
          <PlaceRows
            branch={project?.branch}
            isLocal={isLocal}
            onPickLocal={() => pick(null)}
          />
          {project ? (
            <>
              <hr className="-mx-1 my-1 border-border" />
              <WorktreeSection
                error={trees.error}
                folder={folder}
                isGit={isGit}
                loaded={trees.isSuccess}
                onPick={pick}
                onShow={(next) => {
                  setOpen(false);
                  setDialog(next);
                }}
                picked={picked}
                searchRef={searchRef}
                worktrees={worktrees}
              />
            </>
          ) : null}
          <hr className="-mx-1 my-1 border-border" />
          <label className={`${ROW_CLASS} cursor-pointer`} htmlFor={switchId}>
            <GitForkIcon aria-hidden className="size-4 shrink-0" />
            <span className="flex-1">Worktree for each session</span>
            <Switch
              checked={worktree}
              disabled={!isGit || Boolean(picked)}
              id={switchId}
              onCheckedChange={setCodeWorktree}
              size="sm"
            />
          </label>
        </PopoverContent>
      </Popover>
      {dialog ? (
        <WorktreeDialog
          folder={folder}
          kind={dialog}
          onClose={() => setDialog(null)}
          onPick={onPick}
          picked={picked}
          task={task}
          worktrees={worktrees}
        />
      ) : null}
    </>
  );
}
