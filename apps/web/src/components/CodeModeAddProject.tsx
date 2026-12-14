import type { GithubRepositoriesResponse } from "@nakama/core/contract";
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
import { Add01Icon, Folder01Icon, GithubIcon, LockIcon } from "hugeicons-react";
import { useEffect, useState } from "react";
import { client, formatError } from "@/lib/client";

type AddProjectDialogKind = "github" | "new";

// Nothing creates, clones or stores projects yet, so the dialogs only hold
// input. Local folder has no native picker to open, so it stays disabled.
const ADD_PROJECT_CHOICES = [
  { dialog: "new", icon: Add01Icon, label: "Create new repository" },
  { dialog: "github", icon: GithubIcon, label: "Start from GitHub" },
  { dialog: null, icon: Folder01Icon, label: "Start from local folder" },
] as const;

const PROJECTS_DIR = "~/code";

function repositoryName(url: string) {
  const last = url.trim().replace(/\/+$/, "").split(/[/:]/).pop() ?? "";

  return last.replace(/\.git$/, "");
}

const GITHUB_STATUS_TEXT = {
  missing: "GitHub CLI is not installed. Paste a repository URL instead.",
  "signed-out":
    "GitHub CLI is not signed in. Run gh auth login, or paste a repository URL.",
} as const;

/** The repositories the `gh` account can reach, filtered by the typed text. */
function GithubRepositoryList({
  onPick,
  query,
}: {
  onPick: (cloneUrl: string) => void;
  query: string;
}) {
  const [result, setResult] = useState<
    GithubRepositoriesResponse | { error: string } | null
  >(null);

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

  if (!result) {
    return <p className="text-[13px] text-muted-foreground">Loading…</p>;
  }

  if ("error" in result) {
    return (
      <p className="text-[13px] text-destructive" role="alert">
        {result.error}
      </p>
    );
  }

  if (result.status !== "ready") {
    return (
      <p className="text-[13px] text-muted-foreground">
        {GITHUB_STATUS_TEXT[result.status]}
      </p>
    );
  }

  const needle = query.trim().toLowerCase();

  const repositories = result.repositories.filter(
    (repository) =>
      repository.cloneUrl === query.trim() ||
      repository.fullName.toLowerCase().includes(needle)
  );

  if (repositories.length === 0) {
    return (
      <p className="text-[13px] text-muted-foreground">
        No matching repository
      </p>
    );
  }

  return (
    <div className="-mx-1 flex max-h-56 flex-col overflow-y-auto">
      {repositories.map((repository) => (
        <button
          className="flex h-9 shrink-0 items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-muted"
          key={repository.fullName}
          onClick={() => onPick(repository.cloneUrl)}
          type="button"
        >
          <span className="shrink-0 font-medium text-foreground">
            {repository.fullName}
          </span>
          {repository.isPrivate ? (
            <LockIcon
              aria-label="Private"
              className="size-3.5 shrink-0 text-muted-foreground"
              strokeWidth={1.75}
            />
          ) : null}
          <span className="min-w-0 truncate text-[13px] text-muted-foreground">
            {repository.description}
          </span>
        </button>
      ))}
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
  const github = kind === "github";
  const name = github ? repositoryName(value) : value.trim();

  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogContent className="sm:max-w-140">
        <DialogHeader>
          <DialogTitle>
            {github ? "Start from GitHub" : "Create new repository"}
          </DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-1.5">
          <label
            className="font-medium text-[13px] text-foreground"
            htmlFor="add-project-field"
          >
            {github ? "Repository URL" : "Project name"}
          </label>
          <Input
            autoFocus
            id="add-project-field"
            onChange={(event) => setValue(event.target.value)}
            placeholder={
              github ? "https://github.com/acme/billing-api.git" : "billing-api"
            }
            value={value}
          />
        </div>
        {github ? (
          <GithubRepositoryList onPick={setValue} query={value} />
        ) : null}
        <div className="flex items-center gap-1.5 text-[13px]">
          <span className="min-w-0 truncate text-muted-foreground">
            {github ? "Clones into" : "Creates in"} {PROJECTS_DIR}/{name || "…"}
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
        <DialogFooter>
          <Button onClick={onClose} type="button" variant="outline">
            Cancel
          </Button>
          <Button disabled type="button">
            {github ? "Clone" : "Create project"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function AddProjectButton() {
  const [dialog, setDialog] = useState<AddProjectDialogKind | null>(null);

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              aria-label="Add project"
              className="shrink-0 text-muted-foreground hover:text-foreground"
              size="icon-sm"
              title="Add project"
              type="button"
              variant="ghost"
            />
          }
        >
          <Add01Icon aria-hidden className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent className="w-56">
          {ADD_PROJECT_CHOICES.map((choice) => (
            <DropdownMenuItem
              className="h-8 gap-2.5 px-2"
              disabled={choice.dialog === null}
              key={choice.label}
              onClick={() => setDialog(choice.dialog)}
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
      {dialog ? (
        <AddProjectDialog kind={dialog} onClose={() => setDialog(null)} />
      ) : null}
    </>
  );
}
