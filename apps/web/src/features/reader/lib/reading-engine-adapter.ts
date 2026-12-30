import { AppError, type ReadingLocation } from "@read-aware/core";
import { readingRuntime } from "@/domain/reading-runtime";
import { loadContentNavigation, type FoliateView } from "./foliate-engine";
import type { ReadingEngineAdapter } from "@/domain/reading-session-controller";
import { adjacentTocEntry, flattenTocOnce } from "./epub-utils";
import type { TocNavItem } from "./reader-types";
import { readingPagination } from "./reading-pagination";
import { readingVisibleText } from "./reading-visible-text";
import { readingRenderActor, readingRenderContext } from "./reading-render-context";
import { causalActor, type DomainActor } from "@/platform/domain-actor";
import type { BookEnd } from "./book-end";

const EMPTY_TOC: readonly TocNavItem[] = [];

async function painted(drawn: Promise<void> | undefined): Promise<void> {
  try {
    await drawn;
  } catch (error) {
    throw new AppError("reader/render-failed", "Reader page could not finish rendering", { cause: error });
  }
}

/** Waits for the page someone asked for to be drawn. It fails when the reader goes on to another first. */
export function waitForReadingPaint(view: FoliateView): Promise<void> {
  const renderer = view.renderer;
  return painted(renderer && "waitForCurrentRender" in renderer ? renderer.waitForCurrentRender() : undefined);
}

/** Waits for a book being opened to show a drawn page: the one it opens at, or the one its reader has gone on to. */
export function waitForOpeningPaint(view: FoliateView): Promise<void> {
  const renderer = view.renderer;
  return renderer && "waitForShownPage" in renderer ? painted(renderer.waitForShownPage()) : waitForReadingPaint(view);
}

/**
 * The first character the range shows, as a collapsed range. A page that
 * opens a chapter can start in the whitespace before its heading, and the
 * heading's anchor must count as reached there.
 */
export function firstShownCharacter(range: Range): Range | null {
  const doc = range.startContainer.ownerDocument ?? (range.startContainer as Document);
  // The DOM's constants, spelled out: the range lives in the book's frame, another realm.
  const SHOW_TEXT = 0x4,
    TEXT_NODE = 3;
  const walker = doc.createTreeWalker(range.commonAncestorContainer, SHOW_TEXT);
  // Start the walk where the range starts, not at the top of the chapter: it
  // runs on every relocate. A range that starts in an element (a page opening
  // with an image) starts before that element's child at the offset.
  const start = range.startContainer;
  walker.currentNode = start.nodeType === TEXT_NODE ? start : (start.childNodes[range.startOffset] ?? start);
  for (let node: Node | null = walker.currentNode; node; node = walker.nextNode()) {
    if (node.nodeType !== TEXT_NODE || !range.intersectsNode(node)) continue;
    const text = node.textContent ?? "";
    const from = node === range.startContainer ? range.startOffset : 0;
    const to = node === range.endContainer ? range.endOffset : text.length;
    const offset = text.slice(from, to).search(/\S/);
    if (offset < 0) continue;
    const point = doc.createRange();
    point.setStart(node, from + offset);
    return point;
  }
  return null;
}

/** The contents entry the page's text begins in, not the last one begun on the page. */
function startTocHref(view: FoliateView, position: NonNullable<FoliateView["lastLocation"]>): string | undefined {
  const start = position.range ? firstShownCharacter(position.range) : null;
  const href = start ? view.getProgressOf(position.section.current, start).tocItem?.href : null;
  return href ?? position.tocItem?.href ?? undefined;
}

function currentLocation(view: FoliateView, bookId: string, contentVersion: string): ReadingLocation {
  const position = view.lastLocation;
  if (!position) throw new AppError("reader/unavailable", "Renderer has not reported its first position");
  const startHref = startTocHref(view, position);
  return {
    bookId,
    contentVersion,
    ...(position.cfi ? { cfi: position.cfi } : {}),
    ...(position.tocItem?.href ? { href: position.tocItem.href } : {}),
    ...(startHref ? { startHref } : {}),
    ...(Number.isFinite(position.fraction) ? { fraction: position.fraction } : {}),
  };
}

/**
 * The only renderer-specific part of the public reading-session controller.
 * `end` is the page after the book's last one, which the engine knows nothing
 * of: a jump into the book leaves it, and a page back from it is the last page.
 */
