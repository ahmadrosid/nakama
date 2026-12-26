import type { CodePermissionMode, CodeProject } from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "@nakama/ui/command";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@nakama/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@nakama/ui/popover";
import { Switch } from "@nakama/ui/switch";
import { cn } from "@nakama/ui/utils";
import {
  Add01Icon,
  Alert02Icon,
  ArrowDown01Icon,
  Attachment01Icon,
  CloudIcon,
  Folder01Icon,
  FourFinger03Icon,
  GitBranchIcon,
  GitForkIcon,
  LaptopIcon,
  PencilEdit02Icon,
  SecurityCheckIcon,
  ShieldKeyIcon,
  Tick02Icon,
} from "hugeicons-react";
import { type ReactNode, useState } from "react";
import { useAddProject } from "@/components/CodeModeAddProject";
import {
  ADD_PROJECT_CHOICES,
  selectCodeProject,
  setCodeWorktree,
} from "@/lib/code-mode";

export const PICKER_CLASS =
  "flex h-7 min-w-0 items-center gap-1.5 rounded-md px-2 text-[13px] text-foreground transition-colors hover:bg-muted disabled:opacity-50 aria-expanded:bg-muted data-popup-open:bg-muted";

const MENU_ITEM_CLASS = "h-8 gap-2.5 px-2";

const MENU_LABEL_CLASS =
  "flex h-7 items-center px-2 font-medium text-muted-foreground text-xs";

const PERMISSIONS = [
  {
    description: "Nakama asks before it edits files or runs commands.",
    icon: FourFinger03Icon,
    label: "Ask",
    mode: "ask",
    title: "Ask for approval",
  },
  {
    description: "A reviewer checks each action and approves the safe ones.",
    icon: SecurityCheckIcon,
    label: "Auto",
    mode: "auto",
    title: "Approve for me",
  },
  {
    description:
      "Nakama runs everything without asking. Use it only in a trusted repo.",
    icon: Alert02Icon,
    label: "Full access",
    mode: "full",
    title: "Full access",
  },
] as const;

export interface PermissionControl {
  /** False on a coding agent, which runs its own tools, and a read-only chat. */
  canAsk: boolean;
  mode: CodePermissionMode;
  onChange: (mode: CodePermissionMode) => void;
}

function currentPermission(mode: CodePermissionMode) {
  return PERMISSIONS.find((option) => option.mode === mode) ?? PERMISSIONS[0];
}

/** The rows of the permission menu. Nothing reviews for the user yet. */
function PermissionOptions({ canAsk, mode, onChange }: PermissionControl) {
  return PERMISSIONS.map((option) => {
    const selected = option.mode === mode;

    return (
      <DropdownMenuItem
        className={cn("items-start gap-3 px-2.5 py-2", selected && "bg-muted")}
        disabled={option.mode === "auto" || (option.mode === "ask" && !canAsk)}
        key={option.mode}
        onClick={() => {
          if (option.mode !== "auto" && !selected) {
            onChange(option.mode);
          }
        }}
      >
        <span
          className={cn(
            "mt-px flex size-7 shrink-0 items-center justify-center rounded-md",
            option.mode === "full"
              ? "bg-destructive/10 text-destructive"
              : "bg-muted text-foreground"
          )}
        >
          <option.icon aria-hidden className="size-4" strokeWidth={1.75} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="font-medium text-[13px] text-foreground leading-5">
            {option.title}
          </span>
          <span className="text-muted-foreground text-xs leading-4">
            {option.description}
          </span>
        </span>
        {selected ? (
          <Tick02Icon
            aria-hidden
            className="mt-[3px] size-3.5 text-foreground"
            strokeWidth={1.75}
          />
        ) : null}
      </DropdownMenuItem>
    );
  });
}

/** How much a code chat may do without asking, in the bar under its box. */
export function PermissionPicker(permission: PermissionControl) {
  const { mode } = permission;
  const current = currentPermission(mode);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            aria-label={`Permissions: ${current.title}`}
            className={cn(
              PICKER_CLASS,
              "shrink-0 font-medium",
              mode === "full" ? "text-destructive" : "text-muted-foreground"
            )}
            type="button"
          />
        }
      >
        <current.icon
          aria-hidden
          className="size-3.5 shrink-0"
          strokeWidth={1.75}
        />
        {current.label}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="flex w-85 flex-col gap-1"
        side="top"
      >
        <PermissionOptions {...permission} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The composer's add menu: files, and how much the session may do without
 * asking. A new session takes no files yet, so that row stays off.
 */
