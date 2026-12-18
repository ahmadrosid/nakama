import type { AgentTodo } from "./contract";

export function hasActiveAgentTodos(todos: readonly AgentTodo[]): boolean {
  return todos.some(
    (todo) => todo.status === "pending" || todo.status === "in_progress"
  );
}

export function finalizeAgentTodosIfComplete(todos: AgentTodo[]): AgentTodo[] {
  if (todos.length === 0 || hasActiveAgentTodos(todos)) {
    return todos;
  }

  return [];
}

export type AgentTodoRunState = "working" | "completed" | "stopped" | "failed";

/**
 * A chat message that shows the run's todo list. Renders run one at a time,
 * and an unchanged text is not sent again. Status updates are best-effort.
 */
export abstract class TodoStatusMessage {
  private lastRendered = "";
  private lastTodos: AgentTodo[] = [];
  private pending = Promise.resolve();

  protected abstract format(
    todos: AgentTodo[],
    state: AgentTodoRunState
  ): string;

  /** Posts or edits the status message. A throw keeps the text unsent. */
  protected abstract publish(text: string): Promise<void>;

  async update(todos: AgentTodo[]): Promise<void> {
    if (todos.length === 0) {
      return;
    }

    this.lastTodos = todos.map((todo) => ({ ...todo }));
    await this.enqueueRender("working", this.lastTodos);
  }

  async complete(): Promise<void> {
    await this.enqueueTerminalState("completed");
  }

  async stop(): Promise<void> {
    await this.enqueueTerminalState("stopped");
  }

  async fail(): Promise<void> {
    await this.enqueueTerminalState("failed");
  }

  private async enqueueTerminalState(state: AgentTodoRunState): Promise<void> {
    if (this.lastTodos.length === 0) {
      return;
    }

    await this.enqueueRender(state, this.lastTodos);
  }

  private async enqueueRender(
    state: AgentTodoRunState,
    todos: AgentTodo[]
  ): Promise<void> {
    this.pending = this.pending.then(() => this.render(state, todos));
    await this.pending;
  }

  private async render(
    state: AgentTodoRunState,
    todos: AgentTodo[]
  ): Promise<void> {
    const next = this.format(todos, state);

    if (next === this.lastRendered) {
      return;
    }

    try {
      await this.publish(next);
      this.lastRendered = next;
    } catch {
      // Status updates are best-effort only.
    }
  }
}
