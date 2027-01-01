/**
 * What the two walks have in common: `book-walk.ts` turns the pages of books
 * that are laid out here, `page-walk.ts` those of books whose pages are drawn
 * already (PDFs, comics).
 */
export type WalkProblem = {
  kind: "stuck" | "failed" | "hung" | "repeated" | "skipped" | "blank" | "unseen" | "lost";
  /** The section of the reading order it is about. */
  index: number;
  message: string;
};

export type Walk = {
  /** Pages (or screens, in scrolled flow) from the first to the last. */
  pages: number;
  /** Pages back from the last to the first. */
  pagesBack: number;
  /** Sections shown, in the order they came. */
  sections: number[];
  problems: WalkProblem[];
  /** The walk ended for lack of time, not because the book ended. */
  unfinished: boolean;
};

export type WalkOptions = {
  /** How long one turn may take. */
  turnMs?: number;
  /** When to give up on a long book. */
  budgetMs?: number;
  /** Blank pages in a row before it is a complaint: a turn that shows nothing new looks like one that did nothing. */
  blankRun?: number;
  /** Also turn back to the first page. */
  back?: boolean;
  /** Look for text that is on no page. */
  text?: boolean;
  /** Words the book holds: a chapter that lost its text on the way in has nothing that could be missed. */
  words?: readonly string[];
  /** Problems after which the walk stops. */
  most?: number;
};

export class TimedOut extends Error {}

/** `promise`, or a failure once it has been waited for that long. */
export async function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new TimedOut(`no answer in ${ms} ms`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export const frames = (count: number) =>
  new Promise<void>((resolve) => {
    const step = () => (count-- > 0 ? requestAnimationFrame(step) : resolve());
    step();
  });

export type Box = { left: number; top: number; right: number; bottom: number };
export const overlap = (a: Box, b: Box): Box => ({
  left: Math.max(a.left, b.left),
  top: Math.max(a.top, b.top),
  right: Math.min(a.right, b.right),
  bottom: Math.min(a.bottom, b.bottom),
});
export const empty = (box: Box) => box.right - box.left < 1 || box.bottom - box.top < 1;
