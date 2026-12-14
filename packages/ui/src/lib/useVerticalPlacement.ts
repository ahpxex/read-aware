import { useCallback, useLayoutEffect, useState, type RefObject } from "react";

/** Gap between the anchor and the panel (mt-2 / mb-2) plus viewport breathing room. */
const PANEL_GAP = 8;
const VIEWPORT_EDGE_GAP = 8;

export type VerticalPlacement = { side: "top" | "bottom"; space: number };

/**
 * The side and height an open panel can actually use, measured against the
 * visible viewport — Popover's and DropdownMenu's shared rule. With "auto" the
 * panel prefers below its anchor and flips up only when its content cannot
 * fit below and the space above is larger.
 *
 * Callers apply the measured space to a flex wrapper around the panel, never
 * to the panel's own max-height: the panel's max-height is read here as the
 * caller's cap, so the result is the minimum of content, that cap and the
 * real space.
 * Re-measured on viewport changes (rotation, on-screen keyboard) and when the
 * panel's own content resizes.
 */
export function useVerticalPlacement(
  open: boolean,
  anchorRef: RefObject<HTMLDivElement | null>,
  panelRef: RefObject<HTMLDivElement | null>,
  side: "bottom" | "top" | "auto",
): VerticalPlacement | null {
  const [placement, setPlacement] = useState<VerticalPlacement | null>(null);

  const measure = useCallback(() => {
    const anchor = anchorRef.current;
    const panel = panelRef.current;
    if (!anchor || !panel) return;
    const rect = anchor.getBoundingClientRect();
    const viewport = window.visualViewport;
    const viewportTop = viewport?.offsetTop ?? 0;
    const viewportBottom = viewportTop + (viewport?.height ?? window.innerHeight);
    const spaceAbove = Math.max(0, Math.floor(rect.top - viewportTop - PANEL_GAP - VIEWPORT_EDGE_GAP));
    const spaceBelow = Math.max(0, Math.floor(viewportBottom - rect.bottom - PANEL_GAP - VIEWPORT_EDGE_GAP));
    // What the panel wants: content height bounded by any max-h the caller
    // put on it — the wrapper constraint never reaches this property.
    const classCap = Number.parseFloat(getComputedStyle(panel).maxHeight);
    const desired = Math.min(panel.scrollHeight, Number.isFinite(classCap) ? classCap : Infinity);
    const resolved =
      side === "top" || (side === "auto" && spaceBelow < desired && spaceAbove > spaceBelow) ? "top" : "bottom";
    const space = resolved === "top" ? spaceAbove : spaceBelow;
    setPlacement((current) =>
      current && current.side === resolved && current.space === space ? current : { side: resolved, space },
    );
  }, [anchorRef, panelRef, side]);

  useLayoutEffect(() => {
    if (!open) {
      setPlacement(null);
      return;
    }
    measure();
    const panel = panelRef.current;
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    if (panel) observer?.observe(panel);
    window.addEventListener("resize", measure);
    window.visualViewport?.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
      window.visualViewport?.removeEventListener("resize", measure);
    };
  }, [open, measure, panelRef]);

  return placement;
}
