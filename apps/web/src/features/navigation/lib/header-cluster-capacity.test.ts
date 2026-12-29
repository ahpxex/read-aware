import { describe, expect, test } from "bun:test";
import {
  HEADER_DOTS_WIDTH,
  HEADER_ITEM_GAP,
  HEADER_ITEM_WIDTH,
  HEADER_SAFETY_MARGIN,
  HEADER_TOUCH_GAP,
  headerClusterCapacity,
  headerClusterRoom,
} from "./header-cluster-capacity";

// One icon plus the gap before the next: 38px per collapsed step.
const STEP = HEADER_ITEM_WIDTH + HEADER_ITEM_GAP;
// Library / Agent / Notes at their natural width in a desktop header.
const NAV = 260;

/** The width the cluster of `kept` icons and its dots menu occupy, gaps included. */
function clusterWidth(kept: number): number {
  return kept === 0 ? HEADER_DOTS_WIDTH : kept * STEP + HEADER_DOTS_WIDTH;
}

describe("headerClusterRoom", () => {
  test("sets aside the fixed left part, the right spacer, the dots menu and the margin", () => {
    expect(headerClusterRoom({ content: 1000, fixedLeft: 0, rightSpacer: 0 })).toBe(
      1000 - HEADER_DOTS_WIDTH - HEADER_SAFETY_MARGIN,
    );
    expect(headerClusterRoom({ content: 1000, fixedLeft: 80, rightSpacer: 132 })).toBe(
      1000 - 80 - 132 - HEADER_DOTS_WIDTH - HEADER_SAFETY_MARGIN,
    );
  });

  test("a phone's row sets aside its own gaps instead of the margin", () => {
    expect(headerClusterRoom({ content: 482, fixedLeft: 0, rightSpacer: 138, clearance: 18 })).toBe(
      482 - 138 - HEADER_DOTS_WIDTH - 18,
    );
  });
});

describe("headerClusterCapacity", () => {
  test("keeps every icon when the window is wide", () => {
    expect(headerClusterCapacity(2000, NAV, 5)).toBe(5);
  });

  test("never keeps more icons than the cluster has", () => {
    expect(headerClusterCapacity(10_000, NAV, 3)).toBe(3);
    expect(headerClusterCapacity(10_000, NAV, 0)).toBe(0);
  });

  test("icons collapse one at a time, one icon's width per step", () => {
    // n icons need n * (32 + 6) beside the navigation: the last one's gap is before the dots menu.
    for (let kept = 1; kept <= 5; kept++) {
      const exact = NAV + kept * STEP;
      expect(headerClusterCapacity(exact, NAV, 5)).toBe(kept);
      expect(headerClusterCapacity(exact - 1, NAV, 5)).toBe(kept - 1);
    }
  });

  test("a touch screen's wider gaps leave room for fewer icons", () => {
    const three = NAV + 3 * STEP;
    expect(headerClusterCapacity(three, NAV, 5)).toBe(3);
    expect(headerClusterCapacity(three, NAV, 5, HEADER_TOUCH_GAP)).toBe(2);
    expect(headerClusterCapacity(three + 3 * (HEADER_TOUCH_GAP - HEADER_ITEM_GAP), NAV, 5, HEADER_TOUCH_GAP)).toBe(3);
  });

  test("collapses every icon, never below none, once the navigation fills the room", () => {
    expect(headerClusterCapacity(NAV, NAV, 4)).toBe(0);
    expect(headerClusterCapacity(NAV - 200, NAV, 4)).toBe(0);
    expect(headerClusterCapacity(-50, NAV, 4)).toBe(0);
  });

  test("the navigation keeps its natural width at every window width", () => {
    // The bug this guards: the cluster kept all its icons and the navigation was
    // squeezed (and clipped) to make room. Whatever the width, the kept icons,
    // the dots menu, the fixed parts and the navigation at its natural width fit.
    const fixedLeft = 80;
    const rightSpacer = 0;
    for (let content = 300; content <= 1400; content++) {
      const room = headerClusterRoom({ content, fixedLeft, rightSpacer });
      const kept = headerClusterCapacity(room, NAV, 6);
      if (kept === 0) continue;
      expect(fixedLeft + NAV + HEADER_ITEM_GAP + clusterWidth(kept) + rightSpacer).toBeLessThanOrEqual(content);
    }
  });
});
