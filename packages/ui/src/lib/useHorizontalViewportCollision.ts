import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";

const VIEWPORT_EDGE_GAP = 8;

type HorizontalAlignment = "left" | "right" | "center";

/**
 * How far to move a floating surface sideways so it stays VIEWPORT_EDGE_GAP
 * inside the viewport. `rect` is where it is drawn now, `appliedShift` the
 * shift that drawing already includes, so the answer is measured from the
 * surface's natural position. One wider than the viewport pins to the left gap.
 */
export function viewportShift(
  rect: { left: number; right: number; width: number },
  appliedShift: number,
  viewport: { left: number; right: number },
): number {
  const naturalLeft = rect.left - appliedShift;
  const naturalRight = rect.right - appliedShift;
  const availableWidth = viewport.right - viewport.left - VIEWPORT_EDGE_GAP * 2;
  if (rect.width > availableWidth || naturalLeft < viewport.left + VIEWPORT_EDGE_GAP)
    return viewport.left + VIEWPORT_EDGE_GAP - naturalLeft;
  if (naturalRight > viewport.right - VIEWPORT_EDGE_GAP) return viewport.right - VIEWPORT_EDGE_GAP - naturalRight;
  return 0;
}

/** Keep an anchored floating surface inside the visible viewport horizontally. */
export function useHorizontalViewportCollision(
  open: boolean,
  align: HorizontalAlignment,
): {
  floatingRef: RefObject<HTMLDivElement | null>;
  positionStyle: CSSProperties;
} {
  const floatingRef = useRef<HTMLDivElement>(null);
  const appliedShiftRef = useRef(0);
  const [horizontalShift, setHorizontalShift] = useState(0);

  const updatePosition = useCallback(() => {
    const floating = floatingRef.current;
    if (!floating) return;

    const rect = floating.getBoundingClientRect();
    const viewport = window.visualViewport;
    const viewportLeft = viewport?.offsetLeft ?? 0;
    const viewportRight = viewportLeft + (viewport?.width ?? document.documentElement.clientWidth);
    const nextShift = viewportShift(rect, appliedShiftRef.current, { left: viewportLeft, right: viewportRight });
    appliedShiftRef.current = nextShift;
    setHorizontalShift((current) => (Math.abs(current - nextShift) < 0.5 ? current : nextShift));
  }, []);

  useLayoutEffect(() => {
    if (!open || !floatingRef.current) return;

    updatePosition();
    const floating = floatingRef.current;
    const resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(updatePosition);
    resizeObserver?.observe(floating);
    // Overlay entrance animations temporarily scale the measured rect. Re-run
    // once the surface reaches its final size so the viewport gap is exact.
    floating.addEventListener("animationend", updatePosition);
    window.addEventListener("resize", updatePosition);
    window.visualViewport?.addEventListener("resize", updatePosition);

    return () => {
      resizeObserver?.disconnect();
      floating.removeEventListener("animationend", updatePosition);
      window.removeEventListener("resize", updatePosition);
      window.visualViewport?.removeEventListener("resize", updatePosition);
    };
  }, [align, open, updatePosition]);

  const positionStyle: CSSProperties =
    align === "right"
      ? { right: -horizontalShift }
      : align === "center"
        ? { left: `calc(50% + ${horizontalShift}px)` }
        : { left: horizontalShift };

  return { floatingRef, positionStyle };
}
