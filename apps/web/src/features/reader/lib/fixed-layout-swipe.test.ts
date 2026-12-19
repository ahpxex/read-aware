import { describe, expect, test } from "bun:test";
import { createFixedLayoutSwipe, FIXED_SWIPE_MAX_MS } from "./fixed-layout-swipe";

function setup(options: { enabled?: boolean; edges?: { left: boolean; right: boolean } } = {}) {
  let clock = 0;
  let enabled = options.enabled ?? true;
  let edges = options.edges ?? { left: true, right: true };
  const turns: string[] = [];
  const swipe = createFixedLayoutSwipe({
    enabled: () => enabled,
    panEdges: () => edges,
    turn: (side) => turns.push(side),
    now: () => clock,
  });
  const point = (x: number, y: number) => [{ screenX: x, screenY: y }];
  /** One finger from `from` to `to`, lifted after `ms`. */
  const flick = (from: [number, number], to: [number, number], ms = 200) => {
    swipe.onTouchStart({ touches: point(...from), changedTouches: point(...from) });
    clock += ms;
    swipe.onTouchEnd({ touches: [], changedTouches: point(...to) });
  };
  return {
    swipe,
    turns,
    flick,
    point,
    setEnabled: (value: boolean) => {
      enabled = value;
    },
    setEdges: (value: { left: boolean; right: boolean }) => {
      edges = value;
    },
  };
}

describe("swipe page turns on a paginated fixed-layout book", () => {
  test("a quick horizontal swipe turns one page in visual direction", () => {
    const { flick, turns } = setup();
    // Content dragged leftwards reveals the page on the right, and back.
    flick([300, 400], [200, 410]);
    expect(turns).toEqual(["right"]);
    flick([200, 400], [300, 390]);
    expect(turns).toEqual(["right", "left"]);
  });

  test("a hold, a slow drag, a short or mostly-vertical move does not turn", () => {
    const { flick, turns } = setup();
    flick([300, 400], [300, 400], 900);
    flick([300, 400], [150, 400], FIXED_SWIPE_MAX_MS + 1);
    flick([300, 400], [250, 400]);
    flick([300, 400], [200, 480]);
    expect(turns).toEqual([]);
  });

  test("scroll mode and reflowable books keep their own handling", () => {
    const { flick, turns } = setup({ enabled: false });
    flick([300, 400], [100, 400]);
    expect(turns).toEqual([]);
  });

  test("the policy is read at lift time: a layout detected mid-book takes effect", () => {
    const { swipe, turns, point, setEnabled } = setup({ enabled: false });
    swipe.onTouchStart({ touches: point(300, 400), changedTouches: point(300, 400) });
    setEnabled(true);
    swipe.onTouchEnd({ touches: [], changedTouches: point(150, 400) });
    expect(turns).toEqual(["right"]);
  });

  test("a zoomed page pans first: only a swipe begun at its edge on that side turns", () => {
    const { flick, turns, setEdges } = setup({ edges: { left: true, right: false } });
    flick([300, 400], [150, 400]);
    expect(turns).toEqual([]);
    flick([150, 400], [300, 400]);
    expect(turns).toEqual(["left"]);
    setEdges({ left: false, right: true });
    flick([300, 400], [150, 400]);
    expect(turns).toEqual(["left", "right"]);
  });

  test("a second finger is a pinch, not a swipe", () => {
    const { swipe, turns, point } = setup();
    swipe.onTouchStart({ touches: [...point(300, 400), ...point(400, 400)], changedTouches: point(400, 400) });
    swipe.onTouchEnd({ touches: [], changedTouches: point(100, 400) });
    expect(turns).toEqual([]);
  });
});
