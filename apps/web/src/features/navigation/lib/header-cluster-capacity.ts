/** Uniform header icon geometry: size-sm IconButton + the cluster's gap. */
export const HEADER_ITEM_WIDTH = 32;
export const HEADER_ITEM_GAP = 6;
/** The gap on a touch screen, which keeps the icons a fingertip apart (the clusters' `pointer-coarse:gap-3`). */
export const HEADER_TOUCH_GAP = 12;
export const HEADER_DOTS_WIDTH = 32;
/** Breathing room so items collapse a step before they would touch. */
export const HEADER_SAFETY_MARGIN = 12;

/** The header row's widths that bound the icon cluster, in CSS pixels. */
export type HeaderRowWidths = {
  /** The row's content box: its client width less its horizontal padding. */
  content: number;
  /** The fixed left part: the traffic-light or cutout spacer, back button and status. */
  fixedLeft: number;
  /** The spacer that clears caption controls or a display cutout on the right. */
  rightSpacer: number;
  /**
   * What stays empty between the row's parts. A desktop header has no gaps of
   * its own there and takes the margin; a phone's row has gaps, which the
   * navigation can no more fill than the icons can.
   */
  clearance?: number;
};

/**
 * Room for the primary navigation and the cluster's icons together, once the
 * fixed parts of the row, the dots menu and the clearance are set aside. On phones the navigation's own fold is measured against this too.
 */
export function headerClusterRoom({
  content,
  fixedLeft,
  rightSpacer,
  clearance = HEADER_SAFETY_MARGIN,
}: HeaderRowWidths): number {
  return content - fixedLeft - rightSpacer - HEADER_DOTS_WIDTH - clearance;
}

/**
 * How many of `itemCount` cluster icons fit in `room` beside the navigation
 * at its NATURAL width `navWidth`, each with the gap to its neighbour (the
 * last one's is the dots menu). The navigation never yields: the icons
 * collapse into the dots menu from the tail until what is left fits, down to
 * none at all.
 */
export function headerClusterCapacity(
  room: number,
  navWidth: number,
  itemCount: number,
  gap: number = HEADER_ITEM_GAP,
): number {
  const fits = Math.floor((room - navWidth) / (HEADER_ITEM_WIDTH + gap));
  return Math.max(0, Math.min(itemCount, fits));
}
