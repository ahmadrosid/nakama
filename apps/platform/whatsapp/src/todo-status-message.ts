import {
  type AgentTodoRunState,
  TodoStatusMessage,
} from "@nakama/core/agent-todo";
import type { AgentTodo } from "@nakama/core/contract";
import type { WASocket } from "@whiskeysockets/baileys";
import { renderWhatsAppTodoStatus } from "./format";
import { rememberWhatsAppOutbound } from "./inbound-message";

export class WhatsAppTodoStatusMessage extends TodoStatusMessage {
  constructor(
    private readonly socket: WASocket | null,
    private readonly jid: string
  ) {
    super();
  }

  protected format(todos: AgentTodo[], state: AgentTodoRunState): string {
    return renderWhatsAppTodoStatus(todos, state);
  }

  protected async publish(text: string): Promise<void> {
    if (!this.socket) {
      return;
    }

    rememberWhatsAppOutbound({ jid: this.jid, text });
    await this.socket.sendMessage(this.jid, { text });
  }
}
