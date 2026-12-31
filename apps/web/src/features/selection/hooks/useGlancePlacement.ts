import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { BesidePlacement } from "@/features/plugins";
import { glancePlacement } from "../lib/glance-placement";
import { overlayBounds } from "../lib/overlay-bounds";
import type { SelectionOverlayRect } from "../lib/selection-text";

/**
 * Keeps the card about the selected words clear of them and of their bar,
 * wherever the bar went. `overlayRef` goes on the overlay the card stands in,
 * the caller's own and not the bar's: the element around a component is not
 * attached yet when the component first measures.
 */
export function useGlancePlacement(
  barRef: RefObject<HTMLElement | null>,
  anchorRect: SelectionOverlayRect,
  barTop: number,
): { overlayRef: RefObject<HTMLDivElement | null>; placement: BesidePlacement | null } {
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const [placement, setPlacement] = useState<BesidePlacement | null>(null);
  useLayoutEffect(() => {
    const overlay = overlayRef.current;
    const bar = barRef.current;
    if (!overlay || !bar) return;
    const place = () =>
      setPlacement(
        glancePlacement(
          anchorRect,
          { top: barTop, height: bar.offsetHeight },
          overlayBounds(overlay),
          overlay.offsetHeight,
        ),
      );
    place();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(place);
    observer.observe(overlay);
    return () => observer.disconnect();
  }, [anchorRect, barRef, barTop]);
  return { overlayRef, placement };
}
