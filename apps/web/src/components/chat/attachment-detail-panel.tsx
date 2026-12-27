import { Button } from "@nakama/ui/button";
import { cn } from "@nakama/ui/utils";
import {
  Cancel01Icon,
  ComputerTerminal01Icon,
  GitCompareIcon,
  LayoutAlignRightIcon,
  SmartPhone01Icon,
  WorkflowSquare01Icon,
} from "hugeicons-react";
import {
  type PointerEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
} from "react";
import { clampAttachmentPanelWidth } from "@/components/chat/attachment-panel-width";
import {
  CodeOpenTabsContext,
  SidePanelToggleContext,
} from "@/context/chat-attachment-panel-context-shared";
import { useChatAttachmentPanel } from "@/context/use-chat-attachment-panel";
import { isMacPlatform } from "@/lib/code-mode";

interface AttachmentDetailPanelProps {
  bodyClassName?: string;
  children: ReactNode;
  className?: string;
  fullscreen?: boolean;
  headerActions?: ReactNode;
  headerClassName?: string;
  /** Shows the subtitle beside the title instead of under it. */
  inlineSubtitle?: boolean;
  leading?: ReactNode;
  onClose: () => void;
  /** Called once when a drag ends, with the width the user chose. */
  onResizeEnd?: (width: number) => void;
  onWidthChange: (width: number) => void;
  resizable?: boolean;
  /** False when the content draws its own header row, such as tabs. */
  showHeader?: boolean;
  subtitle?: string | null;
  /** A row of tabs in place of the title, actions and close button. */
  tabs?: ReactNode;
  title: string;
  typeLabel?: string | null;
  width: number;
}

export function AttachmentDetailPanel({
  title,
  typeLabel,
  subtitle,
  inlineSubtitle = false,
  leading,
  children,
  headerActions,
  headerClassName,
  showHeader = true,
  tabs,
  bodyClassName,
  resizable = true,
  fullscreen = false,
  width,
  onWidthChange,
  onResizeEnd,
  onClose,
  className,
}: AttachmentDetailPanelProps) {
  const draggingRef = useRef(false);

  const clampWidth = useCallback(
    (nextWidth: number) => clampAttachmentPanelWidth(nextWidth),
    []
  );

  useEffect(() => {
    if (fullscreen) {
      return;
    }

    function handleResize() {
      const clamped = clampWidth(width);

      if (clamped !== width) {
        onWidthChange(clamped);
      }
    }

    handleResize();
    window.addEventListener("resize", handleResize);

    return () => window.removeEventListener("resize", handleResize);
  }, [clampWidth, fullscreen, onWidthChange, width]);

  const updateWidthFromPointer = useCallback(
    (clientX: number) => {
      onWidthChange(clampWidth(window.innerWidth - clientX));
    },
    [clampWidth, onWidthChange]
  );

  function handleResizePointerDown(event: PointerEvent<HTMLDivElement>) {
    if (!resizable || fullscreen) {
      return;
    }

    event.preventDefault();
    draggingRef.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    updateWidthFromPointer(event.clientX);
  }

  function handleResizePointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!draggingRef.current) {
      return;
    }

    updateWidthFromPointer(event.clientX);
  }

  function handleResizePointerUp(event: PointerEvent<HTMLDivElement>) {
    if (!draggingRef.current) {
      return;
    }

    draggingRef.current = false;
    onResizeEnd?.(clampWidth(window.innerWidth - event.clientX));

    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }

    document.body.style.cursor = "";
    document.body.style.userSelect = "";
  }

  return (
    <aside
      className={cn(
        "relative flex min-h-0 shrink-0 flex-col border-border border-l bg-background",
        fullscreen
          ? "left-0 w-full min-w-0 flex-1"
          : "max-w-[50vw] lg:max-w-[75vw]",
        // As a resizable column this clamps to about 195px on a phone, so
        // there it takes the screen whatever the caller asked for. `w-full!`
        // is what beats the inline width below.
        "max-md:left-0 max-md:w-full! max-md:min-w-0 max-md:max-w-none max-md:flex-1",
        className
      )}
      data-fullscreen={fullscreen || undefined}
      data-slot="attachment-detail-panel"
      style={fullscreen ? undefined : { width }}
    >
      {resizable && !fullscreen ? (
        <div
          aria-label="Resize panel"
          aria-orientation="vertical"
          className="absolute inset-y-0 left-0 z-10 w-1.5 -translate-x-1/2 cursor-col-resize touch-none before:absolute before:inset-y-0 before:left-1/2 before:w-px before:-translate-x-1/2 before:bg-transparent hover:before:bg-border active:before:bg-border max-md:hidden"
          onPointerCancel={handleResizePointerUp}
          onPointerDown={handleResizePointerDown}
          onPointerMove={handleResizePointerMove}
          onPointerUp={handleResizePointerUp}
          role="separator"
        />
      ) : null}
      <div className="@container relative flex min-h-0 flex-1 flex-col">
        {tabs && showHeader ? (
          <PanelTabRow>{tabs}</PanelTabRow>
        ) : showHeader ? (
          <PanelHeader
            headerActions={headerActions}
            headerClassName={headerClassName}
            inlineSubtitle={inlineSubtitle}
            leading={leading}
            onClose={onClose}
            subtitle={subtitle}
            title={title}
            typeLabel={typeLabel}
          />
        ) : null}
        <div
          className={cn("min-h-0 flex-1 overflow-y-auto p-4", bodyClassName)}
        >
          {children}
        </div>
      </div>
    </aside>
  );
}

