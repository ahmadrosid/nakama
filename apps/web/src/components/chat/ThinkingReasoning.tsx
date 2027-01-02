import { cn } from "@nakama/ui/utils";
import { BrainIcon } from "hugeicons-react";
import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { RunningBars } from "@/components/CodeModeSessionRow";
import { useRafCoalescedValue } from "@/hooks/use-raf-coalesced-value";
import { workedLabel } from "@/lib/elapsed-time";
import { splitThinkingLines } from "@/lib/thinking-text";
import styles from "./ThinkingReasoning.module.css";
import shimmerStyles from "./ThinkingState.module.css";

const MAX_H = 100;

const COLLAPSE_BEAT = 360;

export interface ThinkingReasoningProps {
  activityLabel?: string;
  children?: ReactNode;
  className?: string;
  isThinkingStreaming: boolean;
  isWorkActive: boolean;
  startedAt?: string;
  text: string;
  thinkingDurationMs?: number;
  toolCount?: number;
  /** Names the finished work. Without it, the line shows the time. */
  toolLabel?: ReactNode;
}

function useThinkingElapsed(
  isWorkActive: boolean,
  startedAt?: string
): number | null {
  const anchorRef = useRef<number | null>(null);
  const [elapsed, setElapsed] = useState<number | null>(null);

  useEffect(() => {
    if (!isWorkActive) {
      if (anchorRef.current !== null) {
        setElapsed(
          Math.max(1, Math.floor((Date.now() - anchorRef.current) / 1000))
        );
      }

      return;
    }

    if (anchorRef.current === null) {
      const parsed = startedAt ? new Date(startedAt).getTime() : Number.NaN;
      anchorRef.current = Number.isNaN(parsed) ? Date.now() : parsed;
    }

    const update = () => {
      setElapsed(
        Math.max(1, Math.floor((Date.now() - anchorRef.current!) / 1000))
      );
    };

    update();
    const intervalId = window.setInterval(update, 1000);

    return () => window.clearInterval(intervalId);
  }, [isWorkActive, startedAt]);

  return elapsed;
}

function ThinkingReasoningViewport({
  sentences,
  isWorkActive,
}: {
  sentences: string[];
  isWorkActive: boolean;
}) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [fade, setFade] = useState({ bottom: false, top: false });

  // Append-only stream: sealed lines keep a content-prefix key; the live tail
  // keeps a fixed key so growing text does not remount / re-fade.
  const items = useMemo(() => {
    let sealedPrefix = "";

    return sentences.map((text, index) => {
      const isLiveTail = isWorkActive && index === sentences.length - 1;

      if (isLiveTail) {
        return { fresh: true as const, key: "live-tail", text };
      }

      sealedPrefix = `${sealedPrefix}\0${text}`;

      return { fresh: false as const, key: `sealed:${sealedPrefix}`, text };
    });
  }, [sentences, isWorkActive]);

  const updateFade = () => {
    const element = viewportRef.current;

    if (!element) {
      return;
    }

    const overflows = element.scrollHeight > element.clientHeight + 1;

    if (!overflows) {
      setFade({ bottom: false, top: false });

      return;
    }

    setFade({
      bottom:
        element.scrollTop + element.clientHeight < element.scrollHeight - 1,
      top: element.scrollTop > 1,
    });
  };

  useEffect(() => {
    const element = viewportRef.current;

    if (!element) {
      return;
    }

    if (isWorkActive) {
      element.scrollTop = element.scrollHeight;
    }

    const frameId = window.requestAnimationFrame(() => {
      updateFade();
    });

    return () => window.cancelAnimationFrame(frameId);
  }, [sentences, isWorkActive]);

  const handleScroll = () => {
    updateFade();
  };

  if (items.length === 0) {
    return null;
  }

  const mask =
    fade.top || fade.bottom
      ? `linear-gradient(to bottom, transparent 0, #000 ${fade.top ? 12 : 0}px, #000 calc(100% - ${fade.bottom ? 12 : 0}px), transparent 100%)`
      : undefined;

  return (
    <div
      className={cn(styles.viewport, styles.viewportScroll)}
      onScroll={handleScroll}
      ref={viewportRef}
      style={{
        maskImage: mask,
        maxHeight: `${MAX_H}px`,
        WebkitMaskImage: mask,
      }}
    >
      <div className={styles.stream}>
        {items.map((item) => (
          <p
            className={styles.sentence}
            data-fresh={item.fresh || undefined}
            key={item.key}
          >
            {item.text}
          </p>
        ))}
      </div>
    </div>
  );
}

