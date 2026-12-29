import { expect, test } from "bun:test";
import { createBookEnd } from "./book-end";
import { bookEndWheel, createBookEndSwipe, scrollsOn } from "./book-end-input";
import type { FixedSwipeEvent } from "./fixed-layout-swipe";

test("the end of the book opens, fades out when left, and is gone when its reading is", () => {
  const end = createBookEnd();
  const seen: string[] = [];
  const stop = end.subscribe(() => seen.push(end.state()));
  // Leaving what is not open, or a fade that ends when none runs, is nothing.
  end.leave();
  end.settled();
  end.open();
  end.open();
  end.settled();
  end.leave();
  end.open();
  end.leave();
  end.settled();
  end.open();
  end.reset();
  expect(seen).toEqual(["open", "leaving", "open", "leaving", "away", "open", "away"]);
  stop();
  end.open();
  expect(seen).toHaveLength(7);
});

const short = { scrollTop: 0, scrollHeight: 600, clientHeight: 600 };
const tall = { scrollTop: 0, scrollHeight: 900, clientHeight: 600 };

test("the wheel turns the end of the book, once it has nothing left to scroll", () => {
  const claimed: number[] = [];
  const gesture = {
    feed: (delta: number) => (Math.sign(delta) || 0) as -1 | 0 | 1,
    claim: (delta: number) => void claimed.push(delta),
  };
  let prevented = 0;
  const wheel = (deltaX: number, deltaY: number, over: object = {}) => ({
    deltaX,
    deltaY,
    ctrlKey: false,
    cancelable: true,
    preventDefault: () => {
      prevented++;
    },
    ...over,
  });
  expect(bookEndWheel(wheel(0, -90), short, gesture, 0)).toEqual({ axis: "y", toward: -1 });
  expect(bookEndWheel(wheel(-90, 10), short, gesture, 0)).toEqual({ axis: "x", toward: -1 });
  expect(prevented).toBe(2);
  // Taller than its window: down it, then back up it, before it turns.
  expect(bookEndWheel(wheel(0, 90), tall, gesture, 0)).toBeNull();
  expect(bookEndWheel(wheel(0, -90), { ...tall, scrollTop: 300 }, gesture, 0)).toBeNull();
  expect(claimed).toEqual([90, -90]);
  expect(prevented).toBe(2);
  expect(bookEndWheel(wheel(0, -90), tall, gesture, 0)).toEqual({ axis: "y", toward: -1 });
  // A pinch.
  expect(bookEndWheel(wheel(0, -90, { ctrlKey: true }), short, gesture, 0)).toBeNull();
  expect(scrollsOn({ ...tall, scrollTop: 299.5 }, 1)).toBe(false);
});

test("a finger across it turns towards that side; where the book scrolls, one down it goes back", () => {
  let scrolls = false;
  let page = short;
  const turned: unknown[] = [];
  const swipe = createBookEndSwipe({
    page: () => page,
    scrolls: () => scrolls,
    turnToward: (side) => turned.push(side),
    back: () => turned.push("back"),
  });
  const drag = (dx: number, dy: number) => {
    const at = (x: number, y: number) => ({ screenX: x, screenY: y, clientX: x, clientY: y });
    const event = (over: object) => ({ timeStamp: 0, ...over }) as unknown as FixedSwipeEvent;
    swipe.onTouchStart(event({ touches: [at(200, 300)], changedTouches: [at(200, 300)] }));
    swipe.onTouchEnd(event({ touches: [], changedTouches: [at(200 + dx, 300 + dy)], timeStamp: 120 }));
    return turned.splice(0);
  };
  // The page follows the finger: pulled to the right, what is on the left comes.
  expect(drag(150, 5)).toEqual([-1]);
  expect(drag(-150, 5)).toEqual([1]);
  expect(drag(3, 150)).toEqual([]);
  scrolls = true;
  expect(drag(3, 150)).toEqual(["back"]);
  expect(drag(3, -150)).toEqual([]);
  expect(drag(3, 12)).toEqual([]);
  // It scrolls down itself first.
  page = { ...tall, scrollTop: 200 };
  expect(drag(3, 150)).toEqual([]);
});
