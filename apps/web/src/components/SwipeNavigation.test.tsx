import { expect, spyOn, test } from "bun:test";
import { act } from "react";
import {
  cleanups,
  renderPage,
  setUpSwipeTests,
} from "@/components/swipe-navigation-test-page";
import { guardHistorySteps } from "@/lib/navigation";

setUpSwipeTests();

const DIRECTIONS = [
  { name: "back", page: "/one", side: "left", step: -1 },
  { name: "forward", page: "/three", side: "right", step: 1 },
] as const;

for (const { name, page, side, step } of DIRECTIONS) {
  const other = name === "back" ? "forward" : "back";

  test(`the ${name} arrow follows the fingers and the page changes on release`, async () => {
    const app = await renderPage();

    await app.drag(step * 60);
    expect(app[name]()).toEqual({
      filled: false,
      offset: step * 28,
      opacity: 0.5,
      side,
    });
    expect(app[other]().opacity).toBe(0);

    await app.drag(step * 59);
    expect(app[name]().filled).toBe(false);

    await app.wheel(step);
    expect(app[name]()).toEqual({ filled: true, offset: 0, opacity: 1, side });
    expect(app.route()).toBe("/two");

    await app.lift();
    expect(app.route()).toBe(page);
    expect(app[name]().opacity).toBe(0);
  });

  test(`a ${name} swipe of less than 120 px at release cancels`, async () => {
    const app = await renderPage();

    await app.drag(step * 119);
    expect(app[name]().opacity).toBeGreaterThan(0.9);

    await app.lift();
    expect(app[name]().opacity).toBe(0);
    expect(app.route()).toBe("/two");
  });

  test(`a ${name} swipe past the start does not go the other way`, async () => {
    const app = await renderPage();

    await app.drag(step * 140);
    await app.drag(-step * 400);
    expect(app[name]().opacity).toBe(0);
    expect(app[other]().opacity).toBe(0);

    await app.lift();
    expect(app.route()).toBe("/two");
  });

  test(`a ${name} swipe with no page to go to shows no arrow`, async () => {
    const app = await renderPage(
      name === "back" ? { canGoBack: false } : { canGoForward: false }
    );

    await app.drag(step * 200);
    await app.lift();
    expect(app.shown()).toBe(0);
    expect(app.route()).toBe("/two");

    await app.drag(-step * 200);
    await app.lift();
    expect(app.route()).toBe(DIRECTIONS.find((it) => it.name === other)!.page);
  });
}

test("a page can stop a swipe that would leave it", async () => {
  const app = await renderPage();
  const steps: number[] = [];

  const stop = guardHistorySteps((step) => {
    steps.push(step);

    return false;
  });

  await app.drag(-140);
  await app.lift();
  expect(app.route()).toBe("/two");
  expect(steps).toEqual([-1]);

  stop();
  await app.drag(-140);
  await app.lift();
  expect(app.route()).toBe("/one");
});

test("moving back under 120 px cancels, and moving out again restores the swipe", async () => {
  const canceled = await renderPage();

  await canceled.drag(-140);
  await canceled.drag(60);
  expect(canceled.back()).toMatchObject({ filled: false, opacity: 80 / 120 });
  await canceled.lift();
  expect(canceled.route()).toBe("/two");

  await canceled.drag(-140);
  await canceled.drag(60);
  await canceled.drag(-60);
  await canceled.lift();
  expect(canceled.route()).toBe("/one");
});

test("inertia releases the swipe before the scroll ends, and moves one page", async () => {
  const app = await renderPage({ page: "/three" });

  await app.drag(-140);
  expect(app.route()).toBe("/three");

  await app.inertia(-1, 12);
  expect(app.route()).toBe("/two");
  expect(app.back().opacity).toBe(0);

  await app.inertia(-1);
  await app.lift();
  expect(app.route()).toBe("/two");
});

test("a short flick changes the page when its inertia passes 120 px", async () => {
  const app = await renderPage();

  await app.drag(-60);
  await app.inertia(-1);
  await app.lift();
  expect(app.route()).toBe("/one");
});

const JITTER = [20, 23, 19, 22, 18, 21, 17, 20, 16];

const STEADY = [20, 20, 20, 20, 20, 20, 20, 20];

