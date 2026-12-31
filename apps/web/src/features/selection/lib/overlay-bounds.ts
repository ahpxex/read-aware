import { safeViewport, type ViewportBounds } from "@read-aware/ui";

/**
 * What a floating surface may use of the overlay `container` it is placed in,
 * in the container's own coordinates: all of it, less what a cutout, a system
 * bar or an on-screen keyboard covers.
 */
export function overlayBounds(container: HTMLElement): ViewportBounds {
  const frame = container.getBoundingClientRect();
  const safe = safeViewport();
  return {
    left: Math.max(0, safe.left - frame.left),
    top: Math.max(0, safe.top - frame.top),
    right: Math.min(container.offsetWidth, safe.right - frame.left),
    bottom: Math.min(container.offsetHeight, safe.bottom - frame.top),
  };
}
