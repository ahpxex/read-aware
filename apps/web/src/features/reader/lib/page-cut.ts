import type { FoliateView } from "./foliate-engine";

/**
 * How far the paper that covers a scrolled page's edges fades out over its
 * text, instead of cutting through a line.
 */
export const PAGE_EDGE_FADE_PX = 24;

/** How much of that fade each edge has. */
export type EdgeFades = { top: number; bottom: number };

/**
 * How far the open book's page fades at its two edges, as far as something is
 * cut off there: nothing fades where a chapter starts or where one page of a
 * comic lies exactly at the edge, for nothing is hidden beyond it.
 *
 * `current` is a store for `useSyncExternalStore`.
 */
export type PageCut = {
  current(): EdgeFades;
  subscribe(changed: () => void): () => void;
  /** Watch an open book; the returned function lets go of it. */
  attach(view: FoliateView): () => void;
};

const WHOLE: EdgeFades = { top: 0, bottom: 0 };

export function createPageCut(): PageCut {
  let watched: FoliateView | null = null;
  let fades = WHOLE;
  const changes = new Set<() => void>();
  const publish = (next: EdgeFades) => {
    if (next.top === fades.top && next.bottom === fades.bottom) return;
    fades = next;
    for (const changed of changes) changed();
  };
  const fade = (cut: number) => Math.round(Math.min(PAGE_EDGE_FADE_PX, Math.max(0, cut)));

  return {
    current: () => fades,
    subscribe(changed) {
      changes.add(changed);
      return () => changes.delete(changed);
    },
    attach(view) {
      publish(WHOLE);
      watched = view;
      const measure = () => {
        const cut = view.renderer?.cutOff;
        if (cut) publish({ top: fade(cut.top), bottom: fade(cut.bottom) });
      };
      // Scrolled, or put elsewhere: a jump, a new layout, a chapter.
      view.renderer?.addEventListener("scroll", measure);
      view.addEventListener("relocate", measure);
      return () => {
        view.renderer?.removeEventListener("scroll", measure);
        view.removeEventListener("relocate", measure);
        if (watched !== view) return;
        watched = null;
        publish(WHOLE);
      };
    },
  };
}
