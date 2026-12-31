import { expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { StrictMode, act, useLayoutEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { useShelfLevel, type ShelfLevel } from "./useShelfLevel";

test("moving between the shelf, a collection and a group animates as a page and keeps each level's scroll", () => {
  const dom = new JSDOM("<div class='ra-scrollarea' id='scroller'><div id='root'></div></div>", {
    url: "http://localhost",
  });
  const values = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true };
  const globals = new Map(Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const scroller = dom.window.document.getElementById("scroller")!;
  const moves: boolean[] = [];
  // What the browser does as the collection's shorter page lands in the
  // DOM: the scroll area clamps to it, before any layout effect runs (a
  // child's layout effect runs before its parent's).
  function ShortPage({ level }: { level: ShelfLevel }) {
    useLayoutEffect(() => {
      if (level.length > 0) scroller.scrollTop = Math.min(scroller.scrollTop, 100);
    }, [level]);
    return null;
  }
  function View({ level }: { level: ShelfLevel }) {
    const ref = useRef<HTMLDivElement>(null);
    moves.push(useShelfLevel(level, ref));
    return (
      <div ref={ref}>
        <ShortPage level={level} />
      </div>
    );
  }
  const root = createRoot(dom.window.document.getElementById("root")!);
  const show = (...level: string[]) =>
    act(() =>
      root.render(
        <StrictMode>
          <View level={level} />
        </StrictMode>,
      ),
    );
  try {
    show();
    // The first level keeps the view's own entrance.
    expect(moves.at(-1)).toBe(false);
    scroller.scrollTop = 1200;

    show("essays");
    expect(moves.at(-1)).toBe(true);
    // A collection opens at its top...
    expect(scroller.scrollTop).toBe(0);
    scroller.scrollTop = 80;

    show("poetry");
    expect(scroller.scrollTop).toBe(0);
    scroller.scrollTop = 60;

    // A group inside it does the same, and gives the collection back as it was.
    show("poetry", "finished");
    expect(scroller.scrollTop).toBe(0);
    show("poetry");
    expect(scroller.scrollTop).toBe(60);

    // ...and the shelf comes back where it was left.
    show();
    expect(moves.at(-1)).toBe(true);
    expect(scroller.scrollTop).toBe(1200);

    // A render on the same level moves nothing.
    scroller.scrollTop = 900;
    show();
    expect(scroller.scrollTop).toBe(900);
  } finally {
    act(() => root.unmount());
    for (const [key, descriptor] of globals)
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
  }
});
