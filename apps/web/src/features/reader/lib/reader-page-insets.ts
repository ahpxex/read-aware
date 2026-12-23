import { READER_STRIP_HEIGHT_PX } from "./header-footer-layout";

export type ReaderPageInsetsInput = {
  /** The header/footer strips active on each side. */
  strips: { top: boolean; bottom: boolean };
  /** A reflowable book laid out in pages: any change of its height re-breaks them. */
  reflowsInPages: boolean;
  /** The page keeps the room of the top bar that floats over it when it shows. */
  floatingTopBar: boolean;
};

/**
 * What the page keeps clear around its text, as CSS lengths: the safe area and,
 * above and below, the strips.
 *
 * Reflowable pages take the top inset of a shown status bar even while it is
 * hidden. The bar comes and goes with the chrome, and a page whose height
 * followed it was broken anew by the very swipe that hid the chrome: the text
 * just turned to could fall back onto the page before it, and the turn looked
 * undone (issue #70). They also start below the floating top bar, which
 * otherwise covers the first line of every column; the end of one page and the
 * start of the next then read as if a sentence were missing. On a phone, whose
 * screen is short, they do so only with a header strip: the strip stands in the
 * bar's room, and without one the bar covers the page it was called up over.
 *
 * Scrolled text passes under the bar, and a fixed page is scaled, not broken.
 */
export function readerPageInsets({ strips, reflowsInPages, floatingTopBar }: ReaderPageInsetsInput): {
  top: string;
  right: string;
  bottom: string;
  left: string;
} {
  const inset = (safe: string, strip: boolean) => (strip ? `calc(${safe} + ${READER_STRIP_HEIGHT_PX}px)` : safe);
  const bottom = inset("var(--ra-safe-bottom)", strips.bottom);
  // A display cutout or navigation bar beside a landscape page.
  const sides = { right: "var(--ra-safe-right)", left: "var(--ra-safe-left)" };
  if (!reflowsInPages) return { top: inset("var(--ra-safe-top)", strips.top), bottom, ...sides };
  const top = inset("var(--ra-safe-top-full)", strips.top);
  return { top: floatingTopBar ? `max(${top}, var(--ra-reader-bar-height-full))` : top, bottom, ...sides };
}
