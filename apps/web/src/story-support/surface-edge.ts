import { expect, waitFor } from "storybook/test";

/**
 * Asserts a scrolling region spans its surface (a dialog or popover panel, a
 * page section) wall to wall, so its scrollbar sits at the surface's border
 * rather than a padding's width inside it.
 */
export async function expectScrollsToEdge(surface: Element, scroller: Element) {
  const style = getComputedStyle(surface);
  const panel = surface.getBoundingClientRect();
  const region = scroller.getBoundingClientRect();
  await expect(Math.abs(panel.right - parseFloat(style.borderRightWidth) - region.right)).toBeLessThan(1);
  await expect(Math.abs(region.left - panel.left - parseFloat(style.borderLeftWidth))).toBeLessThan(1);
}

/** The surface's first `.ra-scrollarea`, once it has rendered. */
export async function findScroller(surface: Element): Promise<Element> {
  return waitFor(() => {
    const scroller = surface.querySelector(".ra-scrollarea");
    if (!scroller) throw new Error("The surface has no scrolling region yet");
    return scroller;
  });
}

/** Where the first visible text inside `element` starts, in viewport pixels. */
export function textStart(element: Element): number {
  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent?.trim()) continue;
    const range = element.ownerDocument.createRange();
    range.selectNodeContents(node);
    return range.getBoundingClientRect().left;
  }
  throw new Error("No text to measure");
}
