import {
  type AgentTodoRunState,
  TodoStatusMessage,
} from "@nakama/core/agent-todo";
import type { AgentTodo } from "@nakama/core/contract";
import { renderTelegramTodoStatus } from "./format";
import type { TelegramRichMessenger } from "./rich-message";

export class TelegramTodoStatusMessage extends TodoStatusMessage {
  private messageId: number | null = null;

  constructor(private readonly messenger: TelegramRichMessenger) {
    super();
  }

  protected format(todos: AgentTodo[], state: AgentTodoRunState): string {
    return renderTelegramTodoStatus(todos, state);
  }

  protected async publish(text: string): Promise<void> {
    if (this.messageId === null) {
      const message = await this.messenger.send(text);
      this.messageId = message?.message_id ?? null;
    } else {
      await this.messenger.edit(this.messageId, text);
    }
  }
}
