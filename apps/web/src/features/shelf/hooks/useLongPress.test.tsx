/**
 * A long press as a finger makes it: held still for 450 ms it fires once,
 * and the release does not also tap. The window's timer is a clock the test
 * moves, so the limits are read to the millisecond.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { installDom, type TestDom } from "@read-aware/ui/testing";
import { useLongPress } from "./useLongPress";

let dom: TestDom;
let now: number;
let timers: Map<number, { at: number; run: () => void }>;
beforeEach(() => {
  dom = installDom();
  now = 0;
  timers = new Map();
  let id = 0;
  dom.window.setTimeout = ((run: () => void, ms: number) => {
    timers.set(++id, { at: now + ms, run });
    return id;
  }) as unknown as typeof dom.window.setTimeout;
  dom.window.clearTimeout = ((timer: number) => timers.delete(timer)) as typeof dom.window.clearTimeout;
});
afterEach(() => dom.cleanup());

const pass = (ms: number) =>
  act(async () => {
    now += ms;
    for (const [id, timer] of timers)
      if (timer.at <= now) {
        timers.delete(id);
        timer.run();
      }
  });
const done: string[] = [];
function Card({ name = "press" }: { name?: string }) {
  const press = useLongPress(() => done.push(name));
  return (
    <button type="button" onClick={() => done.push("tap")} {...press}>
      Book
    </button>
  );
}
beforeEach(async () => {
  done.length = 0;
  await dom.render(<Card />);
});

/** One pointer event on the card, at a place, by a finger unless named. */
const pointer = (type: string, x = 100, y = 100, pointerType = "touch") =>
  act(async () => {
    const event = new dom.window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
    Object.defineProperty(event, "pointerType", { value: pointerType });
    dom.screen.getByRole("button").dispatchEvent(event);
  });
const tap = () => act(async () => dom.screen.getByRole("button").click());

test("a finger held for 450 ms presses once, and its release does not tap; the next tap does", async () => {
  await pointer("pointerdown");
  await pass(449);
  expect(done).toEqual([]);
  await pass(1);
  expect(done).toEqual(["press"]);
  await pointer("pointerup");
  await tap();
  expect(done).toEqual(["press"]);
  await tap();
  expect(done).toEqual(["press", "tap"]);
});

test("a short touch is a tap", async () => {
  await pointer("pointerdown");
  await pass(449);
  await pointer("pointerup");
  await tap();
  await pass(1000);
  expect(done).toEqual(["tap"]);
});

test("a finger that wanders up to 10 px still presses; beyond that it is a scroll", async () => {
  await pointer("pointerdown");
  await pointer("pointermove", 106, 108); // 10 px away
  await pass(450);
  expect(done).toEqual(["press"]);

  await pointer("pointerdown");
  await pointer("pointermove", 100, 89); // 11 px away
  await pass(450);
  expect(done).toEqual(["press"]);
  // Coming back does not take the press up again.
  await pointer("pointermove", 100, 100);
  await pass(450);
  expect(done).toEqual(["press"]);
});

test("a touch the page takes over, or that leaves the card, does not press", async () => {
  for (const end of ["pointercancel", "pointerout"]) {
    await pointer("pointerdown");
    // React reports leaving an element from the browser's pointerout.
    await pointer(end);
    await pass(450);
    expect(done).toEqual([]);
  }
});

test("a mouse never long-presses, a pen does", async () => {
  await pointer("pointerdown", 100, 100, "mouse");
  await pass(1000);
  expect(done).toEqual([]);
  await pointer("pointerdown", 100, 100, "pen");
  await pass(450);
  expect(done).toEqual(["press"]);
});

test("the press runs what the card does by then, and nothing once the card is gone", async () => {
  await pointer("pointerdown");
  await dom.render(<Card name="newer press" />);
  await pass(450);
  expect(done).toEqual(["newer press"]);
  await pointer("pointerdown");
  await dom.render(null);
  await pass(450);
  expect(done).toEqual(["newer press"]);
});
