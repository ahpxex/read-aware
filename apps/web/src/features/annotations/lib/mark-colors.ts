import type { Highlight } from "./annotation-types";

/*
 * The colors of a reader's marks: ochre, verdigris, Prussian blue and madder,
 * the inks a printed page would have. A mark can cover a whole paragraph, so
 * they are quiet; each color's wash and its line share one hue. src/index.css
 * restates them for the marks in replies (tests/mark-colors.test.ts).
 */

/** Washes, painted over a page at `--overlayer-highlight-opacity` and shown solid as swatches. */
export const HIGHLIGHT_COLORS: Record<Highlight["color"], string> = {
  yellow: "#e5b64a",
  green: "#79b58d",
  blue: "#70a4d0",
  pink: "#d7828d",
};

/**
 * Strokes for thin marks: underlines, and the rule beside a highlight in an
 * annotation list. A line needs more weight than a wash: each reads at 3:1 or
 * more on every built-in page color.
 */
export const UNDERLINE_STROKE: Record<Highlight["color"], string> = {
  yellow: "#a37d1e",
  green: "#45805b",
  blue: "#4077a3",
  pink: "#af5362",
};

/** What is on the page but no color the reader chose: a note's line, what the agent points at. */
export const NEUTRAL_STROKE = "#78716c";
