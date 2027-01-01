/**
 * The walk of a book whose pages are drawn already, a PDF or a comic: see
 * `book-walk.ts`. Nothing is laid out here that a page could lose, so what is
 * asked of every page is that it comes, in its place, and shows something: what
 * was drawn of it, or the words that say it cannot be read.
 *
 * `words` are looked for in the text of the pages, and among their pictures,
 * which answer to their size (`300×420`).
 */
import type { FixedLayout } from "@foliate/fixed-layout";
import type { View } from "@foliate/view";
import { pictureWord } from "./picture-word";
import { empty, overlap, TimedOut, within, type Walk, type WalkOptions, type WalkProblem } from "./walking";

/** Whether a page has anything on it, and a broken picture is not anything. */
function showsSomething(doc: Document): boolean {
  if ([...doc.images].some((image) => image.complete && image.naturalWidth > 0)) return true;
  if ([...doc.querySelectorAll("canvas")].some((canvas) => canvas.width > 0 && canvas.height > 0)) return true;
  return !doc.images.length && /\S/.test(doc.body?.innerText ?? "");
}

export async function walkPages(view: View, renderer: FixedLayout, options: WalkOptions): Promise<Walk> {
  const { turnMs = 8000, budgetMs = Infinity, back = true, words = [], most = 12 } = options;
  const walk: Walk = { pages: 0, pagesBack: 0, sections: [], problems: [], unfinished: false };
  const deadline = performance.now() + budgetMs;
  const report = (kind: WalkProblem["kind"], index: number, message: string) =>
    walk.problems.push({ kind, index, message });

  const told: { edge: -1 | 1 | null } = { edge: null };
  const onEdge = (event: Event) => {
    told.edge = (event as CustomEvent<{ dir: -1 | 1 }>).detail.dir;
  };
  renderer.addEventListener("edge", onEdge);

  /** The pages on the screen, and not those kept ready behind it. */
  const place = () => {
    const area = renderer.readingArea;
    const shown = renderer
      .getContents()
      .filter(({ doc }) => {
        const frame = doc.defaultView?.frameElement;
        return (
          frame?.isConnected &&
          getComputedStyle(frame).visibility !== "hidden" &&
          !empty(overlap(frame.getBoundingClientRect(), area))
        );
      })
      .toSorted((a, b) => a.index - b.index);
    const indexes = shown.map(({ index }) => index).join("+");
    return {
      shown,
      index: shown[0]?.index ?? -1,
      key: renderer.scrolled ? `${Math.round(renderer.scrollTop)}px` : indexes || "nothing",
    };
  };

  const sought = new Set(words);
  const seen = new Set<number>();
  const look = () => {
    const { shown, index, key } = place();
    if (!shown.length) report("blank", index, `No page is on the screen at ${key}`);
    for (const { doc, index: of } of shown) {
      if (walk.sections.at(-1) !== of) walk.sections.push(of);
      if (seen.has(of)) continue;
      // Where pages are scrolled past, the one coming up may still be drawn.
      if (!showsSomething(doc)) {
        if (!renderer.scrolled) report("blank", of, `Page ${of} shows nothing`);
        continue;
      }
      seen.add(of);
      const said = sought.size
        ? [
            doc.body.textContent ?? "",
            ...[...doc.images].map((image) => pictureWord(image.naturalWidth, image.naturalHeight)),
          ].join(" ")
        : "";
      for (const word of sought) if (said.includes(word)) sought.delete(word);
    }
  };

  /** Turn until the book ends; the number of pages passed. */
  const go = async (dir: -1 | 1): Promise<number> => {
    const keys = new Set<string>([place().key]);
    const way = dir === 1 ? "next" : "previous";
    for (let pages = 1; ; pages++) {
      if (performance.now() > deadline) {
        walk.unfinished = true;
        return pages;
      }
      if (walk.problems.length >= most) return pages;
      const before = place();
      told.edge = null;
      try {
        await within(dir === 1 ? view.next() : view.prev(), turnMs);
        if (told.edge === dir) return pages;
        await within(renderer.waitForShownPage(), turnMs);
      } catch (error) {
        const hung = error instanceof TimedOut;
        report(
          hung ? "hung" : "failed",
          before.index,
          hung
            ? `The turn to the ${way} page never ended`
            : `The turn to the ${way} page failed: ${error instanceof Error ? error.message : JSON.stringify(error)}`,
        );
        if (hung || place().key === before.key) return pages;
      }
      const after = place();
      if (after.key === before.key) {
        report("stuck", before.index, `The turn to the ${way} page left the reader at ${before.key}`);
        return pages;
      }
      if (keys.has(after.key)) {
        report("repeated", after.index, `The page at ${after.key} came twice, turning to the ${way}`);
        return pages;
      }
      keys.add(after.key);
      if (dir === 1) look();
    }
  };

  try {
    await within(renderer.waitForShownPage(), turnMs).catch((error: unknown) =>
      report("failed", 0, `The first page was not drawn: ${error instanceof Error ? error.message : String(error)}`),
    );
    look();
    walk.pages = await go(1);
    const finished = !walk.unfinished && !walk.problems.some(({ kind }) => kind !== "blank");
    if (finished) {
      for (const [index, section] of view.book!.sections.entries())
        if (section.linear !== "no" && !walk.sections.includes(index))
          report("skipped", index, `Page ${index} (${String(section.id)}) was passed over`);
      if (sought.size)
        report("lost", -1, `No page that came by holds ${[...sought].slice(0, 6).join(", ")} (${sought.size} words)`);
      if (back) walk.pagesBack = await go(-1);
    }
  } finally {
    renderer.removeEventListener("edge", onEdge);
  }
  return walk;
}
