import type { ReaderPanelSizes } from "@read-aware/core";
import type { ReaderDockPins } from "./reader-pins";

/**
 * The narrowest page column pinned docks may leave the book. Below it a pinned
 * dock no longer takes room from the page: it floats over the page with the
 * chrome, as an unpinned dock does.
 */
export const MIN_READING_COLUMN_PX = 360;

/** CSS pixels each side of the page gives up to a dock beside it; 0 is none. */
export type ReaderDockReservation = { left: number; right: number };

export const NO_DOCK_RESERVATION: ReaderDockReservation = Object.freeze({ left: 0, right: 0 });

export type ReaderDockInputs = {
  /** The phone layout: its panels are full-screen sheets, never docks. */
  exclusive: boolean;
  /** The left dock (contents or notes) is open. */
  leftOpen: boolean;
  /** The right dock (the AI chat, or a plugin's panel) is open. */
  rightOpen: boolean;
  /** The sides the reader pinned beside the page; an unpinned dock floats. */
  pins: ReaderDockPins;
  /** Committed dock widths — never a drag in progress, so a drag reflows the
   * book once, on release. */
  sizes: ReaderPanelSizes;
  /** The reader workspace's own width: the window's, never the page column's,
   * so the decision cannot feed back on itself. */
  workspaceWidth: number;
};

/**
 * Which open docks sit beside the page instead of over it. A dock floats over
 * the page unless the reader pinned its side. Pinned docks all sit beside it
 * when the page keeps `MIN_READING_COLUMN_PX`; otherwise the left dock yields
 * first — the chat is the one read alongside the book, the contents and notes
 * are visited — and then the chat, when even it alone would leave too little.
 */
export function reserveReaderDocks({
  exclusive,
  leftOpen,
  rightOpen,
  pins,
  sizes,
  workspaceWidth,
}: ReaderDockInputs): ReaderDockReservation {
  if (exclusive || !(workspaceWidth > 0)) return NO_DOCK_RESERVATION;
  const left = leftOpen && pins.left ? sizes.toc : 0;
  const right = rightOpen && pins.right ? sizes.chat : 0;
  const candidates: ReaderDockReservation[] = [
    { left, right },
    { left: 0, right },
    { left, right: 0 },
  ];
  for (const candidate of candidates) {
    if (candidate.left + candidate.right === 0) continue;
    if (workspaceWidth - candidate.left - candidate.right >= MIN_READING_COLUMN_PX) return candidate;
  }
  return NO_DOCK_RESERVATION;
}
