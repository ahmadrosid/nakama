import { hasActiveAgentTodos } from "@nakama/core/agent-todo";
import type { AgentTodo } from "@nakama/core/contract";
import { cn } from "@nakama/ui/utils";
import { Tick02Icon } from "hugeicons-react";

/** The run's task plan as a timeline inside the agent's turn. */
export function AgentTodoPanel({ todos }: { todos: AgentTodo[] }) {
  if (!hasActiveAgentTodos(todos)) {
    return null;
  }

  return (
    <ol aria-label="Agent task plan" className="flex w-full flex-col pt-1">
      {todos.map((todo, index) => (
        <TodoRow
          index={index}
          key={todo.id}
          last={index === todos.length - 1}
          todo={todo}
        />
      ))}
    </ol>
  );
}

function TodoRow({
  index,
  last,
  todo,
}: {
  index: number;
  last: boolean;
  todo: AgentTodo;
}) {
  return (
    <li
      className="todo-item-enter flex w-full gap-3"
      style={{ animationDelay: `${index * 100}ms` }}
    >
      <div className="flex w-4 shrink-0 flex-col items-center">
        <TodoStatusDot status={todo.status} />
        {last ? null : (
          <span
            aria-hidden="true"
            className={cn(
              "my-1 w-px flex-1",
              todo.status === "completed" ? "bg-foreground" : "bg-border"
            )}
          />
        )}
      </div>
      <span
        className={cn(
          "min-w-0 flex-1 text-sm leading-5 transition-colors duration-300",
          !last && "pb-4",
          todo.status === "in_progress" &&
            "todo-shimmer-text font-medium text-foreground",
          todo.status === "completed" && "text-foreground",
          (todo.status === "pending" || todo.status === "cancelled") &&
            "text-muted-foreground",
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
      <span
        aria-label="Completed"
        className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full bg-foreground text-background"
        role="img"
      >
        <Tick02Icon aria-hidden="true" className="size-2.5" strokeWidth={3} />
      </span>
    );
  }

  if (status === "in_progress") {
    return (
      <span
        aria-label="In progress"
        className="relative mt-0.5 size-4 shrink-0 rounded-full border-[1.5px] border-dashed border-neutral-300 bg-background dark:border-border"
        role="img"
      >
        <span
          aria-hidden="true"
          className="-inset-[1.5px] absolute rounded-full border-[1.5px] border-transparent border-b-primary motion-safe:animate-spin"
        />
      </span>
    );
  }

  return (
    <span
      aria-label={status === "cancelled" ? "Cancelled" : "Pending"}
      className="mt-0.5 size-4 shrink-0 rounded-full border-[1.5px] border-dashed border-neutral-300 bg-background dark:border-border"
      role="img"
    />
  );
}
