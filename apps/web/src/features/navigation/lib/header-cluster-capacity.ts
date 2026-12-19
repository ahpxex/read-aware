/** Uniform header icon geometry: size-sm IconButton + the cluster's gap. */
export const HEADER_ITEM_WIDTH = 32;
export const HEADER_ITEM_GAP = 6;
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
};

/**
 * Room for the primary navigation and the cluster's icons together, once the
 * fixed parts of the row and the dots menu (with the safety margin) are set
 * aside. On phones the navigation's own fold is measured against this too.
 */
export function headerClusterRoom({ content, fixedLeft, rightSpacer }: HeaderRowWidths): number {
  return content - fixedLeft - rightSpacer - HEADER_DOTS_WIDTH - HEADER_SAFETY_MARGIN;
}

/**
 * How many of `itemCount` cluster icons fit in `room` beside the navigation
 * at its NATURAL width `navWidth`. The navigation never yields: the icons
 * collapse into the dots menu from the tail until what is left fits, down to
 * none at all.
 */
export function headerClusterCapacity(room: number, navWidth: number, itemCount: number): number {
  const fits = Math.floor((room - navWidth + HEADER_ITEM_GAP) / (HEADER_ITEM_WIDTH + HEADER_ITEM_GAP));
  return Math.max(0, Math.min(itemCount, fits));
}
