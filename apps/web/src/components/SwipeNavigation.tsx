import { cn } from "@nakama/ui/utils";
import { ArrowLeft01Icon, ArrowRight01Icon } from "hugeicons-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

declare global {
  interface Navigation {
    readonly canGoBack: boolean;
    readonly canGoForward: boolean;
  }

  interface Window {
    readonly navigation: Navigation;
  }
}

const START_DISTANCE = 12;

const SWIPE_DISTANCE = 120;

const VERTICAL_SLOP = 20;

const INERTIA_WINDOW_MS = 130;

const INERTIA_MIN_MS = 90;

interface Gesture {
  direction: number;
  samples: { distance: number; speed: number; time: number }[];
  settled: boolean;
  step: -1 | 1 | null;
  x: number;
  y: number;
}

function newGesture(): Gesture {
  return { direction: 0, samples: [], settled: false, step: null, x: 0, y: 0 };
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

function fadesSmoothly(values: number[]) {
  const first = values[0] ?? 0;
  const middle = values[Math.floor(values.length / 2)] ?? 0;
  const last = values.at(-1) ?? 0;

  return (
    middle <= ((first + last) / 2) * 1.02 &&
    last >= first * 0.5 &&
    last < first * 0.85 &&
    values.every((value, index) => {
      const previous = values[index - 1] ?? value;

      return value <= previous * 1.02 && value >= previous * 0.7;
    })
  );
}

function isInertia(samples: Gesture["samples"]) {
  const first = samples[0];
  const last = samples.at(-1);

  return (
    samples.length >= 5 &&
    first !== undefined &&
    last !== undefined &&
    last.time - first.time >= INERTIA_MIN_MS &&
    last.speed >= 0.5 &&
    (fadesSmoothly(samples.map(({ distance }) => distance)) ||
      fadesSmoothly(samples.map(({ speed }) => speed)))
  );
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

  const onSwipe = useEffectEvent((step: -1 | 1) => navigate(step));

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
        (Math.abs(gesture.y) > VERTICAL_SLOP &&
          Math.abs(gesture.y) > Math.abs(gesture.x)) ||
        (gesture.direction === 0 && isBlocked(event, gesture))
      ) {
        gesture.settled = true;
        show();

        return;
      }

      const previous = gesture.samples.at(-1);
      gesture.samples = gesture.samples.filter(
        ({ time }) => event.timeStamp - time <= INERTIA_WINDOW_MS
      );
      const distance = Math.sign(gesture.x) * event.deltaX;
      const elapsed = event.timeStamp - (previous?.time ?? 0);

      gesture.samples.push({
        distance,
        speed: distance / Math.max(elapsed, 1),
        time: event.timeStamp,
      });

      if (gesture.direction === 0) {
        if (
          Math.abs(gesture.x) >= START_DISTANCE &&
          Math.abs(gesture.x) > Math.abs(gesture.y) * 2
        ) {
          gesture.direction = Math.sign(gesture.x);
          void start(gesture);
        }

        return;
      }

      if (gesture.step && progress() === 1 && isInertia(gesture.samples)) {
        release();
      } else {
        show();
      }
    };

    content.addEventListener("wheel", onWheel, { passive: true });

    return () => {
      stopScrollEnd();
      content.removeEventListener("wheel", onWheel);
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
