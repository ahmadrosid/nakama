import { WebSourceToolRow } from "@/components/chat/WebSearch";
import type { ChatListItem } from "@/lib/chat-history";
import {
  buildWebSearchToolState,
  shouldRenderWebSearchToolRow,
} from "@/lib/chat-stream-web-search";

export function WebSearchToolRow({
  hideIcon,
  message,
}: {
  hideIcon?: boolean;
  message: ChatListItem;
}) {
  const state = buildWebSearchToolState(message);

  return (
    <WebSourceToolRow
      headerText={state.query ?? "the web"}
      hideIcon={hideIcon}
      mode="search"
      sources={state.sources}
      status={state.status}
      visible={shouldRenderWebSearchToolRow(message)}
    />
  );
}