const FINGERS_DOWN: { deltas: number[]; every?: number; name: string }[] = [
  { deltas: STEADY, name: "steady movement" },
  { deltas: JITTER, name: "jittery movement" },
  { deltas: [25, 25, 24, 24, 24, 23, 23, 23], name: "a slight slowdown" },
  { deltas: [60, 56, 48, 36, 24, 16, 12, 9, 6, 3, 1], name: "a quick stop" },
  { deltas: [60, 50, 42, 35], every: 40, name: "a few merged events" },
  {
    deltas: [20, 20, 20, 20, 20, 20, 20, 18, 20],
    name: "one slower event in steady movement",
  },
  {
    deltas: [...STEADY, 20, 20, 19, 18, 16.5, 14.5, 12],
    name: "a slowdown that starts late",
  },
  {
    deltas: [...STEADY, 8, 8, 8, 8, 8, 8, 8, 6.7, 6.4, 6.1, 5.8, 5.5, 5.2, 5],
    name: "a slow fade",
  },
  { deltas: [60, 50, 45, 42, 38], name: "a short fade" },
  {
    deltas: [20, 20, 20, 20, 19, 18, 17, 16, 15, 14, 13, 12, 11, 10],
    name: "an even slowdown",
  },
  {
    deltas: [...STEADY, 40, ...STEADY],
    name: "one merged event in steady movement",
  },
];

for (const { deltas, every, name } of FINGERS_DOWN) {
  test(`${name} with the fingers down does not release the swipe`, async () => {
    const app = await renderPage();

    for (const delta of deltas) {
      await app.wheel(-delta, { after: every });
      expect(app.route()).toBe("/two");
    }

    expect(app.back().filled).toBe(true);
    await app.lift();
    expect(app.route()).toBe("/one");
  });
}

test("one event that comes 1 ms late does not release the swipe", async () => {
  const app = await renderPage();

  await app.drag(-200);
  await app.wheel(-20, { after: 17 });
  expect(app.route()).toBe("/two");

  await app.lift();
  expect(app.route()).toBe("/one");
});

for (const { deltaX, name, wheelDeltaX } of [
  { deltaX: -4, name: "slow", wheelDeltaX: 120 },
  { deltaX: -40, name: "even", wheelDeltaX: 120 },
  { deltaX: -140, name: "fast", wheelDeltaX: 240 },
]) {
  test(`${name} steps of a sideways mouse wheel do nothing`, async () => {
    const app = await renderPage();

    for (let index = 0; index < 40; index += 1) {
      await app.wheel(deltaX, { wheelDeltaX });
    }

    await app.lift();
    expect(app.shown()).toBe(0);
    expect(app.route()).toBe("/two");

    await app.drag(-140);
    await app.lift();
    expect(app.route()).toBe("/one");
  });
}

test("two separate swipes move two pages", async () => {
  const app = await renderPage({ page: "/three" });

  for (const page of ["/two", "/one"]) {
    await app.drag(-140);
    await app.inertia(-1, 12);
    await app.lift();
    expect(app.route()).toBe(page);
  }
});

test("the last wheel event after the scroll end does not start the next swipe", async () => {
  const app = await renderPage();

  await app.drag(-40);
  await app.scrollEnd();
  await app.wheel(-15);
  await app.frame();

  await app.drag(-110);
  await app.lift();
  expect(app.route()).toBe("/two");
});

for (const { distance, next, page } of [
  { distance: -100, next: -30, page: "/two" },
  { distance: -130, next: 30, page: "/one" },
]) {
  test(`a swipe of ${distance} px ends on ${page} when the next one starts before the frame`, async () => {
    const app = await renderPage();

    await app.drag(distance);
    await app.scrollEnd();
    await app.wheel(next);
    await app.frame();
    expect(app.route()).toBe(page);
  });
}

test("a mostly vertical gesture does nothing, but a small drift is allowed", async () => {
  const app = await renderPage();

  await app.drag(-200, { deltaY: 30 });
  await app.lift();
  expect(app.shown()).toBe(0);
  expect(app.route()).toBe("/two");

  await app.wheel(-2, { deltaY: 4 });
  await app.drag(-140, { deltaY: 5 });
  await app.lift();
  expect(app.route()).toBe("/one");
});

test("a gesture that began as a vertical scroll does not navigate when it turns sideways", async () => {
  const app = await renderPage();

  await app.wheel(0, { deltaY: 60 });
  await app.drag(-300);
  await app.lift();
  expect(app.shown()).toBe(0);
  expect(app.route()).toBe("/two");
});

test("a swipe that turns mostly vertical does not navigate", async () => {
  const app = await renderPage();

  await app.drag(-20);
  await app.drag(-120, { deltaY: 100 });
  await app.lift();
  expect(app.route()).toBe("/two");
});

const HELD = [
  { held: { buttons: 1 }, name: "a mouse button" },
  { held: { ctrlKey: true }, name: "Ctrl" },
  { held: { shiftKey: true }, name: "Shift" },
];

for (const { held, name } of HELD) {
  test(`a gesture with ${name} held does nothing`, async () => {
    const app = await renderPage();

    await app.drag(-200, held);
    await app.lift();
    expect(app.shown()).toBe(0);
    expect(app.route()).toBe("/two");

    await app.drag(-140);
    await app.lift();
    expect(app.route()).toBe("/one");
  });

  test(`${name} pressed during a swipe cancels it`, async () => {
    const app = await renderPage();

    await app.drag(-140);
    await app.drag(-20, held);
    await app.lift();
    expect(app.route()).toBe("/two");
  });
}

