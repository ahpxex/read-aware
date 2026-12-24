import { useSyncExternalStore, type Ref } from "react";
import { ReaderBackgroundLayer, type ReaderPalette } from "@/features/settings";
import type { PageCut } from "../lib/page-cut";
import type { ScrollMotion } from "../lib/scroll-motion";

type ReaderPageEdgesProps = {
  palette: ReaderPalette;
  /** What is covered at rest above and below the text, as CSS lengths: the room
   *  of a strip that comes back there. An edge without one stays the text's. */
  insets: { top: string; bottom: string };
  pageCut: PageCut;
  scrollMotion?: ScrollMotion;
  ref?: Ref<HTMLDivElement>;
};

const atRest = () => false;
const neverChanges = () => () => {};

/**
 * The page's edges in a scrolled book: the room of the header and footer
 * strips and of a phone's safe area. The text runs through it while it
 * scrolls, up to the window's own edges. Where it comes to rest, the page's
 * paper covers it there again, in step with the strips that come back on top,
 * and fades out over the lines beside it instead of cutting through one.
 *
 * Paper over the text rather than a mask on it: the scrolling surface stays as
 * it is, and only an opacity changes.
 */
export function ReaderPageEdges({ palette, insets, pageCut, scrollMotion, ref }: ReaderPageEdgesProps) {
  const scrolling = useSyncExternalStore(scrollMotion?.subscribe ?? neverChanges, scrollMotion?.current ?? atRest);
  const fades = useSyncExternalStore(pageCut.subscribe, pageCut.current);
  // Where nothing is kept clear, the window's edge ends the page, not paper.
  const top = `min(${fades.top}px, ${insets.top})`;
  const bottom = `min(${fades.bottom}px, ${insets.bottom})`;
  const cover = [
    "linear-gradient(to bottom",
    `black calc(${insets.top})`,
    `transparent calc(${insets.top} + ${top})`,
    `transparent calc(100% - ${insets.bottom} - ${bottom})`,
    `black calc(100% - ${insets.bottom}))`,
  ].join(", ");
  return (
    <div
      ref={ref}
      aria-hidden="true"
      data-ra-page-edges=""
      className="pointer-events-none absolute inset-0 transition-opacity duration-200"
      style={{ opacity: scrolling ? 0 : 1 }}
    >
      {/* As large as the page, so that its picture lies as it does behind the text. */}
      <div
        className="absolute inset-0"
        style={{ backgroundColor: palette.bg, WebkitMaskImage: cover, maskImage: cover }}
      >
        <ReaderBackgroundLayer palette={palette} />
      </div>
      {/* At rest the covered edges take the pointer, so that nothing under them
          is clicked unseen; in motion they are the page's. */}
      {(["top", "bottom"] as const).map((side) => (
        <div
          key={side}
          className="absolute inset-x-0"
          style={{ [side]: 0, height: insets[side], pointerEvents: scrolling ? "none" : "auto" }}
        />
      ))}
    </div>
  );
}
