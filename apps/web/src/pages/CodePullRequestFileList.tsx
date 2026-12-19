import type {
  CodePullRequestFile,
  CodePullRequestThread,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { Input } from "@nakama/ui/input";
import { cn } from "@nakama/ui/utils";
import {
  ArrowDown01Icon,
  ArrowRight01Icon,
  Comment01Icon,
  FileAddIcon,
  FileEditIcon,
  FileRemoveIcon,
  Folder01Icon,
} from "hugeicons-react";
import { type ReactNode, useState } from "react";

function FileIcon({ status }: { status: string }) {
  if (status === "added") {
    return (
      <FileAddIcon
        aria-label="Added"
        className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400"
      />
    );
  }

  return status === "removed" ? (
    <FileRemoveIcon
      aria-label="Removed"
      className="size-4 shrink-0 text-destructive"
    />
  ) : (
    <FileEditIcon
      aria-label="Changed"
      className="size-4 shrink-0 text-primary"
    />
  );
}

export function FileList({
  files,
  more,
  onPick,
  threads,
}: {
  files: CodePullRequestFile[];
  more: ReactNode;
  onPick: (file: string) => void;
  threads: Map<string, CodePullRequestThread[]>;
}) {
  const [filter, setFilter] = useState("");
  const [shown, setShown] = useState(false);
  const text = filter.trim().toLowerCase();

  const folders = Map.groupBy(
    files.filter((file) => file.path.toLowerCase().includes(text)),
    ({ path }) => path.slice(0, Math.max(0, path.lastIndexOf("/")))
  );

  return (
    <div className="min-w-0 @4xl:sticky @4xl:top-0">
      <Button
        aria-expanded={shown}
        className="@4xl:hidden"
        onClick={() => setShown(!shown)}
        size="sm"
        type="button"
        variant="outline"
      >
        File list
        <ArrowDown01Icon aria-hidden className={cn(shown && "rotate-180")} />
      </Button>
      <nav
        aria-label="Changed files"
        className={cn(
          "space-y-2 text-sm @4xl:mt-0 @4xl:block",
          shown ? "mt-3" : "hidden"
        )}
      >
        <Input
          aria-label="Filter files"
          onChange={(event) => setFilter(event.target.value)}
          placeholder="Filter files"
          value={filter}
        />
        <div className="space-y-2 @4xl:max-h-[calc(100cqh-5.5rem)] @4xl:overflow-y-auto">
          {[...folders].map(([folder, rows]) => (
            <details className="group" key={folder} open>
              <summary
                className={cn(
                  "flex cursor-pointer list-none items-center gap-1.5 rounded-lg px-1 py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                  !folder && "hidden"
                )}
              >
                <ArrowRight01Icon
                  aria-hidden
                  className="size-4 shrink-0 text-muted-foreground group-open:rotate-90"
                />
                <Folder01Icon
                  aria-hidden
                  className="size-4 shrink-0 text-muted-foreground"
                />
                <span className="truncate" title={folder}>
                  {folder}
                </span>
              </summary>
              <ul>
                {rows.map((file) => (
                  <li key={file.path}>
                    <FileLink
                      comments={threads.get(file.path)?.length ?? 0}
                      file={file}
                      nested={folder !== ""}
                      onPick={onPick}
                    />
                  </li>
                ))}
              </ul>
            </details>
          ))}
          {folders.size === 0 ? (
            <p className="text-muted-foreground">No matching files</p>
          ) : null}
          {more}
        </div>
      </nav>
    </div>
  );
}

function FileLink({
  comments,
  file,
  nested,
  onPick,
}: {
  comments: number;
  file: CodePullRequestFile;
  nested: boolean;
  onPick: (file: string) => void;
}) {
  return (
    <button
      className={cn(
        "flex w-full items-center gap-1.5 rounded-lg py-1 pr-2 text-left outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        nested ? "pl-6.5" : "pl-1"
      )}
      onClick={() => onPick(file.path)}
      title={file.path}
      type="button"
    >
      <FileIcon status={file.status} />
      <span className="min-w-0 flex-1 truncate">
        {file.path.slice(file.path.lastIndexOf("/") + 1)}
      </span>
      {comments > 0 ? (
        <span className="flex shrink-0 items-center gap-1 text-muted-foreground text-xs tabular-nums">
          <Comment01Icon aria-label="Comments" className="size-3.5" />
          {comments}
        </span>
      ) : null}
    </button>
  );
}
