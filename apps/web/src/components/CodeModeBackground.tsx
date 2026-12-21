import { useEffect, useRef } from "react";
import type { CodeBackgroundId } from "@/lib/code-mode";

type SceneId = Exclude<CodeBackgroundId, "none">;

type Pixels = {
  /** Set to 1 where a figure stands, so nothing draws over it later. */
  cover?: Uint8Array;
  data: Uint8ClampedArray;
  n: number;
};

type Scene = {
  /** The still layer, copied into every frame. */
  base: Uint8ClampedArray;
  /** Draws the moving parts over a copy of `base`. `t` is in seconds. */
  frame: (pixels: Pixels, t: number) => void;
};

type Rgb = readonly [number, number, number];

// Dark to light amber, as in the design's dither art. Tone 0 is empty.
const TONES: readonly Rgb[] = [
  [0, 0, 0],
  [120, 53, 15],
  [180, 83, 9],
  [245, 158, 11],
  [252, 211, 77],
];

// The dark theme background, so a figure hides what is behind it.
const SILHOUETTE: Rgb = [10, 10, 11];

// A 4x4 ordered dither: each cell's threshold, 0 to 1.
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map(
  (value) => (value + 0.5) / 16
);

const FRAME_MS = 1000 / 12;

// Bounds the buffers: two of at most 720 x 720 x 4 bytes.
const MAX_SIDE = 720;

function clamp01(value: number) {
  return Math.min(1, Math.max(0, value));
}

/** The same numbers on every run, so each scene keeps its layout. */
function seeded(seed: number) {
  let state = seed;

  return () => {
    // A linear congruential step; the product stays under 2^53.
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;

    return state / 4_294_967_296;
  };
}

/** A fixed noise value from 0 to 1 for a pixel. */
function hash(x: number, y: number) {
  const value = Math.sin(x * 12.9898 + y * 78.233) * 43_758.5453;

  return value - Math.floor(value);
}

function put(pixels: Pixels, x: number, y: number, rgb: Rgb) {
  const px = Math.round(x);
  const py = Math.round(y);

  if (px < 0 || py < 0 || px >= pixels.n || py >= pixels.n) {
    return;
  }

  const index = (py * pixels.n + px) * 4;
  pixels.data[index] = rgb[0];
  pixels.data[index + 1] = rgb[1];
  pixels.data[index + 2] = rgb[2];
  pixels.data[index + 3] = 255;
}

function plot(pixels: Pixels, x: number, y: number, tone: number) {
  if (tone >= 1) {
    put(pixels, x, y, TONES[Math.min(4, Math.round(tone))] ?? SILHOUETTE);
  }
}

/** The place of a pixel in the 4x4 dither cell, 0 to 3. */
function cell(value: number) {
  return ((Math.round(value) % 4) + 4) % 4;
}

/**
 * Dithers `intensity` (0 to 1) across the four tones. `grain` uses noise in
 * place of the ordered pattern, so a faint wash does not show as a grid.
 */
function shade(
  pixels: Pixels,
  x: number,
  y: number,
  intensity: number,
  grain = false
) {
  const level = clamp01(intensity) * 4;
  const low = Math.floor(level);

  const threshold = grain
    ? hash(Math.round(x), Math.round(y))
    : (BAYER[cell(y) * 4 + cell(x)] ?? 0);

  plot(pixels, x, y, low + (level - low > threshold ? 1 : 0));
}

/** Shades each pixel of a box that `intensity` gives a number for. */
function paint(
  pixels: Pixels,
  box: [number, number, number, number],
  intensity: (x: number, y: number) => number | null,
  grain = false
) {
  const x0 = Math.round(box[0]);
  const y0 = Math.round(box[1]);
  const x1 = Math.round(box[2]);
  const y1 = Math.round(box[3]);

  for (let y = Math.max(0, y0); y <= Math.min(pixels.n - 1, y1); y++) {
    for (let x = Math.max(0, x0); x <= Math.min(pixels.n - 1, x1); x++) {
      const value = intensity(x, y);

      if (value !== null) {
        shade(pixels, x, y, value, grain);
      }
    }
  }
}