export function AttachMenu(permission: PermissionControl) {
  const current = currentPermission(permission.mode);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label="Add"
            className="-ml-1 data-popup-open:bg-muted"
            size="icon-sm"
            title="Add"
            type="button"
            variant="ghost"
          />
        }
      >
        <Add01Icon aria-hidden className="size-4" strokeWidth={1.75} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-62">
        <DropdownMenuItem className={MENU_ITEM_CLASS} disabled>
          <Attachment01Icon aria-hidden strokeWidth={1.75} />
          Add files or photos
        </DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger
            aria-label={`Permissions: ${current.title}`}
            className={MENU_ITEM_CLASS}
            disabled={!permission.canAsk}
          >
            <ShieldKeyIcon aria-hidden strokeWidth={1.75} />
            <span className="flex-1">Permission mode</span>
            <span className="text-[13px] text-muted-foreground">
              {current.label}
            </span>
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="flex w-85 flex-col gap-1">
            <PermissionOptions {...permission} />
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const LIST_PICKER_ID = "github-project-picker";

const SCRATCH_LABEL = "Start from scratch";

const SCRATCH_VALUE = "scratch";

function PickedTick() {
  return (
    <CommandShortcut className="flex size-5 items-center justify-center">
      <Tick02Icon
        aria-hidden
        className="size-3.5 text-foreground"
        strokeWidth={1.75}
      />
    </CommandShortcut>
  );
}

function AddProjectItems({
  canPickFolder,
  onChoose,
}: {
  canPickFolder: boolean;
  onChoose: ReturnType<typeof useAddProject>["choose"];
}) {
  return (
    <>
      <CommandSeparator className="my-1" />
      {ADD_PROJECT_CHOICES.map((choice) => (
        <CommandItem
          className={MENU_ITEM_CLASS}
          disabled={choice.action === "folder" && !canPickFolder}
          key={choice.action}
          onSelect={() => onChoose(choice.action)}
          value={`add:${choice.action}`}
        >
          <choice.icon aria-hidden strokeWidth={1.75} />
          {choice.label}
        </CommandItem>
      ))}
    </>
  );
}

function ProjectPickerTrigger({
  name,
  path,
  projectsOnly,
  scratch,
}: {
  name?: string;
  path?: string;
  projectsOnly: boolean;
  scratch?: boolean;
}) {
  const Icon = scratch ? PencilEdit02Icon : Folder01Icon;
  const label = scratch ? SCRATCH_LABEL : name;

  return (
    <PopoverTrigger
      aria-label={`Project: ${label ?? "none"}`}
      className={cn(
        PICKER_CLASS,
        projectsOnly && "-ml-2 w-40 font-semibold text-[15px]"
      )}
      id={projectsOnly ? LIST_PICKER_ID : undefined}
      title={projectsOnly ? path : undefined}
      type="button"
    >
      <Icon aria-hidden className="size-3.5 shrink-0" strokeWidth={1.75} />
      <span className={cn("truncate", projectsOnly && "flex-1 text-left")}>
        {label ?? "Select project"}
      </span>
      <ArrowDown01Icon
        aria-hidden
        className="size-3.5 shrink-0 text-muted-foreground"
      />
    </PopoverTrigger>
  );
}

/**
 * Picks the project a new session works in, or adds one. "Start from scratch"
 * runs the session in a new empty folder, made when it starts. The issues and
 * pull requests lists leave out `onScratchChange`, so they only pick a project.
 */
