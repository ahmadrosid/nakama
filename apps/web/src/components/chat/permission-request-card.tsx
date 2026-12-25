import type {
  PermissionDecision,
  PermissionRequest,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@nakama/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@nakama/ui/dropdown-menu";
import { ArrowDown01Icon } from "hugeicons-react";
import { useMemo, useState } from "react";
import { buildFileDiffRows, FileDiff } from "@/components/file-diff";

const FILE_TITLES = {
  create: "Create this file?",
  delete: "Delete this file?",
  edit: "Edit this file?",
} as const;

function requestTitle(request: PermissionRequest): string {
  switch (request.kind) {
    case "command":
      return "Run this command?";
    case "file":
      return FILE_TITLES[request.action];
    default:
      return "Use this tool?";
  }
}

function requestDetail(request: PermissionRequest): string {
  switch (request.kind) {
    case "command":
      return request.command;
    case "file":
      return request.path;
    default:
      return `${request.tool}\n${request.input}`;
  }
}

function alwaysLabel(request: PermissionRequest): string {
  return request.kind === "file"
    ? "Allow all edits in this session"
    : `Always allow ${request.always}`;
}

/**
 * The tool call a Code chat in Ask mode waits for, above its box. Give it the
 * request id as key, so a new request starts with its buttons on.
 */
export function PermissionRequestCard({
  onAnswer,
  request,
}: {
  onAnswer: (decision: PermissionDecision) => Promise<boolean>;
  request: PermissionRequest | null;
}) {
  return request ? <RequestCard onAnswer={onAnswer} request={request} /> : null;
}

function RequestCard({
  onAnswer,
  request,
}: {
  /** Gives false when the answer did not arrive, so the user can try again. */
  onAnswer: (decision: PermissionDecision) => Promise<boolean>;
  request: PermissionRequest;
}) {
  const [answering, setAnswering] = useState(false);
  const [diffOpen, setDiffOpen] = useState(false);
  const title = requestTitle(request);
  const change = request.kind === "file" ? request.change : null;

  const rows = useMemo(
    () => (change ? buildFileDiffRows(change.before, change.after) : []),
    [change]
  );

  const answer = async (decision: PermissionDecision) => {
    setAnswering(true);

    if (!(await onAnswer(decision))) {
      setAnswering(false);
    }
  };

  return (
    <section
      aria-label={title}
      className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[14px] border border-border bg-background py-3 pr-3 pl-4 shadow-xs"
    >
      <div className="flex min-w-0 flex-1 basis-60 flex-col gap-0.5">
        <p className="font-medium text-foreground text-sm" role="status">
          {title}
        </p>
        <div className="flex min-w-0 items-baseline gap-2 font-mono text-[13px] text-muted-foreground">
          <pre className="max-h-40 min-w-0 overflow-auto whitespace-pre-wrap break-all">
            {requestDetail(request)}
          </pre>
          {change ? (
            <span className="shrink-0">
              <span className="text-emerald-700 dark:text-emerald-300">
                +{rows.filter((row) => row.type === "add").length}
              </span>{" "}
              <span className="text-red-600 dark:text-red-400">
                −{rows.filter((row) => row.type === "del").length}
              </span>
            </span>
          ) : null}
        </div>
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        {change ? (
          <Button
            className="text-muted-foreground"
            onClick={() => setDiffOpen(true)}
            type="button"
            variant="ghost"
          >
            View diff
          </Button>
        ) : null}
        <Button
          disabled={answering}
          onClick={() => answer("deny")}
          type="button"
          variant="ghost"
        >
          Deny
        </Button>
        <div className="flex">
          <Button
            className={request.always === null ? undefined : "rounded-r-none"}
            disabled={answering}
            onClick={() => answer("allow")}
            type="button"
          >
            Allow
          </Button>
          {request.always === null ? null : (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    aria-label="More allow options"
                    className="w-7 rounded-l-none border-l-primary-foreground/20"
                    disabled={answering}
                    size="icon"
                    type="button"
                  />
                }
              >
                <ArrowDown01Icon aria-hidden className="size-3.5" />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className="w-auto max-w-80"
                side="top"
              >
                <DropdownMenuItem
                  className="break-all"
                  onClick={() => answer("always")}
                >
                  {alwaysLabel(request)}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>
      {change ? (
        <Dialog onOpenChange={setDiffOpen} open={diffOpen}>
          <DialogContent className="w-[min(96vw,56rem)] grid-cols-1 sm:max-w-4xl">
            <DialogHeader>
              <DialogTitle className="break-all pr-8">
                {requestDetail(request)}
              </DialogTitle>
            </DialogHeader>
            <FileDiff rows={rows} wrap />
          </DialogContent>
        </Dialog>
      ) : null}
    </section>
  );
}