export function createReadingEngineAdapter(
  view: FoliateView,
  bookId: string,
  contentVersion: string,
  sourceRevision = contentVersion,
  end?: BookEnd,
): ReadingEngineAdapter {
  const location = () => currentLocation(view, bookId, contentVersion);
  return {
    sourceRevision,
    pagination: () => readingPagination(view),
    navigate: async (target, origin = "system") => {
      const context = readingRenderContext(origin);
      if (target.sectionIndex !== undefined && !view.book?.sections[target.sectionIndex]) {
        throw new AppError("reader/target-not-found", "Source section does not exist");
      }
      const resolved = await view
        .goTo(target.sectionIndex ?? target.cfi ?? target.href ?? { fraction: target.fraction! }, context)
        .catch((error: unknown) => {
          if (error && typeof error === "object" && "name" in error && error.name === "ContentRangeError") {
            throw new AppError("reader/target-not-found", "Stored source location no longer resolves", {
              cause: error,
            });
          }
          throw error;
        });
      if (!resolved) throw new AppError("reader/target-not-found", "Renderer could not resolve this target");
      end?.leave();
      await waitForReadingPaint(view);
      if (target.textQuote) {
        const content = view.renderer?.getContents().find((content) => content.index === resolved.index);
        if (!content) throw new AppError("reader/target-not-found", "Target page has no rendered text");
        const { resolveTextQuote } = await loadContentNavigation();
        let range: Range;
        try {
          range = resolveTextQuote(content.doc, target.textQuote);
        } catch (error) {
          throw new AppError("reader/target-not-found", "Search text could not be uniquely resolved", { cause: error });
        }
        if (!(await view.goTo(view.getCFI(resolved.index, range), context)))
          throw new AppError("reader/target-not-found", "Search text no longer resolves");
      }
      return location();
    },
    step: async (direction, origin = "system") => {
      if (end?.isOpen()) {
        if (direction === "next") return location();
        end.leave();
        if (direction === "previous") return location();
      }
      const context = readingRenderContext(origin);
      if (direction === "next") await view.next(undefined, context);
      else if (direction === "previous") await view.prev(undefined, context);
      else if (direction === "next-chapter" || direction === "previous-chapter") {
        const entry = adjacentTocEntry(
          flattenTocOnce(view.book?.toc ?? EMPTY_TOC),
          view.lastLocation?.tocItem?.href ?? null,
          direction === "next-chapter" ? 1 : -1,
        );
        if (!entry) return location();
        if (!(await view.goTo(entry.href, context)))
          throw new AppError("reader/target-not-found", "Adjacent TOC chapter could not be resolved");
      } else if (direction === "start" || direction === "end") {
        if (!(await view.goTo({ fraction: direction === "start" ? 0 : 1 }, context)))
          throw new AppError("reader/target-not-found", "Book boundary could not be resolved");
      } else {
        const sections = view.book?.sections,
          current = view.lastLocation?.section.current;
        if (!sections || current === undefined || !sections[current])
          throw new AppError("reader/unavailable", "Current source section is unavailable");
        const delta = direction === "next-section" ? 1 : -1;
        let index = current + delta;
        while (index >= 0 && index < sections.length && sections[index]?.linear === "no") index += delta;
        // At a book boundary keep the actual position, rather than fabricating movement.
        if (index < 0 || index >= sections.length) return location();
        if (!(await view.goTo(index, context)))
          throw new AppError("reader/target-not-found", "Adjacent source section could not be resolved");
      }
      await waitForReadingPaint(view);
      return location();
    },
  };
}

export function attachReadingEngine(
  view: FoliateView,
  sessionId: string,
  bookId: string,
  contentVersion: string,
  sourceRevision = contentVersion,
  source?: DomainActor,
  end?: BookEnd,
): (origin?: DomainActor) => void {
  if (readingRuntime.snapshot().sessionId !== sessionId) return () => {};
  const openingActor = causalActor(source ?? readingRuntime.openingActor(sessionId));
  const location = () => currentLocation(view, bookId, contentVersion);
  const engine = createReadingEngineAdapter(view, bookId, contentVersion, sourceRevision, end);
  const publish = (event?: Event) => {
    const visible = readingVisibleText(view);
    const origin = event ? readingRenderActor((event as CustomEvent<object>).detail) : openingActor;
    readingRuntime.relocate(sessionId, location(), visible.text, engine, visible.state, origin);
  };
  const detach = readingRuntime.attach(sessionId, engine, location(), openingActor);
  view.addEventListener("relocate", publish);
  publish();
  return (origin) => {
    view.removeEventListener("relocate", publish);
    detach(origin);
  };
}
