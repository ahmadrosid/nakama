import type {
  CodeProject,
  GithubRepositoriesResponse,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@nakama/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@nakama/ui/dropdown-menu";
import { Input } from "@nakama/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@nakama/ui/input-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@nakama/ui/select";
import { toast } from "@nakama/ui/toast";
import { cn } from "@nakama/ui/utils";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import {
  Folder01Icon,
  FolderAddIcon,
  GithubIcon,
  LockIcon,
  Search01Icon,
} from "hugeicons-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { CodeSimulatorCommand } from "@/components/chat/code-simulator-panel";
import { formatSessionRelativeTime } from "@/lib/chat-history";
import { client, formatError } from "@/lib/client";
import { ADD_PROJECT_CHOICES, selectCodeProject } from "@/lib/code-mode";
import { queryKeys } from "@/lib/query-keys";

declare global {
  interface Window {
    /** Set by the desktop preload (`apps/desktop/preload.cjs`). */
    nakamaDesktop?: {
      codeBrowser?: (
        action: "open" | "close" | "frame" | "input" | "take" | "hand-back",
        id: string,
        value?: string | { key: string } | { x: number; y: number }
      ) => Promise<string | null | undefined>;
      codeSimulator?: CodeSimulatorCommand;
      onScrollEnd?: (listener: () => void) => () => void;
      /** Runs when a chat's agent opens the simulator. Returns the undo. */
      onCodeSimulatorOpen?: (show: (sessionId: string) => void) => () => void;
      pickFolder: () => Promise<string | null>;
      showInFolder: (folder: string) => Promise<void>;
      swipeEnabled?: () => Promise<boolean>;
    };
  }
}

type AddProjectDialogKind = "github" | "new";

type AddProjectAction = (typeof ADD_PROJECT_CHOICES)[number]["action"];

/** Makes a new project the current one and shows it in the rail. */
function showAddedProject(queryClient: QueryClient, project: CodeProject) {
  selectCodeProject(project.path);
  void queryClient.invalidateQueries({ queryKey: queryKeys.codeProjects });
  toast(`Added ${project.name}`);
}

const PROJECTS_DIR = "~/code";

const ALL_ACCOUNTS = "all";

function repositoryName(url: string) {
  const last = url.trim().replace(/\/+$/, "").split(/[/:]/).pop() ?? "";

  return last.replace(/\.git$/, "");
}

function isRepositoryUrl(text: string) {
  return /^(https:\/\/|ssh:\/\/|git@)/.test(text.trim());
}

const GITHUB_STATUS_TEXT = {
  missing: "GitHub CLI is not installed. Paste a repository URL instead.",
  "signed-out":
    "GitHub CLI is not signed in. Run gh auth login, or paste a repository URL.",
} as const;

/**
 * The repositories the `gh` account can reach, filtered by account and by the
 * typed text. A pasted URL is picked as it is typed.
 */
function GithubRepositoryList({
  onPick,
  picked,
}: {
  onPick: (cloneUrl: string) => void;
  picked: string;
}) {
  const [result, setResult] = useState<
    GithubRepositoriesResponse | { error: string } | null
  >(null);

  const [query, setQuery] = useState("");
  const [account, setAccount] = useState(ALL_ACCOUNTS);

  useEffect(() => {
    let cancelled = false;

    client
      .listGithubRepositories()
      .then((response) => {
        if (!cancelled) {
          setResult(response);
        }
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setResult({ error: formatError(cause) });
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const ready = result && "status" in result && result.status === "ready";
  const allRepositories = ready ? result.repositories : [];

  const owners = [
    ...new Set(
      allRepositories.map((repository) => repository.fullName.split("/")[0])
    ),
  ].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));

  const needle = query.trim().toLowerCase();

  const repositories = allRepositories.filter(
    (repository) =>
      (account === ALL_ACCOUNTS ||
        repository.fullName.split("/")[0] === account) &&
      (repository.cloneUrl === query.trim() ||
        repository.fullName.toLowerCase().includes(needle))
  );

  let body: ReactNode;

  if (!result) {
    body = <p className="text-[13px] text-muted-foreground">Loading…</p>;
  } else if ("error" in result) {
    body = (
      <p className="text-[13px] text-destructive" role="alert">
        {result.error}
      </p>
    );
  } else if (result.status !== "ready") {
    body = (
      <p className="text-[13px] text-muted-foreground">
        {GITHUB_STATUS_TEXT[result.status]}
      </p>
    );
  } else if (repositories.length === 0) {
    body = (
      <p className="text-[13px] text-muted-foreground">
        No matching repository
      </p>
    );
  } else {
    body = (
      <div className="flex max-h-72 flex-col divide-y overflow-y-auto rounded-lg border">
        {repositories.map((repository) => {
          const selected = repository.cloneUrl === picked;

          return (
            <button
              aria-pressed={selected}
              className={cn(
                "flex shrink-0 items-start gap-3 px-3 py-2.5 text-left hover:bg-muted",
                selected &&
                  "bg-sidebar-accent shadow-[inset_2px_0_0_var(--primary)] hover:bg-sidebar-accent"
              )}
              key={repository.fullName}
              onClick={() => onPick(repository.cloneUrl)}
              type="button"
            >
              <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-foreground">
                <GithubIcon aria-hidden className="size-4" strokeWidth={1.75} />
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate font-medium text-foreground text-sm">
                  {repository.fullName}
                </span>
                <span className="truncate text-[13px] text-muted-foreground">
                  {repository.description ?? "No description"}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-1 pt-0.5 text-muted-foreground text-xs">
                {repository.isPrivate ? (
                  <LockIcon
                    aria-label="Private"
                    className="size-3.5"
                    strokeWidth={1.75}
                  />
                ) : null}
                {repository.pushedAt
                  ? `Updated ${formatSessionRelativeTime(repository.pushedAt)}`
                  : null}
              </span>
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex items-center gap-2">
        <Select
          disabled={owners.length === 0}
          onValueChange={(value) => setAccount(value ?? ALL_ACCOUNTS)}
          value={account}
        >
          <SelectTrigger aria-label="GitHub account" className="w-50 shrink-0">
            <GithubIcon
              aria-hidden
              className="text-muted-foreground"
              strokeWidth={1.75}
            />
            <SelectValue>
              {account === ALL_ACCOUNTS ? "All accounts" : account}
            </SelectValue>
          </SelectTrigger>
          <SelectContent align="start">
            {[ALL_ACCOUNTS, ...owners].map((owner) => (
              <SelectItem key={owner} value={owner}>
                <GithubIcon
                  aria-hidden
                  className="text-muted-foreground"
                  strokeWidth={1.75}
                />
                {owner === ALL_ACCOUNTS ? "All accounts" : owner}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <InputGroup>
          <InputGroupAddon>
            <Search01Icon aria-hidden strokeWidth={1.75} />
          </InputGroupAddon>
          <InputGroupInput
            aria-label="Search repositories"
            autoFocus
            onChange={(event) => {
              setQuery(event.target.value);

              // A new search drops the pick, so Clone never uses a URL that
              // is no longer in the box.
              onPick(
                isRepositoryUrl(event.target.value)
                  ? event.target.value.trim()
                  : ""
              );
            }}
            placeholder="Search or paste a URL"
            value={query}
          />
        </InputGroup>
      </div>
      {body}
    </div>
  );
}

function AddProjectDialog({
  kind,
  onClose,
}: {
  kind: AddProjectDialogKind;
  onClose: () => void;
}) {
  const [value, setValue] = useState("");
  const [cloning, setCloning] = useState(false);
  const [cloneError, setCloneError] = useState<string | null>(null);
  const cloneRequest = useRef<AbortController | null>(null);
  const queryClient = useQueryClient();
  const github = kind === "github";
  const name = github ? repositoryName(value) : value.trim();
  const destination = `${PROJECTS_DIR}/${name || "…"}`;

  // Closing the dialog stops a clone in progress; the server removes the folder.
  useEffect(() => () => cloneRequest.current?.abort(), []);

  async function clone() {
    const controller = new AbortController();

    cloneRequest.current = controller;
    setCloning(true);
    setCloneError(null);

    try {
      const result = await client.cloneGithubRepository(
        value,
        controller.signal
      );

      showAddedProject(queryClient, result.project);
      onClose();
    } catch (cause) {
      if (!controller.signal.aborted) {
        setCloneError(formatError(cause));
      }
    } finally {
      setCloning(false);
    }
  }

  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogContent className="sm:max-w-140">
        <DialogHeader>
          <DialogTitle>
            {github ? "Start from GitHub" : "Create new repository"}
          </DialogTitle>
        </DialogHeader>
        {github ? (
          <GithubRepositoryList onPick={setValue} picked={value} />
        ) : (
          <div className="flex flex-col gap-1.5">
            <label
              className="font-medium text-[13px] text-foreground"
              htmlFor="add-project-field"
            >
              Project name
            </label>
            <Input
              autoFocus
              id="add-project-field"
              onChange={(event) => setValue(event.target.value)}
              placeholder="billing-api"
              value={value}
            />
          </div>
        )}
        {github ? (
          <div className="flex flex-col gap-1.5">
            <label
              className="font-medium text-[13px] text-foreground"
              htmlFor="add-project-destination"
            >
              Clone into
            </label>
            <div className="flex items-center gap-2">
              <InputGroup>
                <InputGroupAddon>
                  <Folder01Icon aria-hidden strokeWidth={1.75} />
                </InputGroupAddon>
                <InputGroupInput
                  id="add-project-destination"
                  readOnly
                  value={destination}
                />
              </InputGroup>
              {/* Choosing another folder needs a native picker the desktop app lacks. */}
              <Button disabled type="button" variant="outline">
                Choose…
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-1.5 text-[13px]">
            <span className="min-w-0 truncate text-muted-foreground">
              Creates in {destination}
            </span>
            {/* Choosing another folder needs a native picker the desktop app lacks. */}
            <button
              className="shrink-0 font-medium text-foreground disabled:opacity-50"
              disabled
              type="button"
            >
              Change
            </button>
          </div>
        )}
        {cloneError ? (
          <p className="text-[13px] text-destructive" role="alert">
            {cloneError}
          </p>
        ) : null}
        <DialogFooter>
          <Button onClick={onClose} type="button" variant="outline">
            Cancel
          </Button>
          {github ? (
            <Button
              disabled={cloning || !isRepositoryUrl(value)}
              onClick={() => void clone()}
              type="button"
            >
              {cloning ? "Cloning…" : "Clone"}
            </Button>
          ) : (
            <Button disabled type="button">
              Create project
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The add-project choices, for the rail button and the new session's project
 * picker. Render `dialog` outside a menu, so it stays open when the menu closes.
 */
export function useAddProject() {
  const [dialog, setDialog] = useState<AddProjectDialogKind | null>(null);
  const queryClient = useQueryClient();
  const picker = window.nakamaDesktop;

  async function addLocalFolder() {
    if (!picker) {
      return;
    }

    try {
      const folder = await picker.pickFolder();

      if (folder) {
        const { project } = await client.addCodeProject(folder);

        showAddedProject(queryClient, project);
      }
    } catch (cause) {
      toast(formatError(cause));
    }
  }

  async function startFromScratch() {
    try {
      const { project } = await client.startScratchCodeProject();

      showAddedProject(queryClient, project);
    } catch (cause) {
      toast(formatError(cause));
    }
  }

  return {
    canPickFolder: Boolean(picker),
    choose: (action: AddProjectAction) => {
      if (action === "folder") {
        void addLocalFolder();
      } else if (action === "scratch") {
        void startFromScratch();
      } else {
        setDialog(action);
      }
    },
    dialog: dialog ? (
      <AddProjectDialog kind={dialog} onClose={() => setDialog(null)} />
    ) : null,
  };
}

export function AddProjectButton() {
  const { canPickFolder, choose, dialog } = useAddProject();

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              aria-label="Add project"
              className="shrink-0 text-muted-foreground hover:text-foreground"
              size="icon-xs"
              title="Add project"
              type="button"
              variant="ghost"
            />
          }
        >
          <FolderAddIcon aria-hidden className="size-3.5" strokeWidth={1.75} />
        </DropdownMenuTrigger>
        <DropdownMenuContent className="w-56">
          {ADD_PROJECT_CHOICES.map((choice) => (
            <DropdownMenuItem
              className="h-8 gap-2.5 px-2"
              disabled={choice.action === "folder" && !canPickFolder}
              key={choice.label}
              onClick={() => choose(choice.action)}
            >
              <choice.icon
                aria-hidden
                className="text-muted-foreground"
                strokeWidth={1.75}
              />
              {choice.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {dialog}
    </>
  );
}
