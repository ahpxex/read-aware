/**
 * The figures with axes: numbers over time, curves that explain a relation
 * without any numbers, and things placed between two pairs of opposites.
 * Lines are told apart by how they are drawn and named where they end; nothing
 * is told apart by color, and there is no legend to look up.
 */
import { figureValue, type DrawnFigure, type FigureCurve, type FigureCurveShape } from "@read-aware/core";
import {
  apart,
  line,
  lineHeight,
  n,
  noteSize,
  overlap,
  textMarks,
  wrap,
  type Box,
  type Drawing,
  type FigureItem,
  type Ink,
  type Layout,
  type Mark,
  type TextBlock,
} from "./drawing";

type Stroke = { stroke: Ink; width: number; dash?: readonly [number, number] };
const STROKES: readonly Stroke[] = [
  { stroke: "fg", width: 1.8 },
  { stroke: "subtle", width: 1.8 },
  { stroke: "fg", width: 1.6, dash: [5, 4] },
  { stroke: "subtle", width: 1.6, dash: [1.5, 3.5] },
];
const strokeOf = (index: number) => STROKES[index % STROKES.length]!;

/** Three or four round numbers that hold the values between them. */
export function ticks(low: number, high: number): number[] {
  if (low === high) return ticks(low - (Math.abs(low) || 1) / 2, high + (Math.abs(high) || 1) / 2);
  const raw = (high - low) / 3;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((factor) => factor * power).find((value) => value >= raw * 0.999)!;
  const first = Math.floor(low / step + 1e-9);
  const last = Math.ceil(high / step - 1e-9);
  // Multiplied out, not added up: 0.1 + 0.2 is not a label.
  return Array.from({ length: last - first + 1 }, (_, index) => Number(((first + index) * step).toPrecision(12)));
}

export function layoutTrend(figure: Extract<DrawnFigure, { kind: "trend" }>, layout: Layout): Drawing {
  const small = noteSize(layout);
  const { lines } = figure;
  const written = (value: number) => figureValue(value, figure.unit, layout.number);
  const when: string[] = [];
  // Points of several lines share the axis: a moment only one line has goes after the one before it there.
  for (const entry of lines) {
    let after = -1;
    for (const point of entry.points) {
      const known = when.indexOf(point.when);
      if (known < 0) when.splice(after + 1, 0, point.when);
      after = known < 0 ? after + 1 : known;
    }
  }
  // Years stand as far apart as they are; other moments one step each.
  const numbers = when.map((at) => (/^\s*-?\d{1,4}\s*年?\s*$/.test(at) ? Number.parseInt(at, 10) : Number.NaN));
  const scaled = numbers.every((value, index) => value > (index ? numbers[index - 1]! : -Infinity));
  const position = (index: number) =>
    scaled ? (numbers[index]! - numbers[0]!) / (numbers.at(-1)! - numbers[0]! || 1) : index / (when.length - 1 || 1);

  const values = lines.flatMap((entry) => entry.points.map((point) => point.value));
  const least = Math.min(...values);
  const most = Math.max(...values);
  // From zero unless the values are all far from it.
  const steps = ticks(least > 0 && least < most * 0.5 ? 0 : least, most);
  const bottom = steps[0]!;
  const top = steps.at(-1)!;
  const tickWidth = Math.max(...steps.map((value) => layout.measure(written(value), small, 400)));
  const left = tickWidth + 10;

  const ends = lines.map((entry) => {
    const last = written(entry.points.at(-1)!.value);
    const name = entry.name;
    return wrap(name ? `${name} ${last}` : last, Math.max(64, layout.width * 0.26), layout, small);
  });
  const right = Math.max(...ends.map((end) => end.width)) + 10;
  const plotWidth = layout.width - left - right;
  const plotHeight = Math.round(Math.min(220, Math.max(140, plotWidth * 0.5)));
  const head = lineHeight(small) / 2;
  const x = (index: number) => left + position(index) * plotWidth;
  const y = (value: number) => head + (1 - (value - bottom) / (top - bottom)) * plotHeight;

  const marks: Mark[] = [];
  for (const value of steps) {
    marks.push(line(left, y(value), left + plotWidth, y(value), value === 0 ? "line" : "hairline", 1));
    const label = wrap(written(value), Infinity, layout, small);
    marks.push(...textMarks(label, tickWidth, y(value) - label.height / 2, "subtle", "end"));
  }
  // The first and last moments, and as many between them as stand apart.
  const under = head + plotHeight + 6;
  const names = when.map((at) => wrap(at, Math.max(56, plotWidth / 2 - 8), layout, small));
  const span = (index: number) => {
    const half = names[index]!.width / 2;
    const middle = Math.min(Math.max(x(index), half), layout.width - half);
    return [middle - half, middle + half] as const;
  };
  const shown = [0];
  const lastIndex = when.length - 1;
  for (let index = 1; index < lastIndex; index++)
    if (span(index)[0] > span(shown.at(-1)!)[1] + 14 && span(index)[1] < span(lastIndex)[0] - 14) shown.push(index);
  if (lastIndex > 0) shown.push(lastIndex);
  for (const index of shown) marks.push(...textMarks(names[index]!, span(index)[0], under, "subtle"));

  const items: FigureItem[] = [];
  const endAt = apart(
    lines.map((entry) => y(entry.points.at(-1)!.value)),
    ends.map((end) => end.height),
    { low: 0, high: head * 2 + plotHeight },
  );
  for (const [index, entry] of lines.entries()) {
    const stroke = strokeOf(index);
    const points = entry.points.map((point) => ({ point, x: x(when.indexOf(point.when)), y: y(point.value) }));
    marks.push({
      type: "path",
      d: points.map((at, order) => `${order ? "L" : "M"}${n(at.x)} ${n(at.y)}`).join(""),
      ...stroke,
    });
    marks.push(...textMarks(ends[index]!, points.at(-1)!.x + 10, endAt[index]! - ends[index]!.height / 2, "fg"));
    // Few points are each a mark of their own; many read as the line alone, its end marked.
    const dots = points.length * lines.length <= 24;
    for (const [order, at] of points.entries()) {
      const reach = Math.min(14, Math.max(4, plotWidth / when.length / 2));
      items.push({
        label: [entry.name, at.point.when, written(at.point.value)].filter(Boolean).join(", "),
        source: at.point.source,
        box: { x: at.x - reach, y: at.y - 12, width: reach * 2, height: 24 },
        marks:
          dots || order === points.length - 1
            ? [{ type: "circle", x: at.x, y: at.y, radius: order === points.length - 1 ? 3 : 2.2, fill: stroke.stroke }]
            : [],
      });
    }
  }
  const tall = Math.max(...shown.map((index) => names[index]!.height));
  return { width: layout.width, height: under + tall, marks, items };
}

