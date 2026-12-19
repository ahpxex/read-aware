import { useCallback, useLayoutEffect, useState, type RefObject } from "react";

/** Gap between the anchor and the panel (mt-2 / mb-2) plus viewport breathing room. */
const PANEL_GAP = 8;
const VIEWPORT_EDGE_GAP = 8;

export type VerticalPlacement = { side: "top" | "bottom"; space: number };

/**
 * Which side of its anchor a floating surface opens on, and the height it can
 * use there — the rule every anchored surface in the design system shares
 * (Popover and DropdownMenu through useVerticalPlacement, Select directly).
 *
 * `margin` is the room the surface keeps on each side of the space: the gap
 * to its anchor plus any gap to the viewport edge. `desired` is the height
 * the surface wants. "auto" prefers below and flips above only when `desired`
 * does not fit below and above offers more room; "top" and "bottom" keep
 * their side. `space` is the whole pixels left on the chosen side.
 */
export function resolveVerticalPlacement({
  anchor,
  viewport,
  margin,
  desired,
  side,
}: {
  anchor: { top: number; bottom: number };
  viewport: { top: number; bottom: number };
  margin: number;
  desired: number;
  side: "bottom" | "top" | "auto";
}): VerticalPlacement {
  const spaceAbove = Math.max(0, Math.floor(anchor.top - viewport.top - margin));
  const spaceBelow = Math.max(0, Math.floor(viewport.bottom - anchor.bottom - margin));
  const resolved =
    side === "top" || (side === "auto" && spaceBelow < desired && spaceAbove > spaceBelow) ? "top" : "bottom";
  return { side: resolved, space: resolved === "top" ? spaceAbove : spaceBelow };
}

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
    // What the panel wants: content height bounded by any max-h the caller
    // put on it — the wrapper constraint never reaches this property.
    const classCap = Number.parseFloat(getComputedStyle(panel).maxHeight);
    const desired = Math.min(panel.scrollHeight, Number.isFinite(classCap) ? classCap : Infinity);
    const next = resolveVerticalPlacement({
      anchor: rect,
      viewport: { top: viewportTop, bottom: viewportBottom },
      margin: PANEL_GAP + VIEWPORT_EDGE_GAP,
      desired,
      side,
    });
    setPlacement((current) => (current && current.side === next.side && current.space === next.space ? current : next));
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
