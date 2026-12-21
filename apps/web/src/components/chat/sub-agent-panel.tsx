import type { AgentChannel } from "@nakama/core";
import type { ChatMessage } from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { cn } from "@nakama/ui/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircleIcon,
  ArrowLeft01Icon,
  ArrowRight01Icon,
  StopIcon,
  Tick02Icon,
} from "hugeicons-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { MessageResponse } from "@/components/ai-elements/message";
import { useOptionalChatAttachmentPanel } from "@/context/use-chat-attachment-panel";
import { buildChatPath, type ChatListItem } from "@/lib/chat-history";
import {
  formatSubAgentSubtitle,
  formatSubAgentTitle,
  formatSubAgentToolResult,
  formatToolActionLabel,
  isSubAgentTool,
  parseSubAgentResult,
} from "@/lib/chat-stream";
import { client, formatError } from "@/lib/client";
import { isCodeModeAvailable } from "@/lib/code-mode";
import { formatElapsedSeconds, useElapsedSeconds } from "@/lib/elapsed-time";
import { readString } from "@/lib/json-readers";

const POLL_MS = 3000;

/** The child chat of a sub_agent call: from its live events, then from its result. */
function subAgentSessionId(tool: ChatListItem): string | undefined {
  return (
    tool.subAgentSessionId ??
    (tool.toolStatus === "done"
      ? parseSubAgentResult(tool.toolResult)?.sessionId
      : undefined)
  );
}

/** A background child keeps answering after the tool returns, so poll until it ends. */
function useBackgroundActive(tool: ChatListItem): boolean {
  const sessionId = subAgentSessionId(tool);

  const background =
    tool.toolInput?.background === true && tool.toolStatus === "done";

  const { data } = useQuery({
    enabled: background && Boolean(sessionId),
    queryFn: () => client.getSessionStatus(sessionId ?? ""),
    queryKey: ["session-status", sessionId],
    refetchInterval: (query) =>
      query.state.status === "error" || query.state.data?.active === false
        ? false
        : POLL_MS,
  });

  return background && data?.active === true;
}

function isRunning(tool: ChatListItem): boolean {
  return tool.toolStatus === "running";
}

function durationSeconds(tool: ChatListItem): number | null {
  if (tool.toolStartedAt == null || tool.toolCompletedAt == null) {
    return null;
  }

  return Math.max(
    0,
    Math.floor((tool.toolCompletedAt - tool.toolStartedAt) / 1000)
  );
}

function statusLabel(tool: ChatListItem, active: boolean): string {
  if (active) {
    return "Running";
  }

  const status = parseSubAgentResult(tool.toolResult)?.status;

  if (status === "fail") {
    return "Failed";
  }

  if (status === "timeout") {
    return "Timed out";
  }

  return "Finished";
}

function lineActivity(tools: ChatListItem[]): string {
  const running = tools.findLast(isRunning);

  if (running) {
    return formatSubAgentSubtitle(
      running.toolInput,
      running.toolResult,
      true,
      running.subAgentActivity
    );
  }

  const [only] = tools;

  if (tools.length === 1 && only) {
    return formatSubAgentSubtitle(only.toolInput, only.toolResult, false);
  }

  const failed = tools.filter(
    (tool) => parseSubAgentResult(tool.toolResult)?.status !== "success"
  ).length;

  return failed > 0 ? `${failed} of ${tools.length} failed` : "All finished";
}

/** What the panel shows of one call; the panel updates only when it changes. */
function toolState(tool: ChatListItem): string {
  return JSON.stringify([
    tool.id,
    tool.toolStatus,
    tool.subAgentActivity,
    tool.subAgentSessionId,
    tool.toolCompletedAt,
    tool.toolResult,
  ]);
}

interface SubAgentsPanelProps {
  modelLabel?: string | null;
  profileId?: string | null;
  tools: ChatListItem[];
}

