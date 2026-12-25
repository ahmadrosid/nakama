import { type PointerEvent, type RefObject, useRef } from "react";
import { SimulatorDock } from "@/components/chat/code-simulator-dock";

const EDITING_KEYS = new Set([
  "Backspace",
  "Delete",
  "Enter",
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
]);

export type SimulatorInput = {
  action: "tap" | "swipe" | "text" | "key" | "home" | "rotate";
  /** The screen shows landscape, so touch points scale by its turned size. */
  landscape?: true;
  payload?: number[] | string;
};

/** The live phone: taps, swipes, scrolls and typing go to the simulator. */
export function SimulatorScreen({
  canvas: screen,
  frame,
  name,
  onHome,
  onInput,
  onReset,
}: {
  canvas: RefObject<HTMLCanvasElement | null>;
  frame: { width: number; height: number };
  name?: string;
  onHome: () => void;
  onInput: (value: SimulatorInput) => void;
  onReset: () => void;
}) {
  const pointer = useRef<{ point: number[]; turned: boolean }>(null);
  const lastScroll = useRef(0);

  function point(event: PointerEvent<HTMLButtonElement>) {
    const rect = screen.current?.getBoundingClientRect();

    if (!(rect?.width && rect.height)) {
      return null;
    }

    // The phone frame is the canvas's border, so measure its screen only.
    const image = screen.current;
    const width = image?.clientWidth || rect.width;
    const height = image?.clientHeight || rect.height;
    const x = (event.clientX - rect.left - (image?.clientLeft ?? 0)) / width;
    const y = (event.clientY - rect.top - (image?.clientTop ?? 0)) / height;

    return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? [x, y] : null;
  }

  function isLandscape() {
    const image = screen.current;

    return Boolean(image && image.width > image.height);
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-hidden p-6">
      <button
        aria-label="Simulator viewport"
        className="relative min-h-0 w-full flex-1 touch-none select-none outline-none"
        onBlur={() => {
          pointer.current = null;
          onReset();
        }}
        onKeyDown={(event) => {
          if (
            event.metaKey ||
            event.ctrlKey ||
            event.altKey ||
            event.nativeEvent.isComposing
          ) {
            return;
          }

          const key = event.key;

          if (!(EDITING_KEYS.has(key) || key.length === 1)) {
            return;
          }

          event.preventDefault();
          event.stopPropagation();
          onInput({
            action: EDITING_KEYS.has(key) ? "key" : "text",
            payload: key,
          });
        }}
        onPointerCancel={() => {
          pointer.current = null;
        }}
        onPointerDown={(event) => {
          if (event.button !== 0 || frame.width > frame.height) {
            return;
          }

          const start = point(event);

          if (!start) {
            return;
          }

          event.currentTarget.focus();
          event.currentTarget.setPointerCapture(event.pointerId);
          pointer.current = { point: start, turned: isLandscape() };
        }}
        onPointerUp={(event) => {
          const start = pointer.current;
          pointer.current = null;
          const end = point(event);

          // The screen turned during the drag: its points no longer match.
          if (!(start && end) || start.turned !== isLandscape()) {
            return;
          }

          const swipe =
            Math.hypot(start.point[0] - end[0], start.point[1] - end[1]) >
            0.025;

          onInput({
            action: swipe ? "swipe" : "tap",
            payload: swipe ? [...start.point, ...end] : end,
            ...(start.turned && { landscape: true }),
          });
        }}
        onWheel={(event) => {
          const view = event.currentTarget;

          if (
            view !== document.activeElement ||
            event.deltaY === 0 ||
            Date.now() - lastScroll.current < 300
          ) {
            return;
          }

          lastScroll.current = Date.now();
          const down = event.deltaY > 0;

          onInput({
            action: "swipe",
            payload: [0.5, down ? 0.7 : 0.3, 0.5, down ? 0.3 : 0.7],
            ...(isLandscape() && { landscape: true }),
          });
        }}
        type="button"
      >
        <canvas
          aria-label="Live iPhone simulator"
          className="absolute inset-0 m-auto box-border max-h-full max-w-full rounded-[3rem] border-[10px] border-neutral-900 bg-black shadow-lg"
          ref={screen}
          role="img"
        />
      </button>
      <SimulatorDock
        canvas={screen}
        name={name}
        onHome={onHome}
        onRotate={() => onInput({ action: "rotate" })}
      />
    </div>
  );
}
