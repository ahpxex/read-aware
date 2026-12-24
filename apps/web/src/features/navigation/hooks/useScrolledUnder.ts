import { useEffect, useState, type RefObject } from "react";

/** How far below the content's top edge a scroller may start and still pass
 *  under the header; a page's entrance shifts it by a few pixels. */
const TOUCHING_PX = 16;

/**
 * Whether anything in `contentRef`, the area right below a header, has
 * scrolled under that header.
 *
 * Which element scrolls differs by page (the page column, a conversation's
 * transcript) and changes while a page shows, so this listens to all of them
 * from their common ancestor. A list that starts further down, below controls
 * of its own, never reaches the header and does not count.
 *
 * `pageKey` names the page shown: a page kept while another shows (the shelf)
 * comes back scrolled where it was, so all is read again on a switch.
 */
export function useScrolledUnder(contentRef: RefObject<HTMLElement | null> | undefined, pageKey: string): boolean {
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const content = contentRef?.current;
    if (!content) return;
    const under = new Set<Element>();

    const read = (scroller: Element) => {
      const passes =
        scroller.scrollTop > 0 &&
        // A page a swipe is taking away says nothing about the one that shows.
        !scroller.closest("[inert]") &&
        scroller.getBoundingClientRect().top - content.getBoundingClientRect().top < TOUCHING_PX;
      if (passes) under.add(scroller);
      else under.delete(scroller);
    };
    const publish = () => setScrolled(under.size > 0);

    for (const scroller of content.querySelectorAll(".ra-scrollarea")) read(scroller);
    publish();

    // Scroll events do not bubble, but they are captured on the way down.
    const onScroll = (event: Event) => {
      if (!(event.target instanceof Element)) return;
      read(event.target);
      publish();
    };
    content.addEventListener("scroll", onScroll, { capture: true, passive: true });

    // A scroller that leaves the page (a conversation closed for a new one)
    // says nothing more. Only its presence is read here, never its layout:
    // a streaming reply changes the page many times a second.
    const observer = new MutationObserver(() => {
      if (under.size === 0) return;
      for (const scroller of under) if (!scroller.isConnected) under.delete(scroller);
      publish();
    });
    observer.observe(content, { childList: true, subtree: true });

    return () => {
      content.removeEventListener("scroll", onScroll, { capture: true });
      observer.disconnect();
    };
  }, [contentRef, pageKey]);

  return scrolled;
}
