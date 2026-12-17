import { Button } from "@nakama/ui/button";
import { toast } from "@nakama/ui/toast";
import { cn } from "@nakama/ui/utils";
import { GitPullRequestIcon } from "hugeicons-react";
import { type ReactNode, useState } from "react";
import { isMacPlatform } from "@/lib/code-mode";

const PLATFORMS = [
  { command: "brew install gh", id: "darwin", label: "macOS" },
  {
    command: "winget install --id GitHub.cli",
    id: "win32",
    label: "Windows",
  },
  { command: "sudo apt install gh", id: "linux", label: "Linux" },
] as const;

function userPlatform() {
  const desktop = document.documentElement.dataset.desktop;

  return (
    PLATFORMS.find(({ id }) => id === desktop) ??
    PLATFORMS[isMacPlatform() ? 0 : 1]
  );
}

export function GithubCliSetup({
  busy,
  ghPath,
  onCheckAgain,
  status,
}: {
  busy: boolean;
  ghPath?: string;
  onCheckAgain: () => void;
  status: "missing" | "signed-out";
}) {
  const [platform, setPlatform] =
    useState<(typeof PLATFORMS)[number]>(userPlatform);

  const [pickerOpen, setPickerOpen] = useState(platform.id !== "darwin");
  const missing = status === "missing";

  return (
    <div className="m-auto flex w-full max-w-md flex-col items-center py-8">
      <div className="mb-5 flex size-10 items-center justify-center rounded-lg bg-muted text-muted-foreground">
        <GitPullRequestIcon aria-hidden className="size-5" strokeWidth={1.75} />
      </div>
      <h2 className="text-center font-semibold text-foreground text-lg tracking-tight">
        {missing
          ? "Install GitHub CLI to see pull requests"
          : "Sign in to GitHub CLI"}
      </h2>
      <p className="mt-1.5 text-center text-muted-foreground text-sm">
        {missing
          ? "Nakama reads pull requests through the gh command. Install it and sign in once."
          : "The gh command is installed. Sign in once to see your pull requests."}
      </p>
      <ol className="mt-5 w-full divide-y rounded-xl border">
        {missing ? (
          <SetupStep
            command={platform.command}
            number={1}
            title="Install the GitHub CLI"
          >
            {pickerOpen ? (
              <div
                aria-label="Platform"
                className="flex w-fit rounded-md bg-muted p-0.5"
                role="tablist"
              >
                {PLATFORMS.map((option) => (
                  <Button
                    aria-selected={option.id === platform.id}
                    className={
                      option.id === platform.id
                        ? undefined
                        : "text-muted-foreground"
                    }
                    key={option.id}
                    onClick={() => setPlatform(option)}
                    role="tab"
                    size="xs"
                    type="button"
                    variant={option.id === platform.id ? "outline" : "ghost"}
                  >
                    {option.label}
                  </Button>
                ))}
              </div>
            ) : null}
          </SetupStep>
        ) : (
          <SetupStep done number={1} title="Install the GitHub CLI">
            {ghPath ? (
              <p className="truncate font-mono text-muted-foreground text-xs">
                Found at {ghPath}
              </p>
            ) : null}
          </SetupStep>
        )}
        <SetupStep
          command="gh auth login"
          hint={
            missing
              ? undefined
              : "Choose GitHub.com, then finish in your browser."
          }
          number={2}
          title="Sign in to GitHub"
        />
      </ol>
      <div className="mt-5 flex items-center gap-2">
        <Button disabled={busy} onClick={onCheckAgain} type="button">
          Check again
        </Button>
        {missing && !pickerOpen ? (
          <Button
            className="text-muted-foreground"
            onClick={() => {
              setPlatform(PLATFORMS[1]);
              setPickerOpen(true);
            }}
            type="button"
            variant="ghost"
          >
            Other platforms
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function SetupStep({
  children,
  command,
  done = false,
  hint,
  number,
  title,
}: {
  children?: ReactNode;
  command?: string;
  done?: boolean;
  hint?: string;
  number: number;
  title: string;
}) {
  async function copyCommand() {
    if (!command) {
      return;
    }

    try {
      await navigator.clipboard.writeText(command);
      toast("Command copied");
    } catch {
      toast("Could not copy command");
    }
  }

  return (
    <li className="flex gap-3 px-4 py-3.5">
      <span
        aria-hidden
        className={cn(
          "flex size-5 shrink-0 items-center justify-center rounded-full font-medium text-xs",
          done ? "bg-primary text-primary-foreground" : "bg-muted"
        )}
      >
        {number}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <h3
          className={cn(
            "font-medium text-sm",
            done ? "text-muted-foreground" : "text-foreground"
          )}
        >
          {title}
          {done ? <span className="sr-only"> (done)</span> : null}
        </h3>
        {children}
        {command ? (
          <div className="flex items-center justify-between gap-2 rounded-md bg-muted py-1 pr-1 pl-3">
            <code className="min-w-0 overflow-x-auto whitespace-nowrap font-mono text-xs">
              {command}
            </code>
            <Button
              aria-label={`Copy ${command}`}
              className="text-muted-foreground"
              onClick={() => void copyCommand()}
              size="xs"
              type="button"
              variant="ghost"
            >
              Copy
            </Button>
          </div>
        ) : null}
        {hint ? <p className="text-muted-foreground text-xs">{hint}</p> : null}
      </div>
    </li>
  );
}