export function ProjectPicker({
  active,
  onScratchChange,
  projects,
  scratch,
}: {
  active: CodeProject | null;
  onScratchChange?: (scratch: boolean) => void;
  projects: CodeProject[];
  scratch?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const { canPickFolder, choose, dialog } = useAddProject();
  const projectsOnly = !onScratchChange;
  const listLabel = projectsOnly ? "Projects" : undefined;
  const needle = query.trim().toLowerCase();

  const matches = projects.filter(
    (project) =>
      project.name.toLowerCase().includes(needle) ||
      project.path.toLowerCase().includes(needle)
  );

  const close = () => {
    setOpen(false);
    setQuery("");
  };

  const showScratch =
    onScratchChange && SCRATCH_LABEL.toLowerCase().includes(needle);

  let recent: ReactNode = matches.map((project) => {
    const selected = !scratch && project.path === active?.path;

    return (
      <CommandItem
        className={MENU_ITEM_CLASS}
        data-checked={selected}
        key={project.path}
        onSelect={() => {
          selectCodeProject(project.path);
          onScratchChange?.(false);
          close();

          if (projectsOnly && project.path !== active?.path) {
            requestAnimationFrame(() =>
              document.getElementById(LIST_PICKER_ID)?.focus()
            );
          }
        }}
        title={project.path}
        value={project.path}
      >
        <Folder01Icon aria-hidden strokeWidth={1.75} />
        <span className="min-w-0 flex-1 truncate">{project.name}</span>
        {selected ? <PickedTick /> : null}
      </CommandItem>
    );
  });

  if (matches.length === 0 && !showScratch) {
    recent = (
      <p className="flex h-8 items-center px-2 text-muted-foreground text-sm">
        No matching project
      </p>
    );
  }

  return (
    <>
      <Popover
        onOpenChange={(next) => (next ? setOpen(true) : close())}
        open={open}
      >
        <ProjectPickerTrigger
          name={active?.name}
          path={active?.path}
          projectsOnly={projectsOnly}
          scratch={scratch}
        />
        <PopoverContent
          align="start"
          aria-label={listLabel}
          className="w-66 min-w-0 overflow-hidden p-0"
        >
          <Command
            className="rounded-lg bg-transparent p-0"
            defaultValue={scratch ? SCRATCH_VALUE : active?.path}
            shouldFilter={false}
          >
            <div className="border-border border-b p-1 [&_[data-slot=command-input-wrapper]]:p-0">
              <CommandInput
                aria-label="Search projects"
                autoFocus
                onValueChange={setQuery}
                placeholder="Search projects"
                value={query}
              />
            </div>
            <CommandList className="max-h-96 p-1" label={listLabel}>
              <CommandGroup
                className="p-0 **:[[cmdk-group-heading]]:flex **:[[cmdk-group-heading]]:h-7 **:[[cmdk-group-heading]]:items-center **:[[cmdk-group-heading]]:py-0"
                heading={projectsOnly ? undefined : "Recent"}
              >
                {showScratch ? (
                  <CommandItem
                    className={MENU_ITEM_CLASS}
                    data-checked={scratch}
                    onSelect={() => {
                      onScratchChange(true);
                      close();
                    }}
                    value={SCRATCH_VALUE}
                  >
                    <PencilEdit02Icon aria-hidden strokeWidth={1.75} />
                    <span className="min-w-0 flex-1 truncate">
                      {SCRATCH_LABEL}
                    </span>
                    {scratch ? <PickedTick /> : null}
                  </CommandItem>
                ) : null}
                {recent}
              </CommandGroup>
              {projectsOnly ? null : (
                <AddProjectItems
                  canPickFolder={canPickFolder}
                  onChoose={(action) => {
                    close();
                    choose(action);
                  }}
                />
              )}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {dialog}
    </>
  );
}

/**
 * Where the session runs: in the project's folder, or in a new Git worktree of
 * it. Cloud runs and branches need server support, so they show and stay off.
 */
export function RunsOnPicker({
  canUseWorktree,
  worktree,
}: {
  /** False for a folder with no Git repository, and for a new folder. */
  canUseWorktree: boolean;
  worktree: boolean;
}) {
  const label = worktree ? "Worktree" : "Local";
  const Icon = worktree ? GitForkIcon : LaptopIcon;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            aria-label={`Runs on: ${label}`}
            className={PICKER_CLASS}
            type="button"
          />
        }
      >
        <Icon aria-hidden className="size-3.5 shrink-0" />
        {label}
        <ArrowDown01Icon
          aria-hidden
          className="size-3.5 shrink-0 text-muted-foreground"
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-66">
        <div className={MENU_LABEL_CLASS}>Runs on</div>
        <DropdownMenuItem className={MENU_ITEM_CLASS}>
          <LaptopIcon aria-hidden />
          <span className="flex-1">Local</span>
          <Tick02Icon
            aria-hidden
            className="size-3.5 text-foreground"
            strokeWidth={1.75}
          />
        </DropdownMenuItem>
        <DropdownMenuItem className={MENU_ITEM_CLASS} disabled>
          <CloudIcon aria-hidden />
          <span className="flex-1">Cloud</span>
          <span className="flex h-6 items-center rounded-sm border border-border bg-background px-2 font-medium text-foreground text-xs">
            Set up
          </span>
        </DropdownMenuItem>
        <DropdownMenuSeparator className="mx-1 my-1" />
        <DropdownMenuItem className={MENU_ITEM_CLASS} disabled>
          <GitBranchIcon aria-hidden strokeWidth={1.75} />
          Branch
        </DropdownMenuItem>
        <DropdownMenuCheckboxItem
          checked={worktree}
          className={MENU_ITEM_CLASS}
          closeOnClick={false}
          disabled={!canUseWorktree}
          onCheckedChange={setCodeWorktree}
        >
          <GitForkIcon aria-hidden />
          <span className="flex-1">Worktree</span>
          {/* Only shows the state: the row itself is the control. */}
          <span aria-hidden className="flex" inert>
            <Switch
              checked={worktree}
              onCheckedChange={setCodeWorktree}
              size="sm"
            />
          </span>
        </DropdownMenuCheckboxItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function PlanModeButton({
  disabled,
  onChange,
  planMode,
}: {
  disabled: boolean;
  onChange: (planMode: boolean) => void;
  planMode: boolean;
}) {
  return (
    <button
      aria-pressed={planMode}
      className="h-7 rounded-full px-2 font-medium text-[13px] hover:bg-muted"
      disabled={disabled}
      onClick={() => onChange(!planMode)}
      type="button"
    >
      {planMode ? "Plan" : "Build"}
    </button>
  );
}

export function PreviewUrlField({
  disabled,
  onChange,
  value,
}: {
  disabled: boolean;
  onChange: (value: string) => void;
  value: string;
}) {
  return (
    <label className="mt-4 flex w-full max-w-160 flex-col gap-1 text-sm">
      Preview URL
      <input
        className="rounded-md border bg-background px-3 py-2"
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        placeholder="http://127.0.0.1:3000"
        type="url"
        value={value}
      />
    </label>
  );
}