/** A dark figure in a box, with a lit top edge and an optional glow on it. */
function silhouette(
  pixels: Pixels,
  box: [number, number, number, number],
  inside: (x: number, y: number) => boolean,
  rim: number,
  glow?: (x: number, y: number) => number
) {
  const x0 = Math.round(box[0]);
  const y0 = Math.round(box[1]);
  const x1 = Math.round(box[2]);
  const y1 = Math.round(box[3]);

  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (!inside(x, y)) {
        continue;
      }

      put(pixels, x, y, SILHOUETTE);

      if (pixels.cover && x >= 0 && y >= 0 && x < pixels.n && y < pixels.n) {
        pixels.cover[y * pixels.n + x] = 1;
      }

      // Lit from above: the top two rows of the figure.
      const edge = !(inside(x, y - 1) && inside(x, y - 2));
      shade(pixels, x, y, Math.max(edge ? rim : 0, glow?.(x, y) ?? 0));
    }
  }
}

function isCovered(pixels: Pixels, x: number, y: number) {
  return pixels.cover?.[Math.round(y) * pixels.n + Math.round(x)] === 1;
}

type Star = {
  big: boolean;
  bright: number;
  phase: number;
  speed: number;
  x: number;
  y: number;
};

function makeStars(
  random: () => number,
  n: number,
  count: number,
  maxY: number
): Star[] {
  return Array.from({ length: count }, () => ({
    big: random() < 0.08,
    bright: 0.35 + random() * 0.65,
    phase: random() * Math.PI * 2,
    speed: 0.6 + random() * 2.2,
    x: Math.floor(random() * n),
    y: Math.floor(random() * maxY),
  }));
}

function drawStars(pixels: Pixels, stars: Star[], t: number) {
  for (const star of stars) {
    const tone = Math.round(
      star.bright * (0.5 + 0.5 * Math.sin(t * star.speed + star.phase)) * 4
    );

    plot(pixels, star.x, star.y, tone);

    if (star.big && tone >= 3) {
      plot(pixels, star.x - 1, star.y, tone - 2);
      plot(pixels, star.x + 1, star.y, tone - 2);
      plot(pixels, star.x, star.y - 1, tone - 2);
      plot(pixels, star.x, star.y + 1, tone - 2);
    }
  }
}

