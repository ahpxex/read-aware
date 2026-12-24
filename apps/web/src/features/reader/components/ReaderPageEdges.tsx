import { useSyncExternalStore, type Ref } from "react";
import { ReaderBackgroundLayer, type ReaderPalette } from "@/features/settings";
import type { ScrollMotion } from "../lib/scroll-motion";

type ReaderPageEdgesProps = {
  palette: ReaderPalette;
  /** What the page keeps clear above and below its text, as CSS lengths. */
  insets: { top: string; bottom: string };
  scrollMotion?: ScrollMotion;
  ref?: Ref<HTMLDivElement>;
};

const atRest = () => false;
const neverChanges = () => () => {};

/**
 * The page's edges in a scrolled book: the room of the header and footer
 * strips and of a phone's safe area. The text runs through it while it
 * scrolls, up to the window's own edges. Where it comes to rest, the page's
 * paper covers it there again, in step with the strips that come back on top.
 *
 * Paper over the text rather than a clip or a mask on it: the scrolling
 * surface stays as it is, and only an opacity changes.
 */
export function ReaderPageEdges({ palette, insets, scrollMotion, ref }: ReaderPageEdgesProps) {
  const scrolling = useSyncExternalStore(scrollMotion?.subscribe ?? neverChanges, scrollMotion?.current ?? atRest);
  return (
    <div
      ref={ref}
      aria-hidden="true"
      data-ra-page-edges=""
      className="pointer-events-none absolute inset-0 transition-opacity duration-200"
      style={{ opacity: scrolling ? 0 : 1 }}
    >
      {[`inset(0 0 calc(100% - ${insets.top}) 0)`, `inset(calc(100% - ${insets.bottom}) 0 0 0)`].map((clipPath) => (
        // As large as the page, so that its picture lies as it does behind the
        // text, and cut to the edge. At rest the edge takes the pointer, so
        // that nothing under it is clicked unseen; in motion it is the page's.
        <div
          key={clipPath}
          className="absolute inset-0"
          style={{ clipPath, backgroundColor: palette.bg, pointerEvents: scrolling ? "none" : "auto" }}
        >
          <ReaderBackgroundLayer palette={palette} />
        </div>
      ))}
    </div>
  );
}