const SHAPES: Record<Exclude<FigureCurveShape, "vertical">, (x: number) => number> = {
  rising: (x) => 0.12 + 0.76 * x,
  falling: (x) => 0.88 - 0.76 * x,
  flat: () => 0.5,
  accelerating: (x) => 0.1 + 0.8 * x ** 2.6,
  levelling: (x) => 0.1 + 0.8 * (1 - (1 - x) ** 2.6),
  decaying: (x) => 0.1 + 0.8 * (1 - x) ** 2.6,
  "s-curve": (x) => 0.1 + 0.8 / (1 + Math.exp(-11 * (x - 0.5))),
  hump: (x) => 0.12 + 0.74 * (1 - (2 * x - 1) ** 2),
  valley: (x) => 0.14 + 0.74 * (2 * x - 1) ** 2,
};
const SHIFT = 0.2;
const SAMPLES = 96;
type Point = { x: number; y: number };

/** The curve as points of the unit square, y up; what a shift moves out of the square is not drawn. */
function curvePoints(curve: FigureCurve): Point[] {
  const dx = curve.shift === "right" ? SHIFT : curve.shift === "left" ? -SHIFT : 0;
  const dy = curve.shift === "up" ? SHIFT : curve.shift === "down" ? -SHIFT : 0;
  if (curve.shape === "vertical") {
    const x = 0.5 + dx;
    return [
      { x, y: 0.03 },
      { x, y: 0.95 },
    ];
  }
  const shape = SHAPES[curve.shape];
  return Array.from({ length: SAMPLES + 1 }, (_, index) => ({ at: 0.05 + (index / SAMPLES) * 0.9 }))
    .map(({ at }) => ({ x: at + dx, y: shape(at) + dy }))
    .filter((point) => point.x >= 0.02 && point.x <= 0.98 && point.y >= 0.02 && point.y <= 0.98);
}

function meeting(a: readonly Point[], b: readonly Point[]): Point | undefined {
  for (let i = 1; i < a.length; i++)
    for (let j = 1; j < b.length; j++) {
      const [p, q, r, s] = [a[i - 1]!, a[i]!, b[j - 1]!, b[j]!];
      const across = (q.x - p.x) * (s.y - r.y) - (q.y - p.y) * (s.x - r.x);
      if (Math.abs(across) < 1e-12) continue;
      const t = ((r.x - p.x) * (s.y - r.y) - (r.y - p.y) * (s.x - r.x)) / across;
      const u = ((r.x - p.x) * (q.y - p.y) - (r.y - p.y) * (q.x - p.x)) / across;
      if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return { x: p.x + t * (q.x - p.x), y: p.y + t * (q.y - p.y) };
    }
  return undefined;
}

