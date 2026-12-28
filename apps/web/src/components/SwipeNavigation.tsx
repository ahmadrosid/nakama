import { cn } from "@nakama/ui/utils";
import { ArrowLeft01Icon, ArrowRight01Icon } from "hugeicons-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { canStepHistory } from "@/lib/navigation";

declare global {
  interface Navigation {
    readonly canGoBack: boolean;
    readonly canGoForward: boolean;
  }

  interface WheelEvent {
    /** True once the fingers are up and macOS keeps the scroll moving. */
    readonly momentum?: boolean;
    readonly wheelDeltaX: number;
  }

  interface Window {
    readonly navigation: Navigation;
  }
}

const START_DISTANCE = 12;

const SWIPE_DISTANCE = 120;

const VERTICAL_SLOP = 20;

interface Gesture {
  direction: number;
  settled: boolean;
  smooth: boolean;
  step: -1 | 1 | null;
  x: number;
  y: number;
}

function newGesture(): Gesture {
  return {
    direction: 0,
    settled: false,
    smooth: false,
    step: null,
    x: 0,
    y: 0,
  };
}

function canScrollSideways(event: WheelEvent) {
  return event.composedPath().some((node) => {
    if (!(node instanceof HTMLElement)) {
      return false;
    }

    const room = node.scrollWidth - node.clientWidth;

    if (
      room <= 1 ||
      !(
        node instanceof HTMLInputElement ||
        /auto|scroll/.test(getComputedStyle(node).overflowX)
      )
    ) {
      return false;
    }

    return event.deltaX < 0 ? node.scrollLeft > 0 : node.scrollLeft < room - 1;
  });
}

function isBlocked(event: WheelEvent, { x, y }: Gesture) {
  return (
    (Math.abs(y) > VERTICAL_SLOP && Math.abs(y) * 2 > Math.abs(x)) ||
    (event.target instanceof Element &&
      event.target.closest("[data-no-swipe]") !== null) ||
    (event.deltaX !== 0 && canScrollSideways(event))
  );
}

/**
 * A mouse wheel moves in steps of 120, which macOS speeds up in `deltaX` only.
 * On a trackpad `wheelDeltaX` is always `deltaX` times -3, rounded.
 */
function isMouseWheel(event: WheelEvent) {
  return Math.abs(event.wheelDeltaX + event.deltaX * 3) > 1.5;
}

function SwipeArrow({ progress, step }: { progress: number; step: -1 | 1 }) {
  const back = step === -1;
  const Icon = back ? ArrowLeft01Icon : ArrowRight01Icon;

  return (
    <div
      className={cn(
        "absolute top-1/2 grid size-11 place-items-center rounded-full border shadow-lg",
        back ? "left-3" : "right-3",
        progress === 1
          ? "border-primary bg-primary text-primary-foreground"
          : "border-border bg-popover text-muted-foreground",
        progress === 0
          ? "transition duration-200 motion-reduce:transition-none"
          : "transition-colors duration-150"
      )}
      style={{
        opacity: progress,
        transform: `translate(${step * (1 - progress) * 56}px, -50%)`,
      }}
    >
      <Icon className="size-5" />
    </div>
  );
}

export function SwipeNavigation() {
  const ref = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const [swipe, setSwipe] = useState({ progress: 0, step: -1 });

  const onSwipe = useEffectEvent((step: -1 | 1) => {
    if (canStepHistory(step)) {
      void navigate(step);
    }
  });

  useEffect(() => {
    const content = ref.current?.parentElement;
    const desktop = window.nakamaDesktop;

    if (!(content && desktop?.onScrollEnd && desktop.swipeEnabled)) {
      return;
    }

    const { onScrollEnd, swipeEnabled } = desktop;

    let gesture = newGesture();

    const progress = () =>
      Math.min(
        Math.max((gesture.x * gesture.direction) / SWIPE_DISTANCE, 0),
        1
      );

    const show = () => {
      const { step } = gesture;

      if (step) {
        setSwipe({ progress: gesture.settled ? 0 : progress(), step });
      }
    };

    const start = async (current: Gesture) => {
      const enabled = await swipeEnabled().catch((error) => {
        console.error(error);

        return false;
      });

      const step = current.direction > 0 ? 1 : -1;

      const canGo =
        step === 1
          ? window.navigation.canGoForward
          : window.navigation.canGoBack;

      if (enabled && canGo) {
        current.step = step;
        show();
      } else {
        current.settled = true;
      }
    };

    const release = () => {
      const { settled, step } = gesture;
      const go = !settled && progress() === 1;

      gesture.settled = true;
      show();

      if (go && step) {
        onSwipe(step);
      }
    };

    const settle = () => {
      gesture.settled = true;
      show();
    };

    // The compositor can scroll before `onWheel` reads `scrollLeft`, so a
    // scroller near its edge shows that it took the gesture only here.
    const scrolled = new WeakMap<Element, number>();

    const onScroll = ({ target }: Event) => {
      if (!(target instanceof Element)) {
        return;
      }

      const moved = target.scrollLeft !== (scrolled.get(target) ?? 0);
      scrolled.set(target, target.scrollLeft);

      if (moved && gesture.x !== 0) {
        settle();
      }
    };

    const stopScrollEnd = onScrollEnd(() => {
      release();
      requestAnimationFrame(() => {
        gesture = newGesture();
      });
    });

    const onWheel = (event: WheelEvent) => {
      const ignored = event.defaultPrevented || event.ctrlKey;

      if (gesture.settled || (ignored && gesture.direction === 0)) {
        return;
      }

      gesture.x += event.deltaX;
      gesture.y += event.deltaY;

      if (
        ignored ||
        event.shiftKey ||
        event.buttons !== 0 ||
        isMouseWheel(event) ||
        (Math.abs(gesture.y) > VERTICAL_SLOP &&
          Math.abs(gesture.y) > Math.abs(gesture.x)) ||
        (gesture.direction === 0 && isBlocked(event, gesture))
      ) {
        settle();

        return;
      }

      // A wheel step without speed-up looks like a trackpad moving 40 px.
      gesture.smooth ||= event.wheelDeltaX % 120 !== 0;

      if (gesture.direction === 0) {
        if (
          gesture.smooth &&
          Math.abs(gesture.x) >= START_DISTANCE &&
          Math.abs(gesture.x) > Math.abs(gesture.y) * 2
        ) {
          gesture.direction = Math.sign(gesture.x);
          void start(gesture);
        }

        return;
      }

      if (gesture.step && progress() === 1 && event.momentum) {
        release();
      } else {
        show();
      }
    };

    content.addEventListener("wheel", onWheel, { passive: true });
    content.addEventListener("scroll", onScroll, {
      capture: true,
      passive: true,
    });

    return () => {
      stopScrollEnd();
      content.removeEventListener("wheel", onWheel);
      content.removeEventListener("scroll", onScroll, { capture: true });
    };
  }, []);

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-40 overflow-hidden"
      ref={ref}
    >
      <SwipeArrow progress={swipe.step === -1 ? swipe.progress : 0} step={-1} />
      <SwipeArrow progress={swipe.step === 1 ? swipe.progress : 0} step={1} />
    </div>
  );
}
