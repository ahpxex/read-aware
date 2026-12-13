/** Geometry for the reader's marks. Ranges are measured with the engine's
 *  `rangeContentRects` (foliate-js/src/range-rects.ts). */

export type Box = { left: number; top: number; width: number; height: number };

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
