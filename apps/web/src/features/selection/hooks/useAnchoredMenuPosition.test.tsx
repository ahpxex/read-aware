/**
 * Where a menu lands beside a selection: above it (or below, when asked),
 * on the other side when that one has no room, and always inside the page.
 * The page is 400 × 600, the menu 100 × 50 with 12 px to the selection and
 * 10 px to the page's edges; jsdom lays nothing out, so the sizes are given.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { installDom, type TestDom } from "@read-aware/ui/testing";
import { useAnchoredMenuPosition } from "./useAnchoredMenuPosition";

let dom: TestDom;
let menuSize: { width: number; height: number };
let pageHeight: number;
let resized: Map<Element, () => void>;
beforeEach(() => {
  dom = installDom();
  menuSize = { width: 100, height: 50 };
  pageHeight = 600;
  resized = new Map();
  const size = (of: "width" | "height") => ({
    configurable: true,
    get(this: HTMLElement) {
      if (this.getAttribute("role") === "menu") return menuSize[of];
      return of === "width" ? 400 : pageHeight;
    },
  });
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    offsetWidth: size("width"),
    offsetHeight: size("height"),
  });
  globalThis.ResizeObserver = class {
    constructor(private callback: () => void) {}
    observe(element: Element) {
      resized.set(element, this.callback);
    }
    unobserve() {}
    disconnect() {
      for (const [element, callback] of resized) if (callback === this.callback) resized.delete(element);
    }
  } as unknown as typeof ResizeObserver;
});
afterEach(() => dom.cleanup());

type Anchor = Parameters<typeof useAnchoredMenuPosition>[0];
function Menu({ anchor, prefer }: { anchor: Anchor; prefer?: "above" | "below" }) {
  const { containerRef, menuRef, position } = useAnchoredMenuPosition(anchor, { prefer });
  return (
    <div ref={containerRef}>
      <div role="menu" ref={menuRef} style={position} />
    </div>
  );
}
const anchor = (top: number, left = 150, width = 100, height = 20) => ({ left, top, width, height });
/** The menu's top-left corner beside a selection. */
async function placed(at: Anchor, prefer?: "above" | "below") {
  await dom.render(<Menu anchor={at} prefer={prefer} />);
  const { left, top } = dom.screen.getByRole("menu").style;
  return [Number.parseFloat(left), Number.parseFloat(top)];
}

test("a menu sits centered above its selection, and below it only when the top has no room", async () => {
  expect(await placed(anchor(300))).toEqual([150, 238]);
  // 72 = 10 to the edge + 50 of menu + 12 to the selection.
  expect(await placed(anchor(72))).toEqual([150, 10]);
  expect(await placed(anchor(71))).toEqual([150, 103]);
});

test("a menu asked to sit below does, until it would come within 10 px of the bottom", async () => {
  expect(await placed(anchor(300), "below")).toEqual([150, 332]);
  // 508 + 20 of selection + 12 + 50 of menu ends at 590.
  expect(await placed(anchor(508), "below")).toEqual([150, 540]);
  expect(await placed(anchor(509), "below")).toEqual([150, 447]);
});

test("a selection filling the page keeps the menu inside it, at the bottom", async () => {
  const whole = anchor(20, 150, 100, 560);
  expect(await placed(whole)).toEqual([150, 540]);
  expect(await placed(whole, "below")).toEqual([150, 540]);
});

test("a selection by the page's side keeps the menu 10 px inside it", async () => {
  expect(await placed(anchor(300, 0, 20))).toEqual([10, 238]);
  expect(await placed(anchor(300, 50, 20))).toEqual([10, 238]);
  expect(await placed(anchor(300, 51, 20))).toEqual([11, 238]);
  expect(await placed(anchor(300, 330, 20))).toEqual([290, 238]);
  expect(await placed(anchor(300, 380, 20))).toEqual([290, 238]);
});

test("a menu stays 10 px inside what a turned phone's notch, bars and navigation bar leave of the page", async () => {
  // The page fills a 400 × 600 window with the status bar on top (24), a notch
  // at the left (62), the navigation bar at the right (48) and the home
  // indicator below (34).
  Object.defineProperties(dom.window, {
    innerWidth: { configurable: true, value: 400 },
    innerHeight: { configurable: true, value: 600 },
  });
  const root = dom.document.documentElement;
  for (const [side, inset] of Object.entries({ top: 24, left: 62, right: 48, bottom: 34 }))
    root.style.setProperty(`--ra-safe-${side}`, `${inset}px`);
  expect(await placed(anchor(300, 0, 20))).toEqual([72, 238]);
  expect(await placed(anchor(300, 380, 20))).toEqual([242, 238]);
  // 95 leaves 33 above, less than the status bar and the gap: below instead.
  expect(await placed(anchor(95))).toEqual([150, 127]);
  expect(await placed(anchor(500), "below")).toEqual([150, 438]);
});

test("a menu larger than the page starts at its top-left corner", async () => {
  menuSize = { width: 500, height: 700 };
  expect(await placed(anchor(300))).toEqual([10, 10]);
});

test("a menu that grows is placed again, and no longer once it is gone", async () => {
  expect(await placed(anchor(300))).toEqual([150, 238]);
  menuSize = { width: 200, height: 150 };
  await act(async () => resized.get(dom.screen.getByRole("menu"))?.());
  const { left, top } = dom.screen.getByRole("menu").style;
  expect([left, top]).toEqual(["100px", "138px"]);
  await dom.render(null);
  expect(resized.size).toBe(0);
});

test("a menu moves up out of the way of a keyboard that takes the bottom of the page", async () => {
  expect(await placed(anchor(500), "below")).toEqual([150, 532]);
  pageHeight = 350;
  const menu = dom.screen.getByRole("menu");
  await act(async () => resized.get(menu.parentElement!)?.());
  expect(menu.style.top).toBe("290px");
});

test("without a selection the menu waits in the corner", async () => {
  expect(await placed(null)).toEqual([10, 10]);
});
