import { useLayoutEffect, useRef, useState } from "react";
import { safeViewport } from "@read-aware/ui";
import type { SelectionOverlayRect } from "../lib/selection-text";

const EDGE_PADDING = 10;
const MENU_OFFSET = 12;

type MenuPosition = { left: number; top: number };

/**
 * Position a floating menu against a selection/annotation anchor rect, kept
 * inside its container: centered on the anchor and placed above it (or below,
 * with `prefer: "below"`), flipping to the other side when there isn't room.
 * `containerRef` measures the bounds, less what a display cutout or a system
 * bar covers of the container; `menuRef` measures the menu. Both must be
 * attached by the caller. The position follows both sizes, so a surface that
 * grows (a note card as its text wraps) stays inside the bounds, and so does one
 * whose container shrinks (a tablet's on-screen keyboard takes the bottom of it).
 */
export function useAnchoredMenuPosition(
  anchorRect: SelectionOverlayRect | null | undefined,
  { prefer = "above" }: { prefer?: "above" | "below" } = {},
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [position, setPosition] = useState<MenuPosition>({
    left: EDGE_PADDING,
    top: EDGE_PADDING,
  });

  useLayoutEffect(() => {
    const container = containerRef.current;
    const menu = menuRef.current;
    if (!container || !menu || !anchorRect) return;

    const place = () => {
      // The container less what a cutout or a system bar covers of it.
      const frame = container.getBoundingClientRect();
      const safe = safeViewport();
      const leftEdge = Math.max(0, safe.left - frame.left) + EDGE_PADDING;
      const topEdge = Math.max(0, safe.top - frame.top) + EDGE_PADDING;
      const rightEdge = Math.min(container.offsetWidth, safe.right - frame.left) - EDGE_PADDING;
      const bottomEdge = Math.min(container.offsetHeight, safe.bottom - frame.top) - EDGE_PADDING;
      const menuWidth = menu.offsetWidth;
      const menuHeight = menu.offsetHeight;
      const anchorCenterX = anchorRect.left + anchorRect.width / 2;
      const above = anchorRect.top - menuHeight - MENU_OFFSET;
      const below = anchorRect.top + anchorRect.height + MENU_OFFSET;
      const fitsAbove = above >= topEdge;
      const fitsBelow = below + menuHeight <= bottomEdge;
      const lowest = Math.max(topEdge, bottomEdge - menuHeight);

      const left = Math.min(
        Math.max(leftEdge, anchorCenterX - menuWidth / 2),
        Math.max(leftEdge, rightEdge - menuWidth),
      );
      // The anchor itself may lie below the bounds: a keyboard covers it.
      const top = Math.min(
        prefer === "below" ? (fitsBelow || !fitsAbove ? below : above) : fitsAbove ? above : below,
        lowest,
      );

      setPosition((current) => (current.left === left && current.top === top ? current : { left, top }));
    };

    place();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(place);
    observer.observe(menu);
    observer.observe(container);
    return () => observer.disconnect();
  }, [anchorRect, prefer]);

  return { containerRef, menuRef, position };
}
