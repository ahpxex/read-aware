/**
 * Where a passage is drawn, for the system dictionary (platform/text-services):
 * macOS redraws the looked-up term over the page under its Dictionary popover,
 * so it needs the text's first line box in viewport coordinates and the font
 * the reader shows it in; iPad points its popover at the same box.
 */
import type { LookUpRequest, ViewportRect } from "../../../platform/text-services";
import type { FoliateView } from "./foliate-engine";
import { measureSectionToRoot, visibleFrameRectInRoot, type GeometryRect } from "./frame-geometry";
import { getSelectionOverlayRects } from "./selection-overlay";

export type LookUpPlacement = Pick<LookUpRequest, "anchor" | "font">;

/** A reader-root rect in viewport coordinates. */
export function rootRectToViewport(rect: GeometryRect, rootRect: GeometryRect): ViewportRect {
  return { left: rect.left + rootRect.left, top: rect.top + rootRect.top, width: rect.width, height: rect.height };
}

/** The families of a computed `font-family` list in order, unquoted. The
 *  native side walks them as the browser does, generic families included: a
 *  book's own fonts are web fonts the system cannot load, so the installed
 *  family or generic the page falls back to is usually what resolves. */
export function fontFamilies(fontFamily: string): string[] {
  const families: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (const char of fontFamily) {
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === ",") {
      families.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  families.push(current);
  return families.map((family) => family.trim()).filter((family) => family.length > 0);
}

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
  const start = range.startContainer;
  const element = start.nodeType === Node.TEXT_NODE ? start.parentElement : (start as Element);
  const style = element ? doc.defaultView?.getComputedStyle(element) : undefined;
  const size = style ? Number.parseFloat(style.fontSize) * mapping.scale : Number.NaN;
  return {
    anchor: rootRectToViewport(line, mapping.rootRect),
    font: style && Number.isFinite(size) && size > 0 ? { families: fontFamilies(style.fontFamily), size } : undefined,
  };
}
