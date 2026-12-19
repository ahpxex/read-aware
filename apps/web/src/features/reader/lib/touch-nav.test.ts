import { describe, expect, test } from "bun:test";
import {
  createTouchNav,
  TOUCH_SECTION_CROSS_OVERSCROLL_PX,
  TOUCH_STEP_THRESHOLD_PX,
  type TouchNavEvent,
} from "./touch-nav";

type Recorded = { dismissed: number[]; crossed: [number, number][]; steps: number[]; prevented: number };

function tracker(
  options: { scrollToStep?: boolean; admits?: (event: TouchNavEvent & { inside: boolean }) => boolean } = {},
) {
  const log: Recorded = { dismissed: [], crossed: [], steps: [], prevented: 0 };
  const nav = createTouchNav<TouchNavEvent & { inside: boolean }>(
    {
      stepping: () => ({ active: options.scrollToStep ?? false, scrollToStep: options.scrollToStep ?? false }),
      step: (direction) => log.steps.push(direction),
      dismiss: (deltaY) => log.dismissed.push(deltaY),
      cross: (deltaY, threshold) => log.crossed.push([deltaY, threshold]),
    },
    options.admits,
  );
  const event = (x: number, y: number, inside = true) => ({
    touches: [{ screenX: x, screenY: y }],
    cancelable: true,
    inside,
    preventDefault: () => {
      log.prevented++;
    },
  });
  /** One finger dragged through `points` (screen coordinates), then lifted. */
  const drag = (points: [number, number][], inside = true) => {
    const [first, ...rest] = points;
    nav.onTouchStart(event(first[0], first[1], inside));
    for (const [x, y] of rest) nav.onTouchMove(event(x, y, inside));
    nav.onTouchEnd();
  };
  return { nav, log, drag, event };
}

describe("scroll-mode travel", () => {
  test("a finger pulling up feeds forward travel at the touch threshold", () => {
    const { log, drag } = tracker();
    drag([
      [100, 500],
      [100, 440],
      [100, 360],
    ]);
    expect(log.dismissed).toEqual([60, 80]);
    expect(log.crossed).toEqual([
      [60, TOUCH_SECTION_CROSS_OVERSCROLL_PX],
      [80, TOUCH_SECTION_CROSS_OVERSCROLL_PX],
    ]);
    // Native scrolling keeps the drag.
    expect(log.prevented).toBe(0);
  });

  test("a finger pulling down feeds backward travel", () => {
    const { log, drag } = tracker();
    drag([
      [100, 200],
      [100, 330],
    ]);
    expect(log.crossed).toEqual([[-130, TOUCH_SECTION_CROSS_OVERSCROLL_PX]]);
  });

  test("a second finger or a move without a start feeds nothing", () => {
    const { nav, log, event } = tracker();
    nav.onTouchMove(event(100, 100));
    nav.onTouchStart({
      ...event(0, 0),
      touches: [
        { screenX: 0, screenY: 0 },
        { screenX: 50, screenY: 50 },
      ],
    });
    nav.onTouchMove(event(0, -200));
    expect(log.crossed).toEqual([]);
  });
});

describe("the book's own touches only", () => {
  test("a drag inside an overlay beside the viewport never moves the book", () => {
    const { log, drag } = tracker({ admits: (event) => event.inside });
    drag(
      [
        [100, 500],
        [100, 300],
        [100, 100],
      ],
      false,
    );
    expect(log.dismissed).toEqual([]);
    expect(log.crossed).toEqual([]);
  });
});

describe("swipe to step", () => {
  test("claims the swipe and steps once per touch, by mostly-vertical travel", () => {
    const { log, drag } = tracker({ scrollToStep: true });
    drag([
      [100, 500],
      [100, 500 - TOUCH_STEP_THRESHOLD_PX + 1],
      [100, 400],
      [100, 200],
    ]);
    expect(log.steps).toEqual([1]);
    expect(log.prevented).toBe(3);
    expect(log.crossed).toEqual([]);
    drag([
      [100, 200],
      [100, 300],
    ]);
    expect(log.steps).toEqual([1, -1]);
  });

  test("a mostly-horizontal drag stays with the paginator", () => {
    const { log, drag } = tracker({ scrollToStep: true });
    drag([
      [300, 500],
      [100, 400],
    ]);
    expect(log.steps).toEqual([]);
  });
});