test("a pinch that sends no scroll end does not block the next swipe", async () => {
  const app = await renderPage();

  await app.drag(-200, { ctrlKey: true });
  await app.drag(-140);
  await app.lift();
  expect(app.route()).toBe("/one");
});

test("a scroll that began with Shift does not navigate when Shift is released", async () => {
  const app = await renderPage();

  await app.drag(-100, { shiftKey: true });
  await app.drag(-140);
  await app.lift();
  expect(app.route()).toBe("/two");
});

test("a wheel event that the page handled itself does nothing", async () => {
  const app = await renderPage({ children: <canvas /> });
  const canvas = app.container.querySelector("canvas")!;
  canvas.addEventListener("wheel", (event) => event.preventDefault());

  await app.drag(-200, { target: canvas });
  await app.lift();
  expect(app.shown()).toBe(0);
  expect(app.route()).toBe("/two");

  await app.drag(-140);
  await app.lift();
  expect(app.route()).toBe("/one");
});

test("a wheel event that the page handled itself during a swipe cancels it", async () => {
  const app = await renderPage({ children: <canvas /> });
  const canvas = app.container.querySelector("canvas")!;
  canvas.addEventListener("wheel", (event) => event.preventDefault());

  await app.drag(-140);
  await app.wheel(-20, { target: canvas });
  expect(app.back().opacity).toBe(0);
  await app.lift();
  expect(app.route()).toBe("/two");
});

test("the macOS setting is read for each swipe", async () => {
  let enabled = false;

  const app = await renderPage({
    swipeEnabled: () => Promise.resolve(enabled),
  });

  await app.drag(-200);
  await app.lift();
  expect(app.shown()).toBe(0);
  expect(app.route()).toBe("/two");

  enabled = true;
  await app.drag(-200);
  await app.lift();
  expect(app.route()).toBe("/one");
});

function delayedSetting() {
  const replies: PromiseWithResolvers<boolean>[] = [];

  return {
    reply: (index: number, enabled: boolean) =>
      act(async () => replies[index]?.resolve(enabled)),
    swipeEnabled: () => {
      const next = Promise.withResolvers<boolean>();
      replies.push(next);

      return next.promise;
    },
  };
}

test("a setting reply during the swipe shows the arrow where the fingers are", async () => {
  const { reply, swipeEnabled } = delayedSetting();
  const app = await renderPage({ swipeEnabled });

  await app.drag(-140);
  expect(app.shown()).toBe(0);

  await reply(0, true);
  expect(app.back().filled).toBe(true);
  await app.lift();
  expect(app.route()).toBe("/one");
});

test("a setting reply after the swipe ended does not touch the next swipe", async () => {
  const { reply, swipeEnabled } = delayedSetting();
  const app = await renderPage({ swipeEnabled });

  await app.drag(-200);
  await app.lift();
  await app.drag(-140);
  await reply(0, true);
  expect(app.back().opacity).toBe(0);
  expect(app.route()).toBe("/two");

  await reply(1, true);
  expect(app.back().filled).toBe(true);
  await app.lift();
  expect(app.route()).toBe("/one");
});

test("a failed setting read does not navigate and does not block the next swipe", async () => {
  let fails = true;

  const spy = spyOn(console, "error").mockImplementation(() => {});
  cleanups.push(() => spy.mockRestore());

  const app = await renderPage({
    swipeEnabled: () =>
      fails ? Promise.reject(new Error("refused")) : Promise.resolve(true),
  });

  await app.drag(-200);
  await app.lift();
  expect(app.shown()).toBe(0);
  expect(app.route()).toBe("/two");

  expect(spy).toHaveBeenCalledTimes(1);

  fails = false;
  await app.drag(-200);
  await app.lift();
  expect(app.route()).toBe("/one");
});

test("an unmounted component leaves no listeners and ignores a late reply", async () => {
  const { reply, swipeEnabled } = delayedSetting();
  const app = await renderPage({ swipeEnabled });

  await app.drag(-200);
  await app.removeSwipe();
  expect(app.listeners.size).toBe(0);

  await reply(0, true);
  await app.drag(-200);
  await app.inertia(-1);
  await app.lift();
  expect(app.route()).toBe("/two");
});

test("StrictMode keeps one listener, so one swipe moves one page", async () => {
  const app = await renderPage({ page: "/three", strict: true });

  expect(app.listeners.size).toBe(1);
  await app.drag(-200);
  await app.lift();
  expect(app.route()).toBe("/two");
});
