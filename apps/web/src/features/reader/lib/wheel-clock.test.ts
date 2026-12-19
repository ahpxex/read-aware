import { describe, expect, test } from "bun:test";
import { createWheelClock, type WheelClockEvent } from "./wheel-clock";
import { createWheelGesture, type WheelGesture } from "./wheel-gesture";

// The section iframe loaded 3,190 s after the app: its events stamp from near
// zero, while the reader root's stamp from app launch (the main clock).
const SECTION_ORIGIN_MS = 3_190_000;

/** A hard trackpad swipe: the drag ramps up, then a long momentum tail. */
const SWIPE = [8, 20, 45, 70, 80, 72, 64, 56, 50, 44, 39, 34, 30, 26, 22, 19, 16, 13, 11, 9, 7, 5, 4, 3, 2, 1];

/** Two listener surfaces and a main clock the test drives. */
function surfaces() {
  const section = new EventTarget();
  const root = new EventTarget();
  let arrival = 0;
  /**
   * Replays a swipe that starts at `start` on the main clock, its momentum
   * alternating between the section document and the reader root, each event
   * delivered 1 ms after it happened. Returns the turns fired.
   */
  const swipe = (gesture: WheelGesture, timeOf: (event: WheelClockEvent) => number, start: number): number[] => {
    const turns: number[] = [];
    SWIPE.forEach((delta, i) => {
      const happened = start + i * 16;
      arrival = happened + 1;
      const onSection = i < 6 || i % 2 === 0;
      const event = onSection
        ? { currentTarget: section, timeStamp: happened - SECTION_ORIGIN_MS }
        : { currentTarget: root, timeStamp: happened };
      const step = gesture.feed(delta, timeOf(event));
      if (step !== 0) turns.push(step);
    });
    return turns;
  };
  return { swipe, now: () => arrival };
}

describe("one clock across listener surfaces", () => {
  test("a swipe whose events straddle the section and the reader root turns one page", () => {
    const { swipe, now } = surfaces();
    const clock = createWheelClock(now);
    const gesture = createWheelGesture({ threshold: 60 });
    expect(swipe(gesture, clock, 3_200_000)).toEqual([1]);
    // The next swipe, after a pause, is a new gesture and turns once more.
    expect(swipe(gesture, clock, 3_200_000 + SWIPE.length * 16 + 500)).toEqual([1]);
  });

  test("raw timestamps from the two surfaces read as quiet gaps", () => {
    // The premise the clock exists for: the same replay on raw timeStamps
    // fires phantom turns from the swipe's own momentum.
    const { swipe } = surfaces();
    const gesture = createWheelGesture({ threshold: 60 });
    expect(swipe(gesture, (event) => event.timeStamp, 3_200_000).length).toBeGreaterThan(1);
  });

  test("events keep their surface's spacing on the main clock", () => {
    let arrival = 0;
    const clock = createWheelClock(() => arrival);
    const target = new EventTarget();
    // The first event is delivered late (a stall); later ones on time.
    arrival = 1_050;
    expect(clock({ currentTarget: target, timeStamp: 10 })).toBe(1_050);
    // The stall overestimated the first offset; the tracked minimum corrects it.
    arrival = 1_017;
    expect(clock({ currentTarget: target, timeStamp: 26 })).toBe(1_017);
    arrival = 1_040;
    expect(clock({ currentTarget: target, timeStamp: 42 })).toBe(1_033);
    // An event without a listener surface reads the main clock directly.
    arrival = 2_000;
    expect(clock({ currentTarget: null, timeStamp: 5 })).toBe(2_000);
  });
});
