/**
 * Where a passage is drawn, for the system dictionary (platform/text-services):
 * macOS redraws the looked-up term over the page under its Dictionary popover,
 * so it needs the text's first line box in viewport coordinates and the font
 * it is shown in; iPad points its popover at the same box.
 */
import type { LookUpRequest, ViewportRect } from "@/platform/text-services";
import { getSelectionOverlayRects, type SelectionOverlayRect } from "./selection-text";

export type LookUpPlacement = Pick<LookUpRequest, "anchor" | "font">;

/** A reader-root rect in viewport coordinates. */
export function rootRectToViewport(rect: SelectionOverlayRect, rootRect: SelectionOverlayRect): ViewportRect {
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

/** The typography `range` starts in, its size drawn at `scale`. */
export function rangeFont(range: Range, scale = 1): LookUpPlacement["font"] {
  const start = range.startContainer;
  const element = start.nodeType === 3 ? start.parentElement : (start as Element);
  const style = element ? element.ownerDocument.defaultView?.getComputedStyle(element) : undefined;
  const size = style ? Number.parseFloat(style.fontSize) * scale : Number.NaN;
  return style && Number.isFinite(size) && size > 0 ? { families: fontFamilies(style.fontFamily), size } : undefined;
}

/** The first line of `range` in this window's own document and its typography, or null when nothing of it is drawn. */
export function documentRangePlacement(range: Range): LookUpPlacement | null {
  const line = getSelectionOverlayRects(range)[0];
  return line ? { anchor: line, font: rangeFont(range) } : null;
}
