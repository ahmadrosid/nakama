import {
  CODE_READING_ORDER_MAX_FILES,
  type CodePullRequestDetail,
  type CodePullRequestFile,
  type CodePullRequestReadingOrderResponse,
  type CodePullRequestReadingStep,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { cn } from "@nakama/ui/utils";
import { type UseQueryResult, useQuery } from "@tanstack/react-query";
import { ArrowDown01Icon, ArrowRight01Icon, Tick02Icon } from "hugeicons-react";
import { type ReactNode, useId, useState } from "react";
import { client } from "@/lib/client";
import { queryKeys } from "@/lib/query-keys";
import { Changes } from "@/pages/CodePullRequestsList";
import { useKeptFlag, useKeptLines } from "@/pages/CodePullRequestThread";
import { plural, requireReady } from "@/pages/code-pull-request.shared";

export type ReadingOrderQuery =
  UseQueryResult<CodePullRequestReadingOrderResponse>;

const BY_FOLDER_KEY = "nakama-pull-request-files-by-folder";

function readByFolder() {
  try {
    return localStorage.getItem(BY_FOLDER_KEY) === "1";
  } catch {
    return false;
  }
}

function saveByFolder(byFolder: boolean) {
  try {
    localStorage.setItem(BY_FOLDER_KEY, byFolder ? "1" : "0");
  } catch {
    // Storage can be off. The choice then lasts for this page only.
  }
}

export function useReadingOrder(
  path: string,
  { changedFiles, headSha, number }: CodePullRequestDetail,
  shown: boolean
) {
  const [byFolder, setByFolder] = useKeptFlag(
    "files-by-folder",
    readByFolder()
  );

  // One file has no order.
  const fits = changedFiles > 1 && changedFiles <= CODE_READING_ORDER_MAX_FILES;

  const query = useQuery({
    enabled: shown && fits && !byFolder,
    gcTime: 60 * 60_000,
    // A child reads the error, maybe only after it came. Tracked props miss that.
    notifyOnChangeProps: "all",
    // No abort signal: the model call is paid for, so keep its reply.
    queryFn: async () => {
      const reply = await client.createCodePullRequestReadingOrder(
        path,
        number
      );

      if (reply.status !== "no-model") {
        requireReady(
          queryKeys.codePullRequest(path, number),
          reply.status,
          "GitHub did not send the changed files."
        );
      }

      return reply;
    },
    queryKey: queryKeys.codePullRequestReadingOrder(path, number, headSha),
    refetchOnMount: false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  });

  const available = shown && fits && query.data?.status !== "no-model";

  return {
    available,
    byFolder,
    /** Null shows the files by folder. */
    order: available && !byFolder ? query : null,
    setByFolder: (next: boolean) => {
      saveByFolder(next);
      setByFolder(next);
    },
  };
}

export function FileOrderSwitch({
  byFolder,
  onChange,
}: {
  byFolder: boolean;
  onChange: (byFolder: boolean) => void;
}) {
  return (
    <div className="flex shrink-0 gap-0.5 rounded-lg bg-muted p-0.5">
      {[
        { label: "Reading order", value: false },
        { label: "By folder", value: true },
      ].map(({ label, value }) => (
        <button
          aria-pressed={value === byFolder}
          className={cn(
            "h-6 rounded-md px-2 text-[13px] outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50",
            value === byFolder
              ? "bg-background font-medium text-foreground shadow-xs"
              : "text-muted-foreground hover:text-foreground"
          )}
          key={label}
          onClick={() => onChange(value)}
          type="button"
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/** Joins the model's steps to the files. Each file is in exactly one step. */
function joinReadingSteps(
  steps: CodePullRequestReadingStep[],
  files: CodePullRequestFile[]
) {
  const left = new Map(files.map((file) => [file.path, file]));

  const joined = steps.flatMap(({ explanation, files: paths, title }) => {
    const found = paths.flatMap((path) => {
      const file = left.get(path);
      left.delete(path);

      return file ? [file] : [];
    });

    return found.length > 0 ? [{ explanation, files: found, title }] : [];
  });

  return left.size > 0
    ? [
        ...joined,
        { explanation: "", files: [...left.values()], title: "Other files" },
      ]
    : joined;
}

export function ReadingSteps({
  files,
  headSha,
  renderFile,
  steps,
}: {
  files: CodePullRequestFile[];
  headSha: string;
  renderFile: (file: CodePullRequestFile) => ReactNode;
  steps: CodePullRequestReadingStep[];
}) {
  const id = useId();
  const [read, setRead] = useKeptLines(`read:${headSha}`);
  const readKeys = new Set(read);

  // Undefined until the user picks: the first unread step is open.
  const [picked, setPicked] = useState<string | null>();

  // A file is in one step only, so its first file names a step.
  const list = joinReadingSteps(steps, files).map((step) => ({
    ...step,
    isRead: readKeys.has(step.files[0].path),
    key: step.files[0].path,
  }));

  const openKey =
    picked === undefined ? list.find(({ isRead }) => !isRead)?.key : picked;

  function markRead(index: number) {
    const { key } = list[index];

    const next =
      [...list.slice(index + 1), ...list.slice(0, index)].find(
        ({ isRead }) => !isRead
      )?.key ?? null;

    setRead((keys) => [...keys, key]);
    setPicked(next);

    // The button goes away, so the keyboard moves to the next step.
    document
      .getElementById(`${id}:${next ?? key}`)
      ?.focus({ preventScroll: true });
  }

  return (
    <ol className="overflow-hidden rounded-lg border">
      {list.map(
        ({ explanation, files: stepFiles, isRead, key, title }, index) => {
          const open = key === openKey;
          const Chevron = open ? ArrowDown01Icon : ArrowRight01Icon;

          const names =
            stepFiles.length === 1
              ? key.slice(key.lastIndexOf("/") + 1)
              : plural(stepFiles.length, "file");

          return (
            <li className="border-t first:border-t-0" key={key}>
              <button
                aria-expanded={open}
                className={cn(
                  "flex w-full items-center gap-3 px-3 text-left text-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                  open ? "h-11" : "h-10"
                )}
                id={`${id}:${key}`}
                onClick={() => setPicked(open ? null : key)}
                type="button"
              >
                <StepMark isRead={isRead} number={index + 1} open={open} />
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate",
                    open && "font-semibold",
                    isRead && !open && "text-muted-foreground"
                  )}
                  title={title}
                >
                  {title}
                </span>
                <span
                  className={cn(
                    "max-w-2/5 truncate font-mono text-xs",
                    !open && "text-muted-foreground"
                  )}
                  title={stepFiles.map(({ path }) => path).join("\n")}
                >
                  {names}
                </span>
                <span className="flex min-w-18 shrink-0 justify-end text-xs tabular-nums">
                  <Changes
                    additions={sum(stepFiles, "additions")}
                    deletions={sum(stepFiles, "deletions")}
                  />
                </span>
                <Chevron
                  aria-hidden
                  className="size-3.5 shrink-0 text-muted-foreground"
                />
              </button>
              {open ? (
                <>
                  <div className="flex items-center gap-4 pr-3 pb-3 pl-11">
                    <p className="wrap-anywhere min-w-0 flex-1 text-[13px]">
                      {explanation}
                    </p>
                    <Button
                      onClick={() =>
                        isRead
                          ? setRead((keys) => keys.filter((it) => it !== key))
                          : markRead(index)
                      }
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      {isRead ? "Mark as unread" : "Mark as read"}
                    </Button>
                  </div>
                  {stepFiles.map((file) => (
                    <div key={file.path}>
                      {stepFiles.length > 1 || file.previousPath ? (
                        <StepFile file={file} />
                      ) : null}
                      {renderFile(file)}
                    </div>
                  ))}
                </>
              ) : null}
            </li>
          );
        }
      )}
    </ol>
  );
}

function sum(files: CodePullRequestFile[], count: "additions" | "deletions") {
  return files.reduce((total, file) => total + file[count], 0);
}

function StepMark({
  isRead,
  number,
  open,
}: {
  isRead: boolean;
  number: number;
  open: boolean;
}) {
  if (isRead) {
    return (
      <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-emerald-600/10 text-emerald-600 dark:bg-emerald-400/15 dark:text-emerald-400">
        <Tick02Icon aria-hidden className="size-3" />
        <span className="sr-only">Read</span>
      </span>
    );
  }

  return (
    <span
      className={cn(
        "flex size-5 shrink-0 items-center justify-center rounded-full font-semibold text-xs tabular-nums",
        open
          ? "bg-foreground text-background"
          : "bg-muted text-muted-foreground"
      )}
    >
      {number}
    </span>
  );
}

function StepFile({ file }: { file: CodePullRequestFile }) {
  const name = file.previousPath
    ? `${file.previousPath} → ${file.path}`
    : file.path;

  return (
    <p className="flex items-center gap-3 border-t px-3 py-2 text-xs">
      <span className="min-w-0 flex-1 truncate font-mono" title={name}>
        {name}
      </span>
      <span className="shrink-0 tabular-nums">
        <Changes additions={file.additions} deletions={file.deletions} />
      </span>
    </p>
  );
}
