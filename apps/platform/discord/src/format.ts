import { splitMessageChunks } from "@nakama/core";
import type { AgentTodo } from "@nakama/core/contract";

const DISCORD_MAX_MESSAGE_LENGTH = 2000;

export type DiscordTodoRunState =
  | "working"
  | "completed"
  | "stopped"
  | "failed";

export function splitDiscordMessage(text: string): string[] {
  return splitMessageChunks(text, DISCORD_MAX_MESSAGE_LENGTH);
}

/** First chunk of `text`, for a message edit that cannot add messages. */
export function cutDiscordMessage(text: string): string {
  return splitDiscordMessage(text)[0] ?? "";
}

export function renderDiscordTodoStatus(
  todos: AgentTodo[],
  state: DiscordTodoRunState
): string {
  const header =
    state === "completed"
      ? "✅ Completed"
      : state === "stopped"
        ? "⏹️ Stopped"
        : state === "failed"
          ? "❌ Failed"
          : "🛠️ Working";

  return [header, ...todos.map(formatDiscordTodoLine)].join("\n");
}

function formatDiscordTodoLine(todo: AgentTodo): string {
  switch (todo.status) {
    case "completed":
      return `✅ [x] ${todo.content}`;
    case "in_progress":
      return `🔄 [~] ${todo.content}`;
    case "cancelled":
      return `🚫 [-] ${todo.content}`;
    default:
      return `⏳ [ ] ${todo.content}`;
  }
}

export const HELP_TEXT = `Nakama Discord commands:

/start — welcome and pairing help
/help — show this message
/stop — stop the agent's current reply
/clear — clear chat history
/compact — compact conversation history
/new — start a new conversation
/sessions — pick an earlier conversation from this chat to resume
/resume — resume a conversation by the ID shown in /sessions
/close — close this bot conversation thread
/allow — add a Discord user to the allowed list (admin)
/org — choose an organization from a dropdown
/profile — choose a bot profile from a dropdown
/status — server and model status

In servers, @mention the bot (or a role it holds) or reply to it to chat — each mention in a parent channel opens a new thread. @mention inside another thread claims it. Pair in a DM first.`;