/** Opens the Agents panel for these calls, and keeps it current while open. */
function useSubAgentsPanel(
  panelId: string,
  { modelLabel, profileId, tools }: SubAgentsPanelProps
) {
  const panel = useOptionalChatAttachmentPanel();

  const content = (
    <SubAgentsPanel
      modelLabel={modelLabel}
      profileId={profileId}
      tools={tools}
    />
  );

  const panelOpen = panel?.activeId === panelId;

  // The panel holds a copy of the content, so send it when an agent changes.
  // Not on each render: the update re-renders the chat, which builds new tool objects.
  const state = tools.map(toolState).join("\n");

  useEffect(() => {
    if (panelOpen) {
      panel?.update(panelId, { content });
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `state` stands for `content`, which is new each render.
  }, [panelOpen, panelId, state, modelLabel, profileId]);

  const toggle = () => {
    if (panelOpen) {
      panel?.hide(panelId);

      return;
    }

    panel?.show({
      bodyClassName: "flex min-h-0 flex-col p-0",
      content,
      id: panelId,
      title: "Agents",
    });
  };

  return { content, hasPanel: Boolean(panel), panelOpen, toggle };
}

/** One line in the chat for the sub_agent calls of a step. It opens the Agents panel. */
export function SubAgentQuietLine(props: SubAgentsPanelProps) {
  const { tools } = props;
  const [inlineOpen, setInlineOpen] = useState(false);

  const { content, hasPanel, panelOpen, toggle } = useSubAgentsPanel(
    `sub-agents:${tools[0]?.id ?? ""}`,
    props
  );

  const active = tools.some(isRunning);
  const [only] = tools;

  const title =
    tools.length === 1 && only
      ? formatSubAgentTitle(only.toolInput)
      : `${tools.length} subagents`;

  return (
    <div className="w-full max-w-full">
      <button
        aria-expanded={hasPanel ? panelOpen : inlineOpen}
        className="group flex w-full min-w-0 items-center gap-2 py-0.5 text-left text-sm"
        onClick={() =>
          hasPanel ? toggle() : setInlineOpen((current) => !current)
        }
        type="button"
      >
        <SubAgentMark
          active={active}
          className="size-4 shrink-0 text-primary"
        />
        <span className="shrink-0 font-medium text-foreground">{title}</span>
        <span
          className={cn(
            "min-w-0 truncate text-muted-foreground",
            active && "todo-shimmer-text"
          )}
        >
          {lineActivity(tools)}
        </span>
        <ArrowRight01Icon
          aria-hidden
          className="size-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground"
        />
      </button>
      {!hasPanel && inlineOpen ? (
        <div className="mt-2 rounded-lg border border-border/50">{content}</div>
      ) : null}
    </div>
  );
}

/** The Agents button in a desktop code chat's bar: every sub_agent call of the chat. */
export function SubAgentsButton({
  channel,
  messages,
  modelLabel,
  profileId,
}: {
  channel: AgentChannel;
  messages: ChatListItem[];
  modelLabel?: string | null;
  profileId?: string | null;
}) {
  const tools = messages.filter(
    (message) => message.role === "tool" && isSubAgentTool(message.tool)
  );

  const { panelOpen, toggle } = useSubAgentsPanel("sub-agents:chat", {
    modelLabel,
    profileId,
    tools,
  });

  if (!(channel === "code" && isCodeModeAvailable() && tools.length > 0)) {
    return null;
  }

  return (
    <Button
      aria-label={`Agents (${tools.length})`}
      aria-pressed={panelOpen}
      className={cn(
        "gap-1 text-muted-foreground",
        panelOpen && "bg-accent text-foreground"
      )}
      onClick={toggle}
      size="sm"
      variant="ghost"
    >
      <SubAgentMark active={tools.some(isRunning)} className="size-4" />
      <span className="tabular-nums">{tools.length}</span>
    </Button>
  );
}

/** The Agents panel: the list of a step's sub_agent calls, then one call's detail. */
function SubAgentsPanel({ modelLabel, profileId, tools }: SubAgentsPanelProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [only] = tools;

  const selected =
    tools.length === 1 ? only : tools.find((tool) => tool.id === selectedId);

  if (selected) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {tools.length > 1 ? (
          <div className="flex shrink-0 items-center border-border/50 border-b p-2">
            <Button
              className="text-[13px] text-muted-foreground"
              onClick={() => setSelectedId(null)}
              size="sm"
              variant="ghost"
            >
              <ArrowLeft01Icon aria-hidden className="size-3.5" />
              All agents
            </Button>
          </div>
        ) : null}
        <SubAgentDetail
          key={selected.id}
          modelLabel={modelLabel}
          profileId={profileId}
          tool={selected}
        />
      </div>
    );
  }

  return (
    <ul className="flex min-h-0 flex-1 flex-col overflow-y-auto p-2">
      {tools.map((tool) => (
        <li key={tool.id}>
          <SubAgentListRow onOpen={() => setSelectedId(tool.id)} tool={tool} />
        </li>
      ))}
    </ul>
  );
}

