import { useEffect, useState, type RefObject } from "react";

/** How far above the content's bottom edge a scroller may end and still pass
 *  under the bar below. */
const TOUCHING_PX = 16;

/** How much has to be left below to count. A page's entrance shifts it down by
 *  a few pixels, which its scroller has room to scroll by while it lasts, and
 *  the end of that changes no size. A page always ends in more margin than this. */
const REMAINING_PX = 16;

/** What every scroller of a page is (`ScrollArea`). */
const SCROLLERS = ".ra-scrollarea";

/**
 * Whether anything in `contentRef`, the area right above a bottom bar,
 * continues under that bar: the counterpart of `useScrolledUnder`.
 *
 * Unlike what has scrolled away above, this is so before anyone scrolls, and
 * changes as a page fills. So the page's scrollers are found up front, and
 * their size and their content's are watched, not only their scrolling. One
 * that ends higher up, above controls of its own (a conversation above its
 * message field), never reaches the bar and does not count.
 *
 * `pageKey` names the page shown: all is read again on a switch.
 */
export function useContinuesBelow(contentRef: RefObject<HTMLElement | null>, pageKey: string): boolean {
  const [continues, setContinues] = useState(false);

  useEffect(() => {
    const content = contentRef.current;
    if (!content) return;

    const read = () => {
      const bottom = content.getBoundingClientRect().bottom;
      setContinues(
        [...content.querySelectorAll(SCROLLERS)].some(
          (scroller) =>
            // A page a swipe is taking away says nothing about the one that shows.
            !scroller.closest("[inert]") &&
            scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop > REMAINING_PX &&
            bottom - scroller.getBoundingClientRect().bottom < TOUCHING_PX,
        ),
      );
    };

    // Observing reports each element once, so this reads as well.
    const sizes = new ResizeObserver(read);
    const watchSizes = () => {
      sizes.disconnect();
      sizes.observe(content);
      for (const scroller of content.querySelectorAll(SCROLLERS)) {
        sizes.observe(scroller);
        for (const child of scroller.children) sizes.observe(child);
      }
    };
    watchSizes();

    // Another page, or a list that has loaded, brings scrollers or content of
    // its own. Changes deeper in show in the size of what is watched already:
    // a streaming reply changes the page many times a second.
    const bringsScroller = (node: Node) =>
      node instanceof Element && (node.matches(SCROLLERS) || node.querySelector(SCROLLERS) !== null);
    const structure = new MutationObserver((records) => {
      const changed = records.some(
        ({ target, addedNodes, removedNodes }) =>
          (target instanceof Element && target.matches(SCROLLERS)) ||
          [...addedNodes, ...removedNodes].some(bringsScroller),
      );
      if (changed) watchSizes();
    });
    structure.observe(content, { childList: true, subtree: true });

    // Scroll events do not bubble, but they are captured on the way down.
    content.addEventListener("scroll", read, { capture: true, passive: true });

    return () => {
      content.removeEventListener("scroll", read, { capture: true });
      structure.disconnect();
      sizes.disconnect();
    };
  }, [contentRef, pageKey]);

  return continues;
}
