import type { Highlight } from "./annotation-types";

/** Swatch colors shown in the annotation menus (translucent, look right as dots). */
export const HIGHLIGHT_COLORS: Record<Highlight["color"], string> = {
  yellow: "rgba(250, 204, 21, 0.35)",
  green: "rgba(74, 222, 128, 0.30)",
  blue: "rgba(96, 165, 250, 0.30)",
  pink: "rgba(251, 113, 133, 0.30)",
};

/**
 * Saturated strokes for thin marks — underlines, and the rule beside a
 * highlight in an annotation list. A thin line needs more weight than a fill.
 */
export const UNDERLINE_STROKE: Record<Highlight["color"], string> = {
  yellow: "#eab308",
  green: "#22c55e",
  blue: "#3b82f6",
  pink: "#ec4899",
};