function SubAgentListRow({
  onOpen,
  tool,
}: {
  onOpen: () => void;
  tool: ChatListItem;
}) {
  const active = useBackgroundActive(tool) || isRunning(tool);

  return (
    <button
      className="flex w-full min-w-0 items-start gap-3 rounded-md p-2 text-left hover:bg-muted/50"
      onClick={onOpen}
      type="button"
    >
      <SubAgentStatus active={active} tool={tool} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate font-medium text-foreground text-sm">
          {formatSubAgentTitle(tool.toolInput)}
        </span>
        <span className="truncate text-[13px] text-muted-foreground">
          {formatSubAgentSubtitle(
            tool.toolInput,
            tool.toolResult,
            isRunning(tool),
            tool.subAgentActivity
          )}
        </span>
      </span>
      <SubAgentTimer active={active} tool={tool} />
    </button>
  );
}

function SubAgentStatus({
  active,
  tool,
}: {
  active: boolean;
  tool: ChatListItem;
}) {
  const status = parseSubAgentResult(tool.toolResult)?.status;

  return (
    <span className="flex size-5 shrink-0 items-center justify-center">
      {active ? (
        <span
          aria-label="Running"
          className="size-3.5 animate-spin rounded-full border-2 border-primary/25 border-t-primary"
          role="img"
        />
      ) : status === "success" ? (
        <Tick02Icon
          aria-label="Finished"
          className="size-4 text-emerald-600 dark:text-emerald-400"
        />
      ) : (
        <AlertCircleIcon
          aria-label="Failed"
          className="size-4 text-red-600 dark:text-red-400"
        />
      )}
    </span>
  );
}

function SubAgentTimer({
  active,
  tool,
}: {
  active: boolean;
  tool: ChatListItem;
}) {
  const elapsed = useElapsedSeconds(isRunning(tool), tool.createdAt);
  const seconds = isRunning(tool) ? elapsed : durationSeconds(tool);

  if (seconds === null) {
    return null;
  }

  return (
    <span
      className={cn(
        "shrink-0 font-medium text-[13px] tabular-nums",
        active ? "text-primary" : "text-muted-foreground"
      )}
    >
      {formatElapsedSeconds(seconds)}
    </span>
  );
}

interface TranscriptStep {
  id: string;
  target: string;
  verb: string;
}

interface Transcript {
  reply: string | null;
  steps: TranscriptStep[];
}

/** The child chat's tool calls as "Read connect.ts" steps, and its last reply. */
function readTranscript(messages: ChatMessage[]): Transcript {
  const steps: TranscriptStep[] = [];
  let reply: string | null = null;

  for (const message of messages) {
    if (message.role !== "assistant") {
      continue;
    }

    if (message.content.trim()) {
      reply = message.content.trim();
    }

    for (const call of message.toolCalls ?? []) {
      const label = formatToolActionLabel(call.name, call.arguments);
      const split = label.indexOf(" ");

      steps.push({
        id: call.id,
        target: split > 0 ? label.slice(split + 1) : "",
        verb: split > 0 ? label.slice(0, split) : label,
      });
    }
  }

  return { reply, steps };
}

function SubAgentDetail({
  modelLabel,
  profileId,
  tool,
}: {
  modelLabel?: string | null;
  profileId?: string | null;
  tool: ChatListItem;
}) {
  const sessionId = subAgentSessionId(tool);
  const backgroundActive = useBackgroundActive(tool);
  const active = isRunning(tool) || backgroundActive;
  const task = readString(tool.toolInput?.task);

  const meta = [modelLabel, statusLabel(tool, active)]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
      <div className="flex w-full items-start gap-3">
        <SubAgentStatus active={active} tool={tool} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="font-semibold text-foreground text-sm leading-snug">
            {formatSubAgentTitle(tool.toolInput)}
          </p>
          <p className="text-[13px] text-muted-foreground">{meta}</p>
        </div>
        <SubAgentTimer active={active} tool={tool} />
      </div>

      {task ? (
        <div className="flex flex-col gap-1 rounded-md bg-muted px-3 py-2.5">
          <p className="font-medium text-muted-foreground text-xs">Task</p>
          <p className="whitespace-pre-wrap text-[13px] text-foreground">
            {task}
          </p>
        </div>
      ) : null}

      <SubAgentTranscript
        active={active}
        result={
          tool.toolStatus === "done" && !backgroundActive
            ? formatSubAgentToolResult(tool.toolResult)
            : null
        }
        sessionId={sessionId}
        tool={tool}
      />

      {sessionId ? (
        <SubAgentActions
          active={active}
          profileId={profileId}
          sessionId={sessionId}
        />
      ) : null}
    </div>
  );
}