/** Someone on a rooftop with a laptop, over a city with its lights on. */
function rooftop(n: number, random: () => number): Scene {
  const pixels = {
    cover: new Uint8Array(n * n),
    data: new Uint8ClampedArray(n * n * 4),
    n,
  };

  // A warm haze over the city.
  paint(
    pixels,
    [0, n * 0.7, n, n],
    (_, y) => 0.1 * ((y - n * 0.7) / (n * 0.3)) ** 2,
    true
  );

  // A crescent moon, lit from the right.
  const moonX = n * 0.82;
  const moonY = n * 0.2;
  const moonR = n * 0.06;

  paint(
    pixels,
    [moonX - moonR, moonY - moonR, moonX + moonR, moonY + moonR],
    (x, y) => {
      const outer = Math.hypot(x - moonX, y - moonY);

      const inner = Math.hypot(
        x - (moonX - moonR * 0.38),
        y - (moonY - moonR * 0.22)
      );

      if (outer > moonR || inner < moonR * 0.92) {
        return null;
      }

      return 0.55 + 0.45 * clamp01((inner - moonR * 0.92) / (moonR * 0.5));
    }
  );

  // Buildings: a dim fill, a lit roof line and a grid of windows.
  const windows: { lit: boolean; tone: number; x: number; y: number }[] = [];
  let left = 0;

  while (left < n) {
    const width = Math.round(n * (0.025 + random() * 0.04));
    const height = n * (0.06 + random() * 0.16 + (random() < 0.15 ? 0.1 : 0));
    const top = Math.round(n - height);

    paint(
      pixels,
      [left, top, left + width - 1, n],
      (_, y) => (y === top ? 0.32 : 0.03 + (0.05 * (n - y)) / height),
      true
    );

    for (let y = top + 3; y < n - 2; y += 3) {
      for (let x = left + 1; x < left + width - 2; x += 2) {
        windows.push({
          lit: random() < 0.3,
          tone: random() < 0.3 ? 4 : 3,
          x,
          y,
        });
      }
    }

    left += width + (random() < 0.3 ? 1 : 0);
  }

  // The ledge and the person sitting on it.
  const ledge = n * 0.93;
  const personX = n * 0.25;
  const headR = n * 0.021;
  const headY = ledge - n * 0.1;
  const torsoTop = ledge - n * 0.078;

  const screen = {
    bottom: ledge - n * 0.024,
    left: personX + n * 0.038,
    right: personX + n * 0.064,
    top: ledge - n * 0.05,
  };

  const screenX = (screen.left + screen.right) / 2;
  const screenY = (screen.top + screen.bottom) / 2;

  silhouette(
    pixels,
    [0, ledge, n * 0.42, n],
    (x, y) => x >= 0 && x <= n * 0.42 && y >= ledge && y <= n,
    0.4
  );

  silhouette(
    pixels,
    [personX - n * 0.06, headY - headR * 1.4, personX + n * 0.09, ledge],
    (x, y) => {
      const angle = Math.atan2(y - headY, x - personX);

      const head =
        Math.hypot(x - personX, y - headY) <
        headR * (1.05 + 0.06 * Math.sin(angle * 5));

      const neck =
        y >= headY && y <= torsoTop && Math.abs(x - personX) < headR * 0.45;

      const torso =
        y >= torsoTop &&
        y <= ledge &&
        Math.abs(x - personX) <
          n * (0.016 + (0.02 * (y - torsoTop)) / (n * 0.078));

      const legs =
        y >= ledge - n * 0.02 &&
        y <= ledge &&
        x > personX &&
        x < personX + n * 0.08;

      return head || neck || torso || legs;
    },
    0.38,
    (x, y) =>
      0.7 * clamp01(1 - Math.hypot(x - screenX, y - screenY) / (n * 0.055))
  );

  // The screen's light on the air around it.
  paint(
    pixels,
    [
      screenX - n * 0.07,
      screenY - n * 0.07,
      screenX + n * 0.07,
      screenY + n * 0.05,
    ],
    (x, y) =>
      isCovered(pixels, x, y)
        ? null
        : 0.3 *
          clamp01(1 - Math.hypot(x - screenX, y - screenY) / (n * 0.07)) ** 2,
    true
  );

  // The laptop's base on the person's lap.
  paint(
    pixels,
    [screen.left - n * 0.01, screen.bottom, screen.right, screen.bottom + 1],
    () => 0.5
  );

  const shown = windows.filter(
    (window) => !isCovered(pixels, window.x, window.y)
  );

  const stars = makeStars(random, n, Math.round((n * n) / 2500), n * 0.7);

  return {
    base: pixels.data,
    frame: (frame, t) => {
      drawStars(frame, stars, t);

      // A few windows turn on or off each frame.
      for (let i = 0; i < Math.max(1, shown.length / 200); i++) {
        const window = shown[Math.floor(Math.random() * shown.length)];

        if (window) {
          window.lit = !window.lit;
        }
      }

      for (const window of shown) {
        if (window.lit) {
          plot(frame, window.x, window.y, window.tone);
        }
      }

      const flicker = 0.85 + 0.1 * Math.sin(t * 7) + 0.05 * Math.sin(t * 23);

      paint(
        frame,
        [screen.left, screen.top, screen.right, screen.bottom],
        (x, y) =>
          x === Math.round(screen.left) || y === Math.round(screen.top)
            ? 0.7
            : flicker
      );
    },
  };
}