function PanelTitle({
  inlineSubtitle,
  subtitle,
  title,
}: {
  inlineSubtitle: boolean;
  subtitle?: string | null;
  title: string;
}) {
  return (
    <div
      className={cn("min-w-0", inlineSubtitle && "flex items-baseline gap-2")}
    >
      <h2 className="truncate font-medium text-sm">{title}</h2>
      {subtitle ? (
        <p
          className={cn(
            "truncate text-muted-foreground",
            inlineSubtitle ? "text-13" : "mt-0.5 text-xs"
          )}
        >
          {subtitle}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The header row of a panel that shows tabs. On a narrow screen the panel
 * covers the chat and its Side panel button, so the row has a close button.
 */
export function PanelTabRow({ children }: { children: ReactNode }) {
  const { closePanel } = useContext(CodeOpenTabsContext);
  const sidePanelToggle = useContext(SidePanelToggleContext);

  return (
    <div className="flex h-12 shrink-0 items-center gap-1 border-border/50 border-b pr-4 pl-3">
      {children}
      {sidePanelToggle ? (
        <div className="ml-auto shrink-0 max-md:hidden">{sidePanelToggle}</div>
      ) : null}
      <Button
        aria-label="Close panel"
        className="ml-auto shrink-0 text-muted-foreground md:hidden"
        onClick={closePanel}
        size="icon-sm"
        variant="ghost"
      >
        <Cancel01Icon aria-hidden className="size-4" />
      </Button>
    </div>
  );
}

/** The page header's place for the Side panel button: an open panel has it. */
export function ClosedPanelOnly({ children }: { children: ReactNode }) {
  return useChatAttachmentPanel().isOpen ? null : children;
}

/** The button at the right of a Code mode header that opens the side panel. */
export function SidePanelToggle({
  isOpen,
  onClick,
}: {
  isOpen: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      aria-label="Side panel"
      aria-pressed={isOpen}
      className={cn(
        "text-muted-foreground",
        isOpen && "bg-accent text-foreground"
      )}
      onClick={onClick}
      size="icon-sm"
      title="Side panel"
      variant="ghost"
    >
      <LayoutAlignRightIcon aria-hidden className="size-4" strokeWidth={1.75} />
    </Button>
  );
}

/**
 * The panels a Code chat can show, each with its shortcut. A row with no
 * action is off: every panel needs a session.
 */
export function CodePanelRows({
  changes,
  onChanges,
  onJobs,
  onSimulator,
  onTerminal,
  simulator,
}: {
  changes?: { added: number; removed: number };
  onChanges?: () => void;
  onJobs?: () => void;
  onSimulator?: () => void;
  onTerminal?: () => void;
  /** Whether this computer can show the Simulator panel. */
  simulator: boolean;
}) {
  const mac = isMacPlatform();

  const items = [
    {
      counts: changes,
      icon: GitCompareIcon,
      label: "Changes",
      open: onChanges,
      shortcut: mac ? "⇧⌘D" : "Ctrl+Shift+D",
    },
    {
      icon: ComputerTerminal01Icon,
      label: "Terminal",
      open: onTerminal,
      shortcut: mac ? "⌘J" : "Ctrl+J",
    },
    { icon: WorkflowSquare01Icon, label: "Background jobs", open: onJobs },
    ...(simulator
      ? [{ icon: SmartPhone01Icon, label: "Simulator", open: onSimulator }]
      : []),
  ];

  return (
    <div className="grid flex-1 place-items-center overflow-y-auto p-4">
      <ul className="flex w-full max-w-64 flex-col gap-1">
        {items.map(({ counts, icon: Icon, label, open, shortcut }) => (
          <li key={label}>
            <button
              className="flex h-9 w-full items-center gap-2.5 rounded-md px-2 text-left text-sm enabled:hover:bg-muted/60 disabled:opacity-50"
              disabled={!open}
              onClick={open}
              type="button"
            >
              <Icon aria-hidden className="size-4 shrink-0" />
              <span className="min-w-0 truncate">{label}</span>
              {counts && counts.added + counts.removed > 0 ? (
                <span className="shrink-0 text-xs tabular-nums">
                  <span className="text-diff-add">+{counts.added}</span>{" "}
                  <span className="text-diff-del">−{counts.removed}</span>
                </span>
              ) : null}
              {shortcut ? (
                <kbd className="ml-auto shrink-0 font-sans text-muted-foreground text-xs">
                  {shortcut}
                </kbd>
              ) : null}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** One tab in a panel header. The selected tab has a close button. */
export function PanelTab({
  icon,
  label,
  onClose,
  onSelect,
  selected,
}: {
  icon: ReactNode;
  label: string;
  onClose?: () => void;
  onSelect: () => void;
  selected: boolean;
}) {
  return (
    <div
      className={cn(
        "flex h-7 shrink-0 items-center gap-1.5 rounded-md text-[13px]",
        selected
          ? "bg-muted/80 pr-1.5 pl-2 font-medium text-foreground"
          : "px-2 text-muted-foreground hover:bg-muted/50"
      )}
    >
      <button
        aria-pressed={selected}
        className="flex h-full items-center gap-1.5"
        onClick={onSelect}
        type="button"
      >
        {icon}
        {label}
      </button>
      {selected && onClose ? (
        <button
          aria-label={`Close ${label}`}
          className="grid size-4 place-items-center rounded-sm text-muted-foreground hover:text-foreground"
          onClick={onClose}
          type="button"
        >
          <Cancel01Icon aria-hidden className="size-3" />
        </button>
      ) : null}
    </div>
  );
}

function PanelHeader({
  headerActions,
  headerClassName,
  inlineSubtitle = false,
  leading,
  onClose,
  subtitle,
  title,
  typeLabel,
}: Pick<
  AttachmentDetailPanelProps,
  | "headerActions"
  | "headerClassName"
  | "inlineSubtitle"
  | "leading"
  | "onClose"
  | "subtitle"
  | "title"
  | "typeLabel"
>) {
  const sidePanelToggle = useContext(SidePanelToggleContext);

  return (
    <div
      className={cn(
        "h-12 shrink-0 items-center gap-3 border-border border-b px-4",
        leading ? "grid grid-cols-[1fr_auto_1fr]" : "flex justify-between",
        headerClassName
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <PanelTitle
          inlineSubtitle={inlineSubtitle}
          subtitle={leading ? null : subtitle}
          title={title}
        />
        {typeLabel ? (
          <span className="@lg:inline hidden shrink-0 rounded border border-border px-1.5 font-medium text-[11px] text-muted-foreground uppercase tracking-wide">
            {typeLabel}
          </span>
        ) : null}
      </div>
      {leading}
      <div className="flex shrink-0 items-center justify-end gap-1">
        {headerActions}
        {/* The Side panel button closes these panels, so it takes the place
            of the close button. */}
        {sidePanelToggle ?? (
          <Button
            aria-label="Close attachment panel"
            onClick={onClose}
            size="icon-sm"
            type="button"
            variant="ghost"
          >
            <Cancel01Icon className="size-4" />
          </Button>
        )}
      </div>
    </div>
  );
}