export function layoutCurves(figure: Extract<DrawnFigure, { kind: "curves" }>, layout: Layout): Drawing {
  const small = noteSize(layout);
  const { curves } = figure;
  const yName = wrap(figure.y, layout.width * 0.6, layout, small);
  const xName = wrap(figure.x, layout.width * 0.6, layout, small);
  const names = curves.map((curve) => wrap(curve.text, Math.max(64, layout.width * 0.24), layout, small));
  const right = Math.max(...names.map((name) => name.width)) + 8;
  const side = Math.min(320, layout.width - right);
  const tall = Math.round(side * 0.72);
  const top = yName.height + 6;
  const place = (point: Point) => ({ x: 1 + point.x * (side - 1), y: top + (1 - point.y) * tall });
  const paths = curves.map(curvePoints);

  const marks: Mark[] = [
    { type: "path", d: `M1 ${n(top - 2)}V${n(top + tall)}H${n(side)}`, stroke: "line", width: 1.2 },
    ...textMarks(yName, 0, 0, "subtle"),
    ...textMarks(xName, side, top + tall + 5, "subtle", "end"),
  ];
  const items: FigureItem[] = [];
  const taken: Box[] = [];
  const gaps: Box[] = [];
  const drawn = paths.flatMap((path) => path.map(place));
  const guides: Point[] = [];
  /** The first of the places offered that covers least of what is already there. */
  const free = (block: TextBlock, offers: readonly (Point & { from: "start" | "middle" | "end" })[]) => {
    return offers
      .map((offer, order) => {
        const x = offer.x - (offer.from === "middle" ? block.width / 2 : offer.from === "end" ? block.width : 0);
        const box = { x, y: offer.y - block.height / 2, width: block.width, height: block.height };
        const outside = Math.max(0, -x) + Math.max(0, x + block.width - layout.width) + Math.max(0, -box.y);
        const over = (at: Point) =>
          at.x > box.x - 2 && at.x < box.x + box.width + 2 && at.y > box.y && at.y < box.y + box.height;
        // A word may stand on a guide, which stops for it; on a curve only when there is nowhere else.
        const covered = drawn.filter(over).length * 6 + guides.filter(over).length;
        const words = taken.reduce((sum, other) => sum + overlap(box, other), 0);
        return { box, cost: outside * 50 + covered + words * 2 + order };
      })
      .reduce((best, entry) => (entry.cost < best.cost ? entry : best)).box;
  };

  const moved = new Set(curves.filter((curve) => curve.shift).map((curve) => curve.shape));
  let drawnBefore = 0;
  for (const [index, curve] of curves.entries()) {
    const points = paths[index]!.map(place);
    // A curve that moved is the one meant; the one it moved away from steps back.
    const stroke = curve.shift
      ? STROKES[0]!
      : moved.has(curve.shape)
        ? { stroke: "line" as const, width: 1.6 }
        : strokeOf(drawnBefore++);
    marks.push({
      type: "path",
      d: points.map((at, order) => `${order ? "L" : "M"}${n(at.x)} ${n(at.y)}`).join(""),
      ...stroke,
    });
  }
  for (const link of figure.crossings) {
    const at = meeting(paths[link.from]!, paths[link.to]!);
    if (!at) continue;
    const point = place(at);
    marks.push(
      line(1, point.y, point.x, point.y, "line", 1, [3, 3]),
      line(point.x, point.y, point.x, top + tall, "line", 1, [3, 3]),
    );
    for (let step = 0; step <= 20; step++)
      guides.push(
        { x: (point.x * step) / 20, y: point.y },
        { x: point.x, y: point.y + ((top + tall - point.y) * step) / 20 },
      );
    const block = link.label ? wrap(link.label, layout.width * 0.4, layout, small) : undefined;
    const dot: Mark = { type: "circle", x: point.x, y: point.y, radius: 3.5, fill: "fg" };
    const away = (block?.height ?? 0) / 2 + 7;
    const box = block
      ? free(block, [
          { x: point.x + 10, y: point.y, from: "start" },
          { x: point.x, y: point.y - away, from: "middle" },
          { x: point.x, y: point.y + away, from: "middle" },
          { x: point.x - 10, y: point.y - away, from: "end" },
          { x: point.x + 10, y: point.y - away, from: "start" },
          { x: point.x - 10, y: point.y, from: "end" },
          { x: point.x - 10, y: point.y + away, from: "end" },
          { x: point.x + 10, y: point.y + away, from: "start" },
          { x: point.x, y: point.y - away * 2, from: "middle" },
          { x: point.x, y: point.y + away * 2.4, from: "middle" },
          { x: point.x, y: point.y + away * 4, from: "middle" },
        ])
      : { x: point.x - 6, y: point.y - 6, width: 12, height: 12 };
    taken.push(box);
    if (block) gaps.push({ x: box.x - 2, y: box.y, width: box.width + 4, height: box.height });
    items.push({
      label: link.label ?? `${curves[link.from]!.text} × ${curves[link.to]!.text}`,
      source: link.source,
      box,
      marks: block ? [dot, ...textMarks(block, box.x, box.y)] : [dot],
    });
  }
  for (const [index, curve] of curves.entries()) {
    // The only curve, of the very thing the axis names, is named already.
    if (curves.length === 1 && curve.text === figure.y && !curve.source) continue;
    const points = paths[index]!.map(place);
    const block = names[index]!;
    const end = points.at(-1)!;
    const start = points[0]!;
    const above = end.y - block.height / 2 - 3;
    const box = free(
      block,
      curve.shape === "vertical"
        ? [
            { x: end.x + 7, y: end.y + block.height / 2, from: "start" },
            { x: end.x - 7, y: end.y + block.height / 2, from: "end" },
          ]
        : [
            { x: end.x + 7, y: end.y, from: "start" },
            { x: end.x, y: above, from: "end" },
            { x: start.x + 6, y: start.y - block.height / 2 - 4, from: "start" },
            { x: end.x + 7, y: end.y + block.height / 2, from: "start" },
            { x: end.x + 7, y: end.y - block.height / 2, from: "start" },
          ],
    );
    taken.push(box);
    items.push({ label: curve.text, source: curve.source, box, marks: textMarks(block, box.x, box.y) });
  }
  return {
    width: Math.max(side, ...items.map((item) => item.box.x + item.box.width)),
    height: top + tall + 5 + xName.height,
    marks,
    ...(gaps.length ? { gaps } : {}),
    items,
  };
}

