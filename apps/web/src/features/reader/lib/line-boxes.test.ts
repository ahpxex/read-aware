import { describe, expect, test } from "bun:test";
import { type Box, disjointUnion, mergeLineBoxes } from "./line-boxes";

const box = (left: number, top: number, width: number, height: number): Box => ({ left, top, width, height });

/** How many of `boxes` cover the point — a window cut once per box. */
const coverage = (boxes: readonly Box[], x: number, y: number) =>
  boxes.filter((b) => b.left <= x && x < b.left + b.width && b.top <= y && y < b.top + b.height).length;

// Measured in the dev app on a PDF page (pdf.js text layer) for a sentence
// running over three lines: the middle line is a span the range holds whole,
// so its border box and its text's box both come back.
const PDF_SENTENCE = [
  box(410.6, 310.1, 581.5, 34),
  box(178.6, 367.2, 813.5, 29),
  box(178.6, 364.7, 813.5, 34),
  box(178.6, 419.3, 319.6, 34),
];

describe("mergeLineBoxes", () => {
  test("folds an element's box and its text's box into one box per line", () => {
    expect(mergeLineBoxes(PDF_SENTENCE)).toEqual([
      box(410.6, 310.1, 581.5, 34),
      box(178.6, 364.7, 813.5, 34),
      box(178.6, 419.3, 319.6, 34),
    ]);
  });

  test("keeps neighbouring lines apart even when their glyph boxes touch", () => {
    const lines = [box(0, 0, 300, 30), box(0, 28, 300, 30)];
    expect(mergeLineBoxes(lines)).toEqual(lines);
  });

  test("keeps the runs of one line apart when they only meet at an edge", () => {
    const runs = [box(0, 0, 100, 20), box(100, 0, 80, 20)];
    expect(mergeLineBoxes(runs)).toEqual(runs);
  });

  test("folds every box of a stretch, whatever order they come in", () => {
    // Two text pieces apart from each other, then the element box holding both.
    expect(mergeLineBoxes([box(0, 0, 10, 20), box(150, 1, 50, 18), box(0, 0, 200, 20)])).toEqual([box(0, 0, 200, 20)]);
  });
});

describe("disjointUnion", () => {
  test("covers each point of overlapping boxes exactly once", () => {
    const pieces = disjointUnion(PDF_SENTENCE);
    for (const [x, y] of [
      [500, 380], // inside both middle-line boxes
      [500, 366], // only the taller text box
      [200, 430], // last line
      [420, 320], // first line
    ])
      expect(coverage(pieces, x, y)).toBe(1);
    expect(coverage(pieces, 300, 320)).toBe(0); // before the sentence starts
    expect(coverage(pieces, 600, 430)).toBe(0); // after it ends
  });

  test("covers the same area as the boxes it was given", () => {
    const boxes = [box(0, 0, 100, 20), box(50, 10, 100, 20), box(0, 18, 30, 10)];
    const pieces = disjointUnion(boxes);
    for (let x = 0.5; x < 160; x += 5)
      for (let y = 0.5; y < 40; y += 3) expect(coverage(pieces, x, y)).toBe(coverage(boxes, x, y) ? 1 : 0);
  });

  test("leaves separate boxes whole", () => {
    expect(disjointUnion([box(0, 0, 100, 20), box(0, 30, 60, 20)])).toEqual([box(0, 0, 100, 20), box(0, 30, 60, 20)]);
  });

  test("joins consecutive bands with the same span back into one piece", () => {
    expect(disjointUnion([box(0, 0, 100, 20), box(0, 10, 100, 20)])).toEqual([box(0, 0, 100, 30)]);
  });

  test("ignores empty boxes", () => {
    expect(disjointUnion([box(0, 0, 0, 20), box(5, 5, 10, 0)])).toEqual([]);
  });
});
