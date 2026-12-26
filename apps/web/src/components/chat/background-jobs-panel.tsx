import type { AgentChannel } from "@nakama/core";
import type { BackgroundJob } from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { toast } from "@nakama/ui/toast";
import { cn } from "@nakama/ui/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useChatAttachmentPanel } from "@/context/use-chat-attachment-panel";
import { client, formatError } from "@/lib/client";
import { isCodeModeAvailable } from "@/lib/code-mode";
import { queryKeys } from "@/lib/query-keys";

const PANEL_ID = "background-jobs";

const OUTPUT_POLL_MS = 1000;

/** The chat's jobs. `useChatJobs` on the chat page keeps them current. */
function useJobs(sessionId: string, enabled = true): BackgroundJob[] {
  const { data } = useQuery({
    enabled,
    gcTime: 0,
    queryFn: () => client.getSessionJobs(sessionId),
    queryKey: queryKeys.sessionJobs(sessionId),
  });

  return data?.jobs ?? [];
}

function JobDot({ running }: { running: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "size-2 shrink-0 rounded-full",
        running
          ? "animate-pulse bg-emerald-600 dark:bg-emerald-400"
          : "border border-muted-foreground"
      )}
    />
  );
}

/** The button in a desktop code chat's bar, while a job runs. */
/** Opens the Background jobs panel of a desktop code chat. */
export function useShowBackgroundJobsPanel(sessionId: string, enabled = true) {
  const { show } = useChatAttachmentPanel();
  const jobs = useJobs(sessionId, enabled && isCodeModeAvailable());

  const showPanel = () =>
    show({
      bodyClassName: "flex min-h-0 flex-col p-0",
      content: (
        <BackgroundJobsPanel
          hiddenIds={jobs
            .filter((job) => job.exitCode !== null)
            .map((job) => job.id)}
          sessionId={sessionId}
        />
      ),
      id: PANEL_ID,
      title: "Background jobs",
    });

  return { jobs, showPanel };
}

export function BackgroundJobsButton({
  channel,
  sessionId,
}: {
  channel: AgentChannel;
  sessionId: string;
}) {
  const panel = useChatAttachmentPanel();

  const { jobs, showPanel } = useShowBackgroundJobsPanel(
    sessionId,
    channel === "code"
  );

  const running = jobs.filter((job) => job.exitCode === null).length;
  const open = panel.activeId === PANEL_ID;

  if (running === 0) {
    return null;
  }

  return (
    <Button
      aria-label={`Background jobs (${running} running)`}
      aria-pressed={open}
      className={cn(
        "gap-1.5 text-muted-foreground",
        open && "bg-accent text-foreground"
      )}
      onClick={() => (open ? panel.hide(PANEL_ID) : showPanel())}
      size="sm"
      variant="ghost"
    >
      <JobDot running />
      <span className="tabular-nums">{running} running</span>
    </Button>
  );
}

export function BackgroundJobsPanel({
  hiddenIds = [],
  sessionId,
}: {
  /** Jobs that ended before the panel opened. */
  hiddenIds?: string[];
  sessionId: string;
}) {
  const all = useJobs(sessionId);
  const hidden = new Set(hiddenIds);

  const runningCommands = new Set(
    all.flatMap((job) => (job.exitCode === null ? [job.command] : []))
  );

  // A job that ends while the panel is open stays, until it runs again.
  const jobs = all.filter(
    (job) =>
      job.exitCode === null ||
      !(hidden.has(job.id) || runningCommands.has(job.command))
  );

  // Undefined until the user picks: one job needs no click to show its output.
  const [pickedId, setPickedId] = useState<string | null>();

  const openId =
    pickedId === undefined && jobs.length === 1 ? jobs[0]?.id : pickedId;

  if (jobs.length === 0) {
    return (
      <p className="p-4 text-[13px] text-muted-foreground">No jobs running</p>
    );
  }

  return (
    <ul className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-2">
      {jobs.map((job) => (
        <JobRow
          job={job}
          key={job.id}
          onToggle={() => setPickedId(job.id === openId ? null : job.id)}
          open={job.id === openId}
          sessionId={sessionId}
        />
      ))}
    </ul>
  );
}

function JobRow({
  job,
  onToggle,
  open,
  sessionId,
}: {
  job: BackgroundJob;
  onToggle: () => void;
  open: boolean;
  sessionId: string;
}) {
  const queryClient = useQueryClient();
  const running = job.exitCode === null;

  const stop = useMutation({
    mutationFn: () => client.stopSessionJob(sessionId, job.id),
    onError: (error) => toast(formatError(error)),
    onSettled: () =>
      queryClient.invalidateQueries({
        queryKey: queryKeys.sessionJobs(sessionId),
      }),
  });

  return (
    <li className="flex flex-col">
      <div className="flex min-w-0 items-center gap-2 rounded-md pr-1 hover:bg-muted/50">
        <button
          aria-expanded={open}
          className="flex h-9 min-w-0 flex-1 items-center gap-2.5 pl-2 text-left"
          onClick={onToggle}
          type="button"
        >
          <JobDot running={running} />
          <span
            className="min-w-0 flex-1 truncate font-mono text-foreground text-xs"
            title={job.command}
          >
            {job.command}
          </span>
          <span className="shrink-0 text-[13px] text-muted-foreground">
            {running ? "Running" : `Exit ${job.exitCode}`}
          </span>
        </button>
        {running ? (
          <Button
            aria-label={`Stop ${job.command}`}
            disabled={stop.isPending}
            onClick={() => stop.mutate()}
            size="sm"
            variant="ghost"
          >
            Stop
          </Button>
        ) : null}
      </div>
      {open ? <JobOutput jobId={job.id} sessionId={sessionId} /> : null}
    </li>
  );
}

function JobOutput({ jobId, sessionId }: { jobId: string; sessionId: string }) {
  const { data, error } = useQuery({
    gcTime: 0,
    queryFn: () => client.getSessionJob(sessionId, jobId),
    queryKey: [...queryKeys.sessionJobs(sessionId), jobId],
    refetchInterval: (query) =>
      query.state.data && query.state.data.exitCode !== null
        ? false
        : OUTPUT_POLL_MS,
  });

  return (
    // Reversed, so the newest output stays in view.
    <div className="mt-1 mb-2 flex max-h-96 flex-col-reverse overflow-auto rounded-md bg-muted">
      <pre className="whitespace-pre-wrap break-words px-3 py-2.5 font-mono text-foreground text-xs">
        {error
          ? formatError(error)
          : data && (data.output.trimEnd() || "No output")}
      </pre>
    </div>
  );
}
