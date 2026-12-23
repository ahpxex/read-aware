import type { FoliateRelocateDetail, FoliateView } from "./foliate-engine";
import { readingPagePosition } from "./reading-pagination";

/** What the header and footer strips can say about one page. */
export type PagePlace = {
  /** Whole-book position, 0..1. */
  fraction: number;
  current: number;
  total: number;
  /** The table of contents entry the page belongs to. */
  href: string | null;
};

/** The shown page of a book whose pages slide sideways, and its neighbours. */
export type TurningPages = {
  /** The page at rest, as the engine numbers it, and the pixels from it to the next. */
  page: number;
  size: number;
  /** Which side the next page comes from: 1 right, -1 left. */
  dir: 1 | -1;
  /** How far inside the reader's sides the pages show; they are cut off there. */
  left: number;
  right: number;
  shown: PagePlace;
  /** Known once the page starts to move; null where the chapter has no such page. */
  before: PagePlace | null;
  after: PagePlace | null;
};

/**
 * The pages around the text, for what is drawn on them outside the engine (the
 * header and footer strips) to turn with them.
 *
 * `current` is a store for `useSyncExternalStore`, which React brings to the
 * screen before the next paint: the strips change pages in the very frame the
 * text does. It is null while the pages do not slide sideways (scrolled flow,
 * fixed pages, vertical text). `follow` reports the pages' shift from their
 * rest, in pixels, in step with every frame of a drag or a turn.
 */
export type PageTurns = {
  current(): TurningPages | null;
  subscribe(changed: () => void): () => void;
  /** The pages' shift from the rest of `current`, now. */
  shift(): number;
  follow(moved: () => void): () => void;
  /** Watch an open book; the returned function lets go of it. */
  attach(view: FoliateView): () => void;
};

function placeOf(view: FoliateView, at: Pick<FoliateRelocateDetail, "fraction" | "section" | "location" | "tocItem">) {
  return {
    fraction: Math.max(0, Math.min(1, at.fraction)),
    ...readingPagePosition(view.isFixedLayout, at),
    href: at.tocItem?.href ?? null,
  };
}

export function createPageTurns(): PageTurns {
  let watched: FoliateView | null = null;
  let pages: TurningPages | null = null;
  let neighboursKnown = false;
  const changes = new Set<() => void>();
  const followers = new Set<() => void>();

  const publish = (next: TurningPages | null) => {
    if (next === pages) return;
    pages = next;
    for (const changed of changes) changed();
  };
  const stageOf = (view: FoliateView | null) => {
    const renderer = view?.renderer;
    return renderer && "pageStage" in renderer ? renderer.pageStage : null;
  };

  return {
    current: () => pages,
    subscribe(changed) {
      changes.add(changed);
      return () => changes.delete(changed);
    },
    shift() {
      const stage = pages && stageOf(watched);
      return pages && stage ? (pages.page - stage.position) * stage.size * stage.dir : 0;
    },
    follow(moved) {
      followers.add(moved);
      return () => followers.delete(moved);
    },
    attach(view) {
      watched = view;
      const renderer = view.renderer;

      const onRelocate = (event: Event) => {
        const stage = stageOf(view);
        neighboursKnown = false;
        if (!stage) return publish(null);
        const { position, size, dir, left, right } = stage;
        const shown = placeOf(view, (event as CustomEvent<FoliateRelocateDetail>).detail);
        publish({ page: Math.round(position), size, dir, left, right, shown, before: null, after: null });
      };
      const onMove = () => {
        // Asked only when a turn starts: finding what a page holds measures its text.
        if (pages && !neighboursKnown && renderer && "page" in renderer) {
          neighboursKnown = true;
          const { page } = pages;
          const placeAt = (wanted: number) => {
            const at = view.getPageLocation(wanted - renderer.page);
            return at && placeOf(view, at);
          };
          publish({ ...pages, before: placeAt(page - 1), after: placeAt(page + 1) });
        }
        for (const moved of followers) moved();
      };

      view.addEventListener("relocate", onRelocate);
      renderer?.addEventListener("page-move", onMove);
      return () => {
        view.removeEventListener("relocate", onRelocate);
        renderer?.removeEventListener("page-move", onMove);
        if (watched !== view) return;
        watched = null;
        publish(null);
      };
    },
  };
}
