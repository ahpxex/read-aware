import type { ResolvedNavigation } from "@foliate/book";
import type { View } from "@foliate/view";

/** The renderer of a View that has opened a book; failing loudly keeps a suite honest. */
export function rendererOf(view: View): NonNullable<View["renderer"]> {
  const renderer = view.renderer;
  if (!renderer) throw new Error("The view has no renderer; open a book first");
  return renderer;
}

/** The Range a resolved navigation designates in a loaded document (CFIs resolve to ranges). */
export function anchorRangeOf(resolved: ResolvedNavigation, doc: Document): Range {
  const anchor = typeof resolved.anchor === "function" ? resolved.anchor(doc) : resolved.anchor;
  // Documents live in their own iframe realms, so check the shape rather than `instanceof Range`.
  if (anchor == null || typeof anchor === "number" || !("startContainer" in anchor)) {
    throw new Error("The navigation did not resolve to a range");
  }
  return anchor;
}

/** The RGBA pixels of part of a canvas (all of it by default), whatever it shows them from. */
export function canvasPixels(
  canvas: HTMLCanvasElement,
  x = 0,
  y = 0,
  width = canvas.width,
  height = canvas.height,
): Uint8ClampedArray {
  const copy = document.createElement("canvas");
  copy.width = width;
  copy.height = height;
  const context = copy.getContext("2d")!;
  context.drawImage(canvas, -Math.round(x), -Math.round(y));
  return context.getImageData(0, 0, width, height).data;
}