/** Two people on a hill under a full sky, with fireflies. */
function hilltop(n: number, random: () => number): Scene {
  const pixels = { data: new Uint8ClampedArray(n * n * 4), n };

  const ridge = (x: number) =>
    n * 0.84 +
    n * 0.03 * Math.sin((x / n) * 3 + 0.5) -
    n * 0.07 * Math.exp(-(((x - n * 0.55) / (n * 0.22)) ** 2));

  // The hill: brightest grass at the ridge.
  paint(
    pixels,
    [0, n * 0.7, n, n],
    (x, y) => {
      const top = ridge(x);

      if (y < top) {
        return null;
      }

      const depth = (y - top) / (n * 0.2);

      return 0.06 + 0.42 * Math.exp(-depth * 5) + 0.14 * hash(x, y);
    },
    true
  );

  for (let x = 0; x < n; x++) {
    if (random() < 0.4) {
      const height = 1 + Math.floor(random() * 3);
      const top = Math.round(ridge(x));

      for (let y = top - height; y < top; y++) {
        plot(pixels, x, y, 2 + Math.round(random()));
      }
    }
  }

  // Two people sitting side by side, leaning in, lit from above.
  const people = [
    { lean: 0.12, x: n * 0.525 },
    { lean: -0.12, x: n * 0.585 },
  ];

  const headR = n * 0.018;

  for (const person of people) {
    const ground = ridge(person.x) + 1;
    const shoulders = ground - n * 0.07;
    const headY = shoulders - headR * 1.2;

    silhouette(
      pixels,
      [person.x - n * 0.05, headY - headR, person.x + n * 0.05, ground],
      (x, y) => {
        const shift = person.lean * (ground - y);

        if (Math.hypot(x - person.x - shift, y - headY) < headR) {
          return true;
        }

        if (y < shoulders || y > ground) {
          return false;
        }

        // Round shoulders that widen to the seat.
        const k = (y - shoulders) / (ground - shoulders);

        return (
          Math.abs(x - person.x - shift) <
          n * (0.012 + 0.016 * Math.sqrt(k) + 0.006 * k)
        );
      },
      0.45,
      // A dim fill, so the figures show against the dark sky.
      (x, y) => 0.1 + 0.08 * hash(x, y)
    );
  }

  const stars = makeStars(random, n, Math.round((n * n) / 450), n * 0.78);

  const fireflies = Array.from({ length: 7 }, () => ({
    phase: random() * Math.PI * 2,
    x: n * (0.15 + random() * 0.7),
    y: n * (0.68 + random() * 0.08),
  }));

  return {
    base: pixels.data,
    frame: (frame, t) => {
      drawStars(frame, stars, t);

      // A shooting star every 6.5 seconds, for under a second.
      const period = 6.5;
      const cycle = Math.floor(t / period);
      const progress = (t % period) / 0.8;

      if (progress < 1) {
        const startX = n * (0.3 + 0.6 * hash(cycle, 1));
        const startY = n * (0.05 + 0.25 * hash(cycle, 2));
        const headX = startX - progress * n * 0.3;
        const headY = startY + progress * n * 0.16;

        for (let i = 0; i < n * 0.1; i++) {
          plot(frame, headX + i, headY - i * 0.55, 4 - (i / (n * 0.1)) * 4);
        }
      }

      for (const firefly of fireflies) {
        const glow = 0.5 + 0.5 * Math.sin(t * 1.7 + firefly.phase);

        plot(
          frame,
          firefly.x + Math.sin(t * 0.4 + firefly.phase) * n * 0.03,
          firefly.y + Math.cos(t * 0.3 + firefly.phase) * n * 0.015,
          Math.round(1 + glow * 3)
        );
      }
    },
  };
}

