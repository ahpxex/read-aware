import { inNotices } from "./modal-focus";

/**
 * Whether a press on `target` lands inside a floating surface — the surface's
 * own subtree, or body-portaled floating UI marked `data-ui-portal` (a
 * Select's listbox, a palette, a footnote opened from within it). A portal
 * leaves the surface's subtree, so without the second rule an option click
 * in a Select inside a Popover dismissed the Popover before the option
 * registered. A notice (`Toast`) lies over whatever is open, and its action
 * does not close it. Popover, DropdownMenu and the reader's hold menu dismiss on a
 * press for which this is false.
 */
export function isPressInside(target: EventTarget | null, surface: Element | null | undefined): boolean {
  if (!(target instanceof Node)) return false;
  if (surface?.contains(target)) return true;
  return target instanceof Element && (target.closest("[data-ui-portal]") !== null || inNotices(target));
}
