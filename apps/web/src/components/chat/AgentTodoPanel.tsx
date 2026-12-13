import { hasActiveAgentTodos } from "@nakama/core/agent-todo";
import type { AgentTodo } from "@nakama/core/contract";
import { cn } from "@nakama/ui/utils";
import { useState } from "react";
import {
  type ComposerStackEdge,
  composerShelfPanelClass,
} from "@/lib/chat-stream";

interface AgentTodoPanelProps {
  embedded?: boolean;
  stack?: boolean;
  stackEdge?: ComposerStackEdge;
  todos: AgentTodo[];
}

// One timeline row: a 16px line plus the 10px gap to the next row.
const TODO_ROW_PITCH_PX = 26;

export function AgentTodoPanel({
  todos,
  embedded = false,
  stack = false,
  stackEdge = "start",
}: AgentTodoPanelProps) {
  const [expanded, setExpanded] = useState(true);

  if (!hasActiveAgentTodos(todos)) {
    return null;
  }

  const completedCount = todos.filter(
    (todo) => todo.status === "completed"
  ).length;

  const runningTodo =
    todos.find((todo) => todo.status === "in_progress") ??
    todos.find((todo) => todo.status === "pending");

  const position = runningTodo
    ? todos.indexOf(runningTodo) + 1
    : completedCount;

  const reachedIndex = todos.findLastIndex(
    (todo) => todo.status === "completed" || todo.status === "in_progress"
  );

  // The composer covers the bottom 8px of a stacked panel.
  const header = (
    <button
      aria-expanded={false}
      className={cn(
        "flex w-full items-center gap-2 text-left text-foreground text-xs leading-4",
        stack && "pt-[9px] pr-3 pb-[17px] pl-3.5"
      )}
      onClick={() => setExpanded(true)}
      type="button"
    >
      <TodoProgressRing completed={completedCount} total={todos.length} />
      <span className="min-w-0 flex-1 truncate font-medium">
        {runningTodo?.content ?? "Tasks"}
      </span>
      <span className="shrink-0 text-muted-foreground tabular-nums">
        {position} of {todos.length}
      </span>
      <TodoChevron className="rotate-180" />
    </button>
  );

  const timeline = (
    <div
      className="todo-panel-expand"
      data-expanded={expanded}
      inert={!expanded}
    >
      <div className="todo-panel-expand-inner overflow-hidden">
        <div
          className={cn("relative", stack && "pt-3.5 pr-3.5 pb-[22px] pl-4")}
        >
          <button
            aria-expanded
            aria-label="Collapse tasks"
            className={cn(
              "absolute z-10 flex size-4 items-center justify-center",
              stack ? "top-3.5 right-3" : "top-0 right-0"
            )}
            onClick={() => setExpanded(false)}
            type="button"
          >
            <TodoChevron />
          </button>
          <ol className="relative flex flex-col gap-2.5 pr-6 text-xs leading-4">
            <span
              aria-hidden="true"
              className="absolute top-2 bottom-2 left-[7px] w-px bg-border"
            />
            {reachedIndex > 0 ? (
              <span
                aria-hidden="true"
                className="absolute top-2 left-[7px] w-px bg-foreground"
                style={{ height: reachedIndex * TODO_ROW_PITCH_PX }}
              />
            ) : null}
            {todos.map((todo, index) => (
              <TodoRow index={index} key={todo.id} todo={todo} />
            ))}
          </ol>
        </div>
      </div>
    </div>
  );

  if (stack) {
    return (
      <div className="px-3">
        <aside
          aria-label="Agent task plan"
          className={composerShelfPanelClass(stackEdge)}
        >
          {expanded ? null : header}
          {timeline}
        </aside>
      </div>
    );
  }

  return (
    <aside
      aria-label="Agent task plan"
      className={cn(
        embedded
          ? "border-border/80 border-b px-1 pt-0.5 pb-3"
          : "mb-3 rounded-xl border border-border/80 bg-card px-4 py-3 shadow-sm"
      )}
    >
      {expanded ? null : header}
      {timeline}
    </aside>
  );
}

function TodoRow({ todo, index }: { todo: AgentTodo; index: number }) {
  return (
    <li
      className="todo-item-enter relative flex min-w-0 items-center gap-2.5"
      style={{ animationDelay: `${index * 100}ms` }}
    >
      <TodoStatusDot status={todo.status} />
      <span
        className={cn(
          "min-w-0 truncate transition-colors duration-300",
          todo.status === "in_progress"
            ? "todo-shimmer-text font-medium text-foreground"
            : "text-muted-foreground",
          todo.status === "cancelled" && "line-through"
        )}
      >
        {todo.content}
      </span>
    </li>
  );
}

function TodoStatusDot({ status }: { status: AgentTodo["status"] }) {
  if (status === "completed") {
    return (
      <span className="flex size-[15px] shrink-0 items-center justify-center rounded-full bg-foreground text-background">
        <svg
          aria-label="Completed"
          fill="none"
          height="9"
          role="img"
          stroke="currentColor"
          strokeWidth="2"
          viewBox="0 0 12 12"
          width="9"
        >
          <path d="M2.5 6.2l2.3 2.3 4.7-5" />
        </svg>
      </span>
    );
  }

  if (status === "in_progress") {
    return (
      <span
        aria-label="In progress"
        className="flex size-[15px] shrink-0 items-center justify-center rounded-full border-2 border-primary bg-card"
        role="img"
      >
        <span className="size-[5px] rounded-full bg-primary" />
      </span>
    );
  }

  return (
    <span
      aria-label={status === "cancelled" ? "Cancelled" : "Pending"}
      className="size-[15px] shrink-0 rounded-full border-[1.5px] border-neutral-300 bg-card dark:border-border"
      role="img"
    />
  );
}

function TodoProgressRing({
  completed,
  total,
}: {
  completed: number;
  total: number;
}) {
  return (
    <svg
      aria-label={`${completed} of ${total} done`}
      className="shrink-0"
      fill="none"
      height="16"
      role="img"
      strokeWidth="2"
      viewBox="0 0 16 16"
      width="16"
    >
      <circle className="stroke-border" cx="8" cy="8" r="6" />
      {completed > 0 ? (
        <circle
          className="stroke-primary"
          cx="8"
          cy="8"
          pathLength="100"
          r="6"
          strokeDasharray={`${(completed / total) * 100} 100`}
          strokeLinecap="round"
          transform="rotate(-90 8 8)"
        />
      ) : null}
    </svg>
  );
}

function TodoChevron({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      className={cn("shrink-0 text-muted-foreground", className)}
      fill="none"
      height="14"
      stroke="currentColor"
      strokeWidth="1.5"
      viewBox="0 0 14 14"
      width="14"
    >
      <path d="M3.5 5.5l3.5 3.5 3.5-3.5" />
    </svg>
  );
}
