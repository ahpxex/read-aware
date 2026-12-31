import { rangeContentRects } from "./range-rects.js";

export type DrawOptions = {
  color?: string;
  width?: number;
  writingMode?: string;
  radius?: number;
  src?: string;
  /** READAWARE: how far the drawing extends past the text toward the next line, as a rule under it does. */
  reach?: number;
};

export type DrawFunction = (rects: Iterable<DOMRect, void, unknown>, options: DrawOptions) => SVGElement;
type Overlay = {
  range: Range;
  draw: DrawFunction;
  options: DrawOptions;
  element: SVGElement;
  rects: DOMRect[];
  hitValue: string | null;
};

const createSVGElement = (tag: string): SVGElement => document.createElementNS("http://www.w3.org/2000/svg", tag);

export class Overlayer {
  #svg = createSVGElement("svg");
  #map = new Map<string, Overlay>();
  #layers = new Map<string, { draw: () => SVGElement; element: SVGElement }>();
  constructor() {
    Object.assign(this.#svg.style, {
      position: "absolute",
      top: "0",
      left: "0",
      width: "100%",
      height: "100%",
      pointerEvents: "none",
    });
  }
  get element() {
    return this.#svg;
  }
  add(
    key: string,
    range: Range | ((root: Node) => Range),
    draw: DrawFunction,
    options: DrawOptions,
    hitValue: string | null = key,
  ) {
    if (this.#map.has(key)) this.remove(key);
    if (typeof range === "function") range = range(this.#svg.getRootNode());
    const rects = rangeContentRects(range);
    const element = draw(rects, options);
    this.#svg.append(element);
    this.#map.set(key, { range, draw, options, element, rects, hitValue });
  }
  remove(key: string) {
    const overlay = this.#map.get(key);
    if (!overlay) return;
    this.#svg.removeChild(overlay.element);
    this.#map.delete(key);
  }
  /**
   * READAWARE: a drawing that finds its own places in the document, such as the
   * words set over other words. Drawn again with the marks; never hit by a tap.
   */
  setLayer(key: string, draw: (() => SVGElement) | null) {
    this.#layers.get(key)?.element.remove();
    this.#layers.delete(key);
    if (!draw) return;
    const element = draw();
    this.#svg.append(element);
    this.#layers.set(key, { draw, element });
  }
  redraw() {
    for (const layer of this.#layers.values()) {
      const element = layer.draw();
      layer.element.replaceWith(element);
      layer.element = element;
    }
    for (const obj of this.#map.values()) {
      const { range, draw, options, element } = obj;
      this.#svg.removeChild(element);
      const rects = rangeContentRects(range);
      const el = draw(rects, options);
      this.#svg.append(el);
      obj.element = el;
      obj.rects = rects;
    }
  }
  hitTest({ x, y }: { x: number; y: number }): [string, Range] | [] {
    // loop in reverse to hit more recently added items first
    const overlays = Array.from(this.#map.values()).reverse();
    const hit = (reaches: (options: DrawOptions) => { right: number; bottom: number }): [string, Range] | null => {
      for (const { range, options, rects, hitValue } of overlays) {
        if (hitValue === null) continue;
        const reach = reaches(options);
        for (const { left, top, right, bottom } of rects)
          if (top <= y && left <= x && bottom + reach.bottom > y && right + reach.right > x) return [hitValue, range];
      }
      return null;
    };
    // READAWARE: marked words come first, then the lines drawn past them, which
    // may touch the words of the next line where the leading is tight.
    return (
      hit(() => ({ right: 0, bottom: 0 })) ??
      hit(({ reach = 0, writingMode = "" }) =>
        /^(vertical|sideways)-/.test(writingMode) ? { right: reach, bottom: 0 } : { right: 0, bottom: reach },
      ) ??
      []
    );
  }
  static underline(rects: Iterable<DOMRect, void, unknown>, options: DrawOptions = {}) {
    const { color = "red", width: strokeWidth = 2, writingMode } = options;
    const g = createSVGElement("g");
    g.setAttribute("fill", color);
    if (writingMode === "vertical-rl" || writingMode === "vertical-lr")
      for (const { right, top, height } of rects) {
        const el = createSVGElement("rect");
        el.setAttribute("x", String(right - strokeWidth));
        el.setAttribute("y", String(top));
        el.setAttribute("height", String(height));
        el.setAttribute("width", String(strokeWidth));
        g.append(el);
      }
    else
      for (const { left, bottom, width } of rects) {
        const el = createSVGElement("rect");
        el.setAttribute("x", String(left));
        el.setAttribute("y", String(bottom - strokeWidth));
        el.setAttribute("height", String(strokeWidth));
        el.setAttribute("width", String(width));
        g.append(el);
      }
    return g;
  }
  static strikethrough(rects: Iterable<DOMRect, void, unknown>, options: DrawOptions = {}) {
    const { color = "red", width: strokeWidth = 2, writingMode } = options;
    const g = createSVGElement("g");
    g.setAttribute("fill", color);
    if (writingMode === "vertical-rl" || writingMode === "vertical-lr")
      for (const { right, left, top, height } of rects) {
        const el = createSVGElement("rect");
        el.setAttribute("x", String((right + left) / 2));
        el.setAttribute("y", String(top));
        el.setAttribute("height", String(height));
        el.setAttribute("width", String(strokeWidth));
        g.append(el);
      }
    else
      for (const { left, top, bottom, width } of rects) {
        const el = createSVGElement("rect");
        el.setAttribute("x", String(left));
        el.setAttribute("y", String((top + bottom) / 2));
        el.setAttribute("height", String(strokeWidth));
        el.setAttribute("width", String(width));
        g.append(el);
      }
    return g;
  }
  static squiggly(rects: Iterable<DOMRect, void, unknown>, options: DrawOptions = {}) {
    const { color = "red", width: strokeWidth = 2, writingMode } = options;
    const g = createSVGElement("g");
    g.setAttribute("fill", "none");
    g.setAttribute("stroke", color);
    g.setAttribute("stroke-width", String(strokeWidth));
    const block = strokeWidth * 1.5;
    if (writingMode === "vertical-rl" || writingMode === "vertical-lr")
      for (const { right, top, height } of rects) {
        const el = createSVGElement("path");
        const n = Math.round(height / block / 1.5);
        const inline = height / n;
        const ls = Array.from({ length: n }, (_, i) => `l${i % 2 ? -block : block} ${inline}`).join("");
        el.setAttribute("d", `M${right} ${top}${ls}`);
        g.append(el);
      }
    else
      for (const { left, bottom, width } of rects) {
        const el = createSVGElement("path");
        const n = Math.round(width / block / 1.5);
        const inline = width / n;
        const ls = Array.from({ length: n }, (_, i) => `l${inline} ${i % 2 ? block : -block}`).join("");
        el.setAttribute("d", `M${left} ${bottom}${ls}`);
        g.append(el);
      }
    return g;
  }
  static highlight(rects: Iterable<DOMRect, void, unknown>, options: DrawOptions = {}) {
    const { color = "red" } = options;
    const g = createSVGElement("g");
    g.setAttribute("fill", color);
    g.style.opacity = "var(--overlayer-highlight-opacity, .3)";
    g.style.mixBlendMode = "var(--overlayer-highlight-blend-mode, normal)";
    for (const { left, top, height, width } of rects) {
      const el = createSVGElement("rect");
      el.setAttribute("x", String(left));
      el.setAttribute("y", String(top));
      el.setAttribute("height", String(height));
      el.setAttribute("width", String(width));
      g.append(el);
    }
    return g;
  }
  static outline(rects: Iterable<DOMRect, void, unknown>, options: DrawOptions = {}) {
    const { color = "red", width: strokeWidth = 3, radius = 3 } = options;
    const g = createSVGElement("g");
    g.setAttribute("fill", "none");
    g.setAttribute("stroke", color);
    g.setAttribute("stroke-width", String(strokeWidth));
    for (const { left, top, height, width } of rects) {
      const el = createSVGElement("rect");
      el.setAttribute("x", String(left));
      el.setAttribute("y", String(top));
      el.setAttribute("height", String(height));
      el.setAttribute("width", String(width));
      el.setAttribute("rx", String(radius));
      g.append(el);
    }
    return g;
  }
  // make an exact copy of an image in the overlay
  // one can then apply filters to the entire element, without affecting them;
  // it's a bit silly and probably better to just invert images twice
  // (though the color will be off in that case if you do heu-rotate)
  static copyImage([rect]: Iterable<DOMRect, void, unknown>, options: DrawOptions = {}) {
    const { src = "" } = options;
    if (!rect) throw new Error("Cannot copy an image without its rectangle");
    const image = createSVGElement("image");
    const { left, top, height, width } = rect;
    image.setAttribute("href", src);
    image.setAttribute("x", String(left));
    image.setAttribute("y", String(top));
    image.setAttribute("height", String(height));
    image.setAttribute("width", String(width));
    return image;
  }
}
