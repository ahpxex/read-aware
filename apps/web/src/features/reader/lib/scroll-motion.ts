import type { FoliateView } from "./foliate-engine";

/**
 * How long the text stands before it counts as at rest. Longer than the gaps
 * inside one scroll (a wheel's notches, a finger taking hold again), and than
 * the 250 ms after which the engine reports the new place: what comes back at
 * rest already tells of it.
 */
export const SCROLL_REST_MS = 400;

/**
 * Whether the open book's text is scrolling past, for what steps aside
 * meanwhile (the header and footer strips).
 *
 * `current` is a store for `useSyncExternalStore`. Only the reader's own
 * scrolling counts, its momentum included: a jump, or the layout settling
 * around a reader who stays where they are, is no motion. Books laid out in
 * pages never scroll.
 */
export type ScrollMotion = {
  current(): boolean;
  subscribe(changed: () => void): () => void;
  /** Watch an open book; the returned function lets go of it. */
  attach(view: FoliateView): () => void;
};

export function createScrollMotion(): ScrollMotion {
  let watched: FoliateView | null = null;
  let moving = false;
  let rest: ReturnType<typeof setTimeout> | undefined;
  const changes = new Set<() => void>();

  const publish = (next: boolean) => {
    if (next === moving) return;
    moving = next;
    for (const changed of changes) changed();
  };
  const settle = () => {
    clearTimeout(rest);
    publish(false);
  };

  return {
    current: () => moving,
    subscribe(changed) {
      changes.add(changed);
      return () => changes.delete(changed);
    },
    attach(view) {
      settle();
      watched = view;
      const renderer = view.renderer;
      const onMove = () => {
        clearTimeout(rest);
        rest = setTimeout(settle, SCROLL_REST_MS);
        publish(true);
      };
      renderer?.addEventListener("scroll-move", onMove);
      return () => {
        renderer?.removeEventListener("scroll-move", onMove);
        if (watched !== view) return;
        watched = null;
        settle();
      };
    },
  };
}
