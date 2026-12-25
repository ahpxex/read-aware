import { useLayoutEffect, useState, type RefObject } from "react";
import { useMediaQuery } from "@read-aware/ui/media";
import { actionBarCapacity, FINGER_SIZES, POINTER_SIZES, type ActionBarParts } from "../lib/action-bar-fit";

/**
 * How many of a bar's actions fit in one row of `containerRef`, the surface
 * the bar floats over. The bar's widest is a share of that surface (its
 * `max-width`), never of what it holds, so the answer does not feed back into
 * itself.
 */
export function useActionBarCapacity(containerRef: RefObject<HTMLElement | null>, parts: ActionBarParts): number {
  const sizes = useMediaQuery("(pointer: coarse)") ? FINGER_SIZES : POINTER_SIZES;
  // Unmeasured, everything shows.
  const [room, setRoom] = useState(Number.POSITIVE_INFINITY);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const measure = () => {
      // The bar keeps 10px from each side (`max-w-[calc(100%-1.25rem)]`).
      if (container.clientWidth > 0) setRoom(container.clientWidth - 20);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, [containerRef]);

  return actionBarCapacity(parts, room, sizes);
}