/** A sun rising over the bottom edge, its corona moving. */
function planet(n: number, random: () => number): Scene {
  const pixels = { data: new Uint8ClampedArray(n * n * 4), n };
  const centerX = n * 0.5;
  const centerY = n * 1.5;
  const radius = n * 0.66;
  const corona = n * 0.08;
  const top = centerY - radius;

  paint(pixels, [0, top, n, n], (x, y) => {
    const distance = Math.hypot(x - centerX, y - centerY);

    if (distance > radius) {
      return null;
    }

    const depth = clamp01((radius - distance) / (n * 0.3));

    return 0.9 - 0.6 * depth + 0.12 * (hash(x, y) - 0.5);
  });

  const stars = makeStars(random, n, Math.round((n * n) / 1800), n * 0.62);

  return {
    base: pixels.data,
    frame: (frame, t) => {
      drawStars(frame, stars, t);

      paint(frame, [0, top - corona, n, n], (x, y) => {
        const distance = Math.hypot(x - centerX, y - centerY);

        if (distance <= radius || distance > radius + corona) {
          return null;
        }

        const angle = Math.atan2(y - centerY, x - centerX);

        // Each ray grows and shrinks on its own.
        const reach =
          corona *
          (0.5 +
            0.5 *
              Math.sin(
                angle * 140 + t * 0.6 + 2 * Math.sin(angle * 23 - t * 0.4)
              ));

        const rays =
          0.75 * clamp01(1 - (distance - radius) / Math.max(1, reach)) ** 1.8;

        const rim =
          0.35 *
          Math.exp(-(distance - radius) / (n * 0.012)) *
          (0.8 + 0.2 * Math.sin(t * 1.5));

        return rays + rim;
      });
    },
  };
}

const SCENES: Record<SceneId, { build: typeof rooftop; seed: number }> = {
  hilltop: { build: hilltop, seed: 2 },
  planet: { build: planet, seed: 3 },
  rooftop: { build: rooftop, seed: 1 },
};

/**
 * A Code mode background, drawn as dithered pixel art. It covers its box
 * like `background-size: cover` and keeps the ground in view. It draws nothing
 * while the box has no size, so a hidden copy (light theme) costs no frames.
 */
export function CodeModeBackground({
  animate,
  pixel = 3,
  scene,
}: {
  animate: boolean;
  /** Screen pixels for each art pixel. */
  pixel?: number;
  scene: SceneId;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const box = boxRef.current;
    const canvas = canvasRef.current;

    if (!(box && canvas) || typeof ResizeObserver === "undefined") {
      return;
    }

    let frameId = 0;

    const draw = (width: number, height: number) => {
      cancelAnimationFrame(frameId);

      const side = Math.max(width, height);
      const n = Math.min(MAX_SIDE, Math.ceil(side / pixel));
      const context = n > 0 ? canvas.getContext("2d") : null;

      if (!context) {
        return;
      }

      canvas.width = n;
      canvas.height = n;
      canvas.style.width = `${side}px`;
      canvas.style.height = `${side}px`;
      canvas.style.left = `${(width - side) / 2}px`;
      canvas.style.top = `${height - side}px`;

      const { build, seed } = SCENES[scene];
      const built = build(n, seeded(seed));
      const image = context.createImageData(n, n);

      const render = (t: number) => {
        image.data.set(built.base);
        built.frame({ data: image.data, n }, t);
        context.putImageData(image, 0, 0);
      };

      render(0);

      if (!animate) {
        return;
      }

      const start = performance.now();
      let last = start;

      const tick = (now: number) => {
        if (now - last >= FRAME_MS) {
          last = now;
          render((now - start) / 1000);
        }

        frameId = requestAnimationFrame(tick);
      };

      frameId = requestAnimationFrame(tick);
    };

    const observer = new ResizeObserver(([entry]) => {
      if (entry) {
        draw(entry.contentRect.width, entry.contentRect.height);
      }
    });

    observer.observe(box);

    return () => {
      observer.disconnect();
      cancelAnimationFrame(frameId);
    };
  }, [animate, pixel, scene]);

  return (
    <div className="absolute inset-0 overflow-hidden" ref={boxRef}>
      <canvas
        className="absolute [image-rendering:pixelated]"
        data-scene={scene}
        ref={canvasRef}
      />
    </div>
  );
}
