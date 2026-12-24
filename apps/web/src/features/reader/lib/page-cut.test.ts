import { expect, test } from "bun:test";
import type { FoliateView } from "./foliate-engine";
import { createPageCut, PAGE_EDGE_FADE_PX } from "./page-cut";

/** An open book, as far as what its edges cut off goes. */
function book() {
  const renderer = Object.assign(new EventTarget(), { cutOff: { top: 0, bottom: 0 } });
  const view = Object.assign(new EventTarget(), { renderer });
  return {
    view: view as unknown as FoliateView,
    scroll(top: number, bottom: number) {
      renderer.cutOff = { top, bottom };
      renderer.dispatchEvent(new Event("scroll"));
    },
    jump(top: number, bottom: number) {
      renderer.cutOff = { top, bottom };
      view.dispatchEvent(new Event("relocate"));
    },
  };
}

test("an edge fades as far as it cuts something off, and no further than its fade", () => {
  const cut = createPageCut();
  let told = 0;
  cut.subscribe(() => told++);
  const { view, scroll, jump } = book();
  cut.attach(view);
  expect(cut.current()).toEqual({ top: 0, bottom: 0 });
  scroll(0, 900);
  expect(cut.current()).toEqual({ top: 0, bottom: PAGE_EDGE_FADE_PX });
  scroll(9.6, 890);
  expect(cut.current()).toEqual({ top: 10, bottom: PAGE_EDGE_FADE_PX });
  scroll(400, 500);
  expect(told).toBe(3);
  // Further on nothing changes, and nobody is told.
  scroll(500, 400);
  expect(told).toBe(3);
  jump(900, -0.4);
  expect(cut.current()).toEqual({ top: PAGE_EDGE_FADE_PX, bottom: 0 });
});

test("a book let go of leaves no fade behind, and its successor keeps its own", () => {
  const cut = createPageCut();
  const first = book();
  const second = book();
  const release = cut.attach(first.view);
  first.scroll(100, 100);
  const releaseSecond = cut.attach(second.view);
  second.scroll(100, 0);
  release();
  first.scroll(0, 100);
  expect(cut.current()).toEqual({ top: PAGE_EDGE_FADE_PX, bottom: 0 });
  releaseSecond();
  expect(cut.current()).toEqual({ top: 0, bottom: 0 });
});