function SubAgentTranscript({
  active,
  result,
  sessionId,
  tool,
}: {
  active: boolean;
  result: string | null;
  sessionId?: string;
  tool: ChatListItem;
}) {
  const transcript = useQuery({
    enabled: Boolean(sessionId),
    queryFn: ({ signal }) =>
      client.getSessionMessages(sessionId ?? "", { signal }),
    queryKey: ["sub-agent-transcript", sessionId],
    refetchInterval: active ? POLL_MS : false,
  });

  const { reply, steps } = readTranscript(transcript.data?.messages ?? []);
  const text = result ?? reply;

  return (
    <div className="flex w-full flex-col gap-2.5">
      {steps.map((step, index) => (
        <TranscriptStepRow
          current={active && index === steps.length - 1}
          key={step.id}
          step={step}
        />
      ))}
      {steps.length === 0 && active ? (
        <p className="todo-shimmer-text text-[13px] text-muted-foreground">
          {formatSubAgentSubtitle(
            tool.toolInput,
            tool.toolResult,
            true,
            tool.subAgentActivity
          )}
        </p>
      ) : null}
      {transcript.isError ? (
        <p className="text-[13px] text-red-600 dark:text-red-400">
          {formatError(transcript.error)}
        </p>
      ) : null}
      {text ? (
        <MessageResponse className="pt-1 text-[13px] text-foreground leading-relaxed">
          {text}
        </MessageResponse>
      ) : null}
    </div>
  );
}

function TranscriptStepRow({
  current,
  step,
}: {
  current: boolean;
  step: TranscriptStep;
}) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span
        className={cn(
          "w-12 shrink-0 font-mono text-xs",
          current ? "font-medium text-primary" : "text-muted-foreground"
        )}
      >
        {step.verb}
      </span>
      <span
        className={cn(
          "min-w-0 truncate font-mono text-foreground text-xs",
          current && "font-medium"
        )}
      >
        {step.target}
      </span>
    </div>
  );
}

function SubAgentActions({
  active,
  profileId,
  sessionId,
}: {
  active: boolean;
  profileId?: string | null;
  sessionId: string;
}) {
  const queryClient = useQueryClient();

  const stop = useMutation({
    mutationFn: () => client.stopSessionTurn(sessionId),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({
          queryKey: ["sub-agent-transcript", sessionId],
        }),
        queryClient.invalidateQueries({
          queryKey: ["session-status", sessionId],
        }),
      ]),
  });

  if (!(profileId || active)) {
    return null;
  }

  return (
    <div className="mt-auto flex w-full items-center gap-2">
      {profileId ? (
        <Button
          className="text-[13px]"
          nativeButton={false}
          render={<Link to={buildChatPath(profileId, sessionId)} />}
          variant="outline"
        >
          Open chat
          <ArrowRight01Icon aria-hidden className="size-3.5" />
        </Button>
      ) : null}
      {active ? (
        <Button
          className="text-[13px] text-muted-foreground"
          disabled={stop.isPending}
          onClick={() => stop.mutate()}
          variant="ghost"
        >
          <StopIcon aria-hidden className="size-3.5" />
          Stop
        </Button>
      ) : null}
      {stop.isError ? (
        <span className="text-[13px] text-red-600 dark:text-red-400">
          {formatError(stop.error)}
        </span>
      ) : null}
    </div>
  );
}

function SubAgentMark({
  className,
  active,
}: {
  className?: string;
  active?: boolean;
}) {
  return (
    <svg
      aria-hidden
      className={cn(active && "subagent-mark-active", className)}
      fill="none"
      viewBox="0 0 16 16"
      xmlns="http://www.w3.org/2000/svg"
    >
      <circle
        className="subagent-dot subagent-dot-top"
        cx="8"
        cy="3.5"
        fill="currentColor"
        r="1.6"
      />
      <circle
        className="subagent-dot subagent-dot-br"
        cx="12.5"
        cy="12"
        fill="currentColor"
        r="1.6"
      />
      <circle
        className="subagent-dot subagent-dot-bl"
        cx="3.5"
        cy="12"
        fill="currentColor"
        r="1.6"
      />
      <path
        className="subagent-edge subagent-edge-top-br"
        d="M8.8 4.8 11.6 10.4"
        pathLength={1}
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.2"
      />
      <path
        className="subagent-edge subagent-edge-br-bl"
        d="M10.8 12 5.2 12"
        pathLength={1}
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.2"
      />
      <path
        className="subagent-edge subagent-edge-bl-top"
        d="M4.4 10.4 7.2 4.8"
        pathLength={1}
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.2"
      />
    </svg>
  );
}