function useThinkingCollapse(isWorkActive: boolean, hasBody: boolean) {
  const [done, setDone] = useState(!isWorkActive && hasBody);
  // Closed while it works too: the header names the current step.
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (isWorkActive) {
      setDone(false);

      return;
    }

    if (!hasBody) {
      return;
    }

    const reducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;

    const delay = reducedMotion ? 0 : COLLAPSE_BEAT;

    const timerId = window.setTimeout(() => {
      setDone(true);
    }, delay);

    return () => window.clearTimeout(timerId);
  }, [hasBody, isWorkActive]);

  const toggle = () => setExpanded((current) => !current);

  return { done, expanded, toggle };
}

/** The one line that stands for a stretch of work, and opens it. */
export function WorkLine({
  active,
  expanded,
  label,
  moreSteps = 0,
  onToggle,
}: {
  active: boolean;
  expanded: boolean;
  label: ReactNode;
  /** Steps the label does not name. */
  moreSteps?: number;
  onToggle: () => void;
}) {
  // The bars outlive the work by one animation, so the label can slide over.
  const [showBars, setShowBars] = useState(active);

  if (active && !showBars) {
    setShowBars(true);
  }

  return (
    <button
      aria-expanded={expanded}
      aria-label="Toggle activity"
      className={cn(styles.header, expanded && styles.headerExpanded)}
      onClick={onToggle}
      type="button"
    >
      {showBars ? (
        <span
          className={cn(styles.bars, !active && styles.barsLeaving)}
          onAnimationEnd={() => setShowBars(active)}
        >
          <RunningBars />
        </span>
      ) : null}
      <span className={cn(styles.label, active && shimmerStyles.shimmer)}>
        {label}
      </span>
      {moreSteps > 0 ? (
        <span className={styles.more}>{`+${moreSteps}`}</span>
      ) : null}
      <svg
        aria-hidden="true"
        className={styles.chevron}
        height="14"
        viewBox="0 0 24 24"
        width="14"
      >
        <path
          d="m9 18 6-6-6-6"
          fill="none"
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="1.5"
        />
      </svg>
    </button>
  );
}

function thinkingLiveLabel(hasTools: boolean, isThinkingStreaming: boolean) {
  return hasTools && !isThinkingStreaming ? "Working…" : "Thinking…";
}

function ThinkingReasoningBody({
  children,
  expanded,
  hasTools,
  isWorkActive,
  sentences,
}: {
  children?: ReactNode;
  expanded: boolean;
  hasTools: boolean;
  isWorkActive: boolean;
  sentences: string[];
}) {
  const showTimeline = sentences.length > 0 || hasTools;

  return (
    <div
      aria-hidden={!expanded}
      className={cn(
        styles.collapsible,
        !expanded && styles.collapsibleCollapsed
      )}
      inert={!expanded}
    >
      <div className={styles.inner}>
        {showTimeline ? (
          <div
            className={cn(
              styles.timeline,
              hasTools && styles.timelineWithTools,
              sentences.length > 0 && styles.timelineWithReasoning
            )}
          >
            {sentences.length > 0 ? (
              <BrainIcon aria-hidden className={styles.thinkingMarker} />
            ) : null}
            {sentences.length > 0 ? (
              <ThinkingReasoningViewport
                isWorkActive={isWorkActive}
                sentences={sentences}
              />
            ) : null}
            {hasTools ? (
              <div
                className={cn(
                  styles.tools,
                  sentences.length > 0 && styles.toolsAfterReasoning
                )}
              >
                {children}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function ThinkingReasoning({
  activityLabel,
  text,
  isThinkingStreaming,
  isWorkActive,
  startedAt,
  thinkingDurationMs,
  className,
  children,
  toolCount = 0,
  toolLabel,
}: ThinkingReasoningProps) {
  const displayText = useRafCoalescedValue(text, isThinkingStreaming);

  const sentences = useMemo(
    () => splitThinkingLines(displayText),
    [displayText]
  );

  const hasBody = sentences.length > 0 || toolCount > 0;
  const workElapsed = useThinkingElapsed(isWorkActive, startedAt);

  const elapsedSeconds =
    thinkingDurationMs !== undefined &&
    Number.isFinite(thinkingDurationMs) &&
    thinkingDurationMs >= 0
      ? Math.max(1, Math.floor(thinkingDurationMs / 1000))
      : workElapsed;

  const { done, expanded, toggle } = useThinkingCollapse(isWorkActive, hasBody);

  if (!(hasBody || isWorkActive)) {
    return null;
  }

  return (
    <div className={cn(styles.root, className)}>
      <WorkLine
        active={!done}
        expanded={expanded}
        label={
          done
            ? (toolLabel ?? workedLabel(elapsedSeconds, "Activity"))
            : (activityLabel ??
              thinkingLiveLabel(toolCount > 0, isThinkingStreaming))
        }
        moreSteps={done ? toolCount - 1 : 0}
        onToggle={toggle}
      />
      <ThinkingReasoningBody
        expanded={expanded}
        hasTools={toolCount > 0}
        isWorkActive={isWorkActive}
        sentences={sentences}
      >
        {children}
      </ThinkingReasoningBody>
    </div>
  );
}
