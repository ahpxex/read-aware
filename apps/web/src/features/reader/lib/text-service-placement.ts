/**
 * Where a passage of the book is drawn, for the system dictionary
 * (`LookUpPlacement`): its section is a frame of its own, so its boxes and
 * font size are mapped to the reader's root and from there to the viewport.
 */
import { getSelectionOverlayRects, rangeFont, rootRectToViewport, type LookUpPlacement } from "@/features/selection";
import type { FoliateView } from "./foliate-engine";
import { measureSectionToRoot, visibleFrameRectInRoot, type GeometryRect } from "./frame-geometry";

/** The live range `cfi` addresses in its rendered section, or null when the
 *  section is not rendered (or the CFI no longer resolves there). */
export function liveRangeForCfi(view: FoliateView | null | undefined, cfi: string): Range | null {
  if (!view) return null;
  try {
    const resolved = view.resolveCFI(cfi);
    const content = view.renderer?.getContents().find((entry) => entry.index === resolved.index);
    if (!content || typeof resolved.anchor !== "function") return null;
    const anchor = resolved.anchor(content.doc);
    // The range lives in the section's realm, so `instanceof Range` would fail.
    if (!anchor || typeof anchor === "number" || !("commonAncestorContainer" in anchor) || anchor.collapsed) {
      return null;
    }
    return anchor;
  } catch {
    // A CFI from another rendering of the book: the caller falls back to the menu's anchor.
    return null;
  }
}

/** The first visible line of `range` and its typography, or null when no part
 *  of it is on screen. Sizes follow the frame's display scale (fixed layout). */
export function rangePlacement(range: Range, root: Element): LookUpPlacement | null {
  const doc = range.startContainer.ownerDocument;
  const mapping = measureSectionToRoot(doc, root);
  if (!doc || !mapping) return null;
  const line = getSelectionOverlayRects(range)
    .map((rect) => visibleFrameRectInRoot(rect, mapping))
    .find((rect): rect is GeometryRect => rect != null);
  if (!line) return null;
  return { anchor: rootRectToViewport(line, mapping.rootRect), font: rangeFont(range, mapping.scale) };
}
