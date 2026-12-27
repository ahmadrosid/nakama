import { createContext, type ReactNode, useContext } from "react";

export interface ChatAttachmentPanelConfig {
  bodyClassName?: string;
  content: ReactNode;
  defaultWidth?: number;
  /** Width that ignores the saved panel width. The panel is not resizable. */
  fixedWidth?: number;
  fullscreen?: boolean;
  headerActions?: ReactNode;
  /** The content draws its own header row, such as tabs. */
  hideHeader?: boolean;
  id: string;
  leading?: ReactNode;
  onClose?: () => void | Promise<void>;
  resizable?: boolean;
  /** Saved for the chat, so the same panel opens again after a reload. */
  restoreKey?: string;
  subtitle?: string | null;
  title: string;
  typeLabel?: string | null;
}

/** In-flight prior-panel close so rapid show() swaps do not re-fire onClose. */
export type AttachmentPanelCloseInFlight = {
  id: string;
  promise: Promise<void>;
} | null;

/**
 * Starts (or reuses) `current.onClose`. Returns null when there is nothing to
 * await.
 */
export function beginAttachmentPanelClose(
  current: Pick<ChatAttachmentPanelConfig, "id" | "onClose"> | null,
  inFlight: { current: AttachmentPanelCloseInFlight }
): Promise<void> | null {
  if (!current) {
    return null;
  }

  if (inFlight.current?.id === current.id) {
    return inFlight.current.promise;
  }

  if (!current.onClose) {
    return null;
  }

  const id = current.id;

  const promise = Promise.resolve(current.onClose()).finally(() => {
    if (inFlight.current?.id === id) {
      inFlight.current = null;
    }
  });

  inFlight.current = { id, promise };

  return promise;
}

export interface ChatAttachmentPanelContextValue {
  activeId: string | null;
  hide: (id?: string) => void;
  isFullscreen: boolean;
  isOpen: boolean;
  /**
   * Called by a card as it mounts. Runs `open` if this card shows the panel
   * that was open when the chat was last left. Returns a cleanup for unmount.
   */
  requestRestore: (
    restoreKey: string,
    id: string,
    open: () => void
  ) => () => void;
  show: (config: ChatAttachmentPanelConfig) => void;
  update: (
    id: string,
    patch: Partial<Omit<ChatAttachmentPanelConfig, "id">>
  ) => void;
}

/**
 * The tabs that switch between the panels of a Code chat. The Terminal panel
 * puts them before its own tabs.
 */
export const CodePanelTabsContext = createContext<ReactNode>(null);

/**
 * The Side panel button of a Code page. The open panel shows it at the right
 * of its header, so it stays at the window edge.
 */
export const SidePanelToggleContext = createContext<ReactNode>(null);

/** Which Code chat panels have a tab: the ones opened and not closed since. */
export const CodeOpenTabsContext = createContext<{
  /** Closes the open panel as its own close button does. Its tab stays. */
  closePanel: () => void;
  /** Closes a tab. The tab used before it opens, if there is one. */
  closeTab: (id: string) => void;
  openTabs: string[];
}>({
  closePanel: () => undefined,
  closeTab: () => undefined,
  openTabs: [],
});

export const ChatAttachmentPanelContext =
  createContext<ChatAttachmentPanelContextValue | null>(null);

/**
 * The code chat whose project holds this chat's artifacts/. Null outside a
 * code chat, and for an artifact of another profile.
 */
export const CodeArtifactSessionContext = createContext<string | undefined>(
  undefined
);

/** The code session to read `ownerProfileId`'s artifacts through, or null. */
export function useCodeArtifactSessionId(
  ownerProfileId?: string
): string | null {
  const sessionId = useContext(CodeArtifactSessionContext);

  return ownerProfileId ? null : (sessionId ?? null);
}
