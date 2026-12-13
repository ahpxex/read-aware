/**
 * Geometry for marks drawn over a range's client rects.
 *
 * `Range.getClientRects()` returns a border box for every element the range
 * contains whole, in addition to the boxes of the text inside it. A PDF text
 * layer line is one such element (a pdf.js `<span>`), and so is an `<em>` or
 * `<a>` inside a reflowable sentence: the same stretch of a line then comes
 * back twice, as two boxes a few pixels apart. Anything drawn once per rect —
 * an underline, a translucent wash, a window cut out of a veil — doubles up
 * there unless those boxes are folded together first.
 */

export type Box = { left: number; top: number; width: number; height: number };

/** Two boxes describe the same stretch of a line when their overlap covers at
 *  least this share of the smaller one. An element box and the box of its own
 *  text overlap almost entirely; neighbouring lines whose tall glyph boxes
 *  touch overlap by a sliver and stay apart. */
const SAME_STRETCH_OVERLAP = 0.5;

const overlapArea = (a: Box, b: Box) =>
  Math.max(0, Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left)) *
  Math.max(0, Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top));

const boundingBox = (a: Box, b: Box): Box => {
  const left = Math.min(a.left, b.left),
    top = Math.min(a.top, b.top);
  return {
    left,
    top,
    width: Math.max(a.left + a.width, b.left + b.width) - left,
    height: Math.max(a.top + a.height, b.top + b.height) - top,
  };
};

/**
 * Fold the boxes that describe the same stretch of a line into one box
 * covering them, in the order they first appear. Boxes of different stretches
 * (the next word run, the next line) are left as they are.
 */
export function mergeLineBoxes(boxes: Iterable<Box>): Box[] {
  const merged: Box[] = [];
  for (const box of boxes) {
    let current: Box = { left: box.left, top: box.top, width: box.width, height: box.height };
    // A merged box can grow to reach boxes it did not overlap before, so keep
    // folding until it settles.
    for (let index = 0; index < merged.length; ) {
      const other = merged[index];
      const smaller = Math.min(current.width * current.height, other.width * other.height);
      if (smaller > 0 && overlapArea(current, other) >= smaller * SAME_STRETCH_OVERLAP) {
        current = boundingBox(current, other);
        merged.splice(index, 1);
        index = 0;
      } else index++;
    }
    merged.push(current);
  }
  return merged;
}

/**
 * The union of `boxes` as boxes that do not overlap one another: the area is
 * cut into bands at every top and bottom edge, and within each band the boxes
 * crossing it are joined along the horizontal axis. Consecutive bands with the
 * same spans are joined back up. Pieces may share an edge but never area, so
 * cutting each one as a window out of a filled path leaves every point inside
 * the union open exactly once.
 */
export function disjointUnion(boxes: readonly Box[]): Box[] {
  const solid = boxes.filter((box) => box.width > 0 && box.height > 0);
  const edges = [...new Set(solid.flatMap((box) => [box.top, box.top + box.height]))].sort((a, b) => a - b);
  const pieces: Box[] = [];
  let open: Box[] = [];
  for (let band = 0; band < edges.length - 1; band++) {
    const top = edges[band],
      bottom = edges[band + 1];
    const spans = solid
      .filter((box) => box.top <= top && box.top + box.height >= bottom)
      .map((box) => [box.left, box.left + box.width] as const)
      .sort((a, b) => a[0] - b[0]);
    const joined: Array<[number, number]> = [];
    for (const [start, end] of spans) {
      const last = joined.at(-1);
      if (last && start <= last[1]) last[1] = Math.max(last[1], end);
      else joined.push([start, end]);
    }
    const next: Box[] = [];
    for (const [start, end] of joined) {
      const continued = open.find((piece) => piece.left === start && piece.left + piece.width === end);
      if (continued) {
        continued.height = bottom - continued.top;
        next.push(continued);
      } else {
        const piece = { left: start, top, width: end - start, height: bottom - top };
        pieces.push(piece);
        next.push(piece);
      }
    }
    open = next;
  }
  return pieces;
}