export function layoutMatrix(figure: Extract<DrawnFigure, { kind: "matrix" }>, layout: Layout): Drawing {
  const small = noteSize(layout);
  const width = Math.min(layout.width, 560);
  const half = width / 2;
  const pad = 14;
  const named = (scale: typeof figure.x, end: "low" | "high") =>
    scale.name && !scale[end].includes(scale.name) ? `${scale.name} · ${scale[end]}` : scale[end];
  const yHigh = wrap(named(figure.y, "high"), width, layout, small);
  const yLow = wrap(named(figure.y, "low"), width, layout, small);
  const xLow = wrap(named(figure.x, "low"), half - pad, layout, small);
  const xHigh = wrap(named(figure.x, "high"), half - pad, layout, small);
  const cellsOf = (x: "low" | "high", y: "low" | "high") =>
    figure.cells
      .filter((cell) => cell.x === x && cell.y === y)
      .map((cell) => ({ cell, block: wrap(cell.text, half - pad * 2, layout) }));
  const tall = (cells: ReturnType<typeof cellsOf>) =>
    cells.reduce((sum, entry, index) => sum + entry.block.height + (index ? 8 : 0), 0);
  // The ends of the horizontal axis stand on it, inside the upper quarters.
  const ends = Math.max(xLow.height, xHigh.height) + 4;
  const quarter = (y: "low" | "high") =>
    Math.max(56, Math.max(tall(cellsOf("low", y)), tall(cellsOf("high", y))) + pad * 2);
  const top = yHigh.height + 4;
  const upper = quarter("high") + ends;
  const lower = quarter("low");
  const axis = top + upper;
  const items: FigureItem[] = [];
  for (const y of ["high", "low"] as const)
    for (const x of ["low", "high"] as const) {
      const cells = cellsOf(x, y);
      const space = y === "high" ? upper - ends : lower;
      let at = (y === "high" ? top : axis) + (space - tall(cells)) / 2;
      const middle = x === "low" ? half / 2 : half * 1.5;
      for (const { cell, block } of cells) {
        items.push({
          label: `${figure.x[x]}, ${figure.y[y]}: ${cell.text}`,
          source: cell.source,
          box: { x: middle - block.width / 2, y: at, width: block.width, height: block.height },
          marks: textMarks(block, middle, at, "fg", "middle"),
        });
        at += block.height + 8;
      }
    }
  return {
    width,
    height: axis + lower + 4 + yLow.height,
    marks: [
      line(half, top, half, axis + lower),
      line(0, axis, width, axis),
      ...textMarks(yHigh, half, 0, "subtle", "middle"),
      ...textMarks(yLow, half, axis + lower + 4, "subtle", "middle"),
      ...textMarks(xLow, 0, axis - 3 - xLow.height, "subtle"),
      ...textMarks(xHigh, width, axis - 3 - xHigh.height, "subtle", "end"),
    ],
    items,
  };
}
