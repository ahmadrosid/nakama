import { WebSourceToolRow } from "@/components/chat/WebSearch";
import type { ChatListItem } from "@/lib/chat-history";
import {
  buildWebFetchToolState,
  shouldRenderWebFetchToolRow,
} from "@/lib/chat-stream-web-fetch";

export function WebFetchToolRow({
  hideIcon,
  message,
}: {
  hideIcon?: boolean;
  message: ChatListItem;
}) {
  const state = buildWebFetchToolState(message);

  return (
    <WebSourceToolRow
      headerText={state.headerText ?? "page"}
      hideIcon={hideIcon}
      mode="fetch"
      sources={state.sources}
      status={state.status}
      visible={shouldRenderWebFetchToolRow(message)}
    />
  );
}
