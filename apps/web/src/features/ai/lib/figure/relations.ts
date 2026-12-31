/**
 * People and what they are to one another: names in rows, a line for each
 * relation with its word on it. Rows are staggered, so a line between two rows
 * passes between names and not through them, and the names are then exchanged
 * until few lines cross. Everything is decided by the figure itself: the same
 * figure is always drawn the same way.
 */
import type { DrawnFigure } from "@read-aware/core";
import {
  around,
  line,
  narrowest,
  noteSize,
  overlap,
  wrap,
  type Box,
  type Drawing,
  type FigureItem,
  type Layout,
  type Mark,
} from "./drawing";
import { labelItem, nodeBox, nodeItem, PAD_X, type NodeBox } from "./node-box";

type RelationsFigure = Extract<DrawnFigure, { kind: "relations" }>;
type Point = { x: number; y: number };
/** Two names in one row come no nearer than this. */
const NEAR = 5;
const STARTS = 14;
/** Where along its line a word may stand, the middle first. */
const SLIDES = [0.5, 0.45, 0.55, 0.4, 0.6, 0.35, 0.65, 0.3, 0.7, 0.25, 0.75];

const boxAt = (box: NodeBox, at: Point): Box => ({
  x: at.x - box.width / 2,
  y: at.y - box.height / 2,
  width: box.width,
  height: box.height,
});

/** Which side of the line a-b the point is on; its size is twice the triangle's area. */
const side = (a: Point, b: Point, p: Point) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
const cross = (a: Point, b: Point, c: Point, d: Point) =>
  side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;

/** Whether the segment touches the box. */
function touches(a: Point, b: Point, box: Box): boolean {
  let from = 0;
  let to = 1;
  for (const [start, delta, low, high] of [
    [a.x, b.x - a.x, box.x, box.x + box.width],
    [a.y, b.y - a.y, box.y, box.y + box.height],
  ] as const) {
    if (delta === 0) {
      if (start < low || start > high) return false;
      continue;
    }
    const first = (low - start) / delta;
    const second = (high - start) / delta;
    from = Math.max(from, Math.min(first, second));
    to = Math.min(to, Math.max(first, second));
  }
  return from < to;
}

/** Rows of `across` and one fewer places in turn. */
function places(count: number, across: number, width: number, rowHeight: number): Point[] {
  const out: Point[] = [];
  const step = width / across;
  for (let row = 0; out.length < count; row++) {
    const cells = row % 2 ? across - 1 : across;
    const first = (width - (cells - 1) * step) / 2;
    for (let cell = 0; cell < cells; cell++) out.push({ x: first + cell * step, y: row * rowHeight });
  }
  return out;
}

type Arranged = { drawing: Drawing; covered: number };

/**
 * The names stood `across` to a row, `loose` times as many rows apart as their
 * words need. `covered` counts what the reader would have to guess: a word
 * over a name, over another word, or on a line it does not belong to.
 */
function arrange(figure: RelationsFigure, layout: Layout, across: number, loose: number): Arranged {
  const { people, links } = figure;
  const small = noteSize(layout) - 1;
  const boxes = people.map((person) => nodeBox(person, layout.width / across - NEAR, layout));
  const labels = links.map((link) =>
    link.label ? wrap(link.label, Math.max(72, layout.width * 0.24), layout, small) : undefined,
  );
  const tallest = Math.max(...boxes.map((box) => box.height));
  const rowHeight = tallest + (30 + Math.max(14, ...labels.map((label) => label?.height ?? 0))) * loose;
  const spots = places(Math.ceil(people.length * 1.35) + 1, across, layout.width, rowHeight);
  const centre = { x: layout.width / 2, y: (spots.at(-1)!.y * people.length) / spots.length / 2 };

  /** How hard an arrangement is to read; `at[i]` is the place of person i. */
  const cost = (at: readonly number[]): number => {
    let sum = 0;
    const points = at.slice(0, people.length).map((place) => spots[place]!);
    const areas = points.map((point, index) => boxAt(boxes[index]!, point));
    const words: Box[] = [];
    for (const [index, link] of links.entries()) {
      const a = points[link.from]!;
      const b = points[link.to]!;
      sum += Math.hypot(a.x - b.x, a.y - b.y) / 40;
      for (const [person, area] of areas.entries())
        if (person !== link.from && person !== link.to && touches(a, b, area)) sum += 60;
      const label = labels[index];
      const word = label && {
        x: (a.x + b.x - label.width) / 2 - 4,
        y: (a.y + b.y - label.height) / 2,
        width: label.width + 8,
        height: label.height,
      };
      for (const [place, other] of links.entries()) {
        if (place === index) continue;
        if (word && touches(points[other.from]!, points[other.to]!, word)) sum += 12;
        if (place < index || [other.from, other.to].some((end) => end === link.from || end === link.to)) continue;
        if (cross(a, b, points[other.from]!, points[other.to]!)) sum += 25;
      }
      if (word) {
        // Two names side by side leave their word only the gap between them; it cannot slide out of the way.
        for (const area of areas) if (overlap(word, area, 2)) sum += a.y === b.y ? 200 : 30;
        for (const other of words) if (overlap(word, other, 2)) sum += 20;
        words.push(word);
      }
    }
    for (const [index, person] of people.entries()) {
      const point = points[index]!;
      if (person.main) sum += Math.hypot(point.x - centre.x, point.y - centre.y) / 6;
      sum += point.y / rowHeight;
    }
    return sum;
  };

  const settle = (start: number[]): { at: number[]; cost: number } => {
    let at = start;
    let best = cost(at);
    for (let pass = 0; pass < 12; pass++) {
      let better = false;
      for (let a = 0; a < people.length; a++)
        for (let b = a + 1; b < at.length; b++) {
          const next = [...at];
          [next[a], next[b]] = [next[b]!, next[a]!];
          const value = cost(next);
          if (value < best - 1e-6) {
            at = next;
            best = value;
            better = true;
          }
        }
      if (!better) break;
    }
    return { at, cost: best };
  };
  // Exchanging two names at a time stops at the first arrangement no exchange
  // improves, so it sets out from several. They are drawn by a fixed rule, not
  // by chance: the figure must not change each time it is shown.
  let seed = 7;
  const next = (below: number) => {
    seed = (seed * 48271) % 2147483647;
    return seed % below;
  };
  const shuffled = (order: readonly number[]) => {
    const out = [...order];
    for (let index = out.length - 1; index > 0; index--) {
      const other = next(index + 1);
      [out[index], out[other]] = [out[other]!, out[index]!];
    }
    return out;
  };
  const every = spots.map((_, index) => index);
  let settled = settle(every);
  for (let start = 1; start < STARTS; start++) {
    const other = settle(shuffled(every));
    if (other.cost < settled.cost) settled = other;
  }
  const { at } = settled;

  // Rows nobody stands in close up.
  const rows = [...new Set(at.slice(0, people.length).map((place) => spots[place]!.y))].sort((a, b) => a - b);
  const points = people.map((_, index) => {
    const spot = spots[at[index]!]!;
    return { x: spot.x, y: rows.indexOf(spot.y) * rowHeight };
  });
  const areas = points.map((point, index) => boxAt(boxes[index]!, point));

  // Each word slides along its line to where it covers nothing.
  const placed: FigureItem[] = [];
  const lines: Mark[] = [];
  let covered = 0;
  for (const [index, link] of links.entries()) {
    const a = points[link.from]!;
    const b = points[link.to]!;
    lines.push(line(a.x, a.y, b.x, b.y));
    covered += areas.filter((area, person) => person !== link.from && person !== link.to && touches(a, b, area)).length;
    const block = labels[index];
    if (!block) continue;
    const others = links
      .filter((_, other) => other !== index)
      .map((other) => [points[other.from]!, points[other.to]!] as const);
    const candidates = SLIDES.map((share) => {
      const label = labelItem(block, a.x + (b.x - a.x) * share, a.y + (b.y - a.y) * share, link, [
        people[link.from]!,
        people[link.to]!,
      ]);
      const names = areas.filter((area) => overlap(label.box, area, 1) > 0).length;
      const words = placed.filter((other) => overlap(label.box, other.box, 1) > 0).length;
      const crossed = others.filter(([from, to]) => touches(from, to, label.box)).length;
      return { label, covers: names * 10 + words * 6 + crossed };
    });
    const best = candidates.reduce((least, entry) => (entry.covers < least.covers ? entry : least));
    covered += best.covers;
    placed.push(best.label);
  }

  const names = boxes.map((box, index) => nodeItem(box, points[index]!.x, points[index]!.y));
  return {
    covered,
    drawing: framed(
      { width: 0, height: 0, marks: lines, gaps: placed.map((label) => label.box), items: [...placed, ...names] },
      [...areas, ...placed.map((label) => label.box)],
      layout.width,
    ),
  };
}

export function layoutRelations(figure: RelationsFigure, layout: Layout): Drawing {
  const { people } = figure;
  // As many side by side as leave every name's words whole.
  const least = Math.max(...people.map((person) => narrowest(person.text, layout))) + PAD_X * 2 + NEAR;
  const wanted = layout.width >= 480 && people.length > 5 ? 4 : people.length > 3 || layout.width >= 480 ? 3 : 2;
  const across = Math.max(2, Math.min(wanted, Math.floor(layout.width / least)));
  // The first that hides nothing; more room, then fewer to a row, only when words would be covered.
  let best: Arranged | undefined;
  for (const [count, loose] of [
    [across, 1],
    [across, 1.4],
    [across - 1, 1],
    [across - 1, 1.4],
  ] as const) {
    if (count < 2) continue;
    const arranged = arrange(figure, layout, count, loose);
    if (!best || arranged.covered < best.covered) best = arranged;
    if (best.covered === 0) break;
  }
  return best!.drawing;
}

/** The drawing moved so that its content starts at the top and stands in the middle of the width. */
export function framed(drawing: Drawing, content: readonly Box[], width: number): Drawing {
  const box = around(content);
  // Half a line's width beyond the shapes, so an outline at the edge is whole.
  const dx = Math.max(0, (width - box.width) / 2) - box.x + 0.5;
  const dy = 1 - box.y;
  const move = (mark: Mark): Mark =>
    mark.type === "path" ? { ...mark, d: movePath(mark.d, dx, dy) } : { ...mark, x: mark.x + dx, y: mark.y + dy };
  const moved = (area: Box): Box => ({ ...area, x: area.x + dx, y: area.y + dy });
  return {
    width: Math.max(width, box.width + 1),
    height: box.height + 2,
    marks: drawing.marks.map(move),
    ...(drawing.gaps ? { gaps: drawing.gaps.map(moved) } : {}),
    items: drawing.items.map((item) => ({
      ...item,
      box: moved(item.box),
      marks: item.marks.map(move),
    })),
  };
}

/** Moves a path of absolute commands; V and H take one coordinate, the others pairs. */
function movePath(d: string, dx: number, dy: number): string {
  return d.replace(/([MLCQVHZ])([^MLCQVHZ]*)/g, (_, command: string, body: string) => {
    const numbers = body.trim()
      ? body
          .trim()
          .split(/[\s,]+/)
          .map(Number)
      : [];
    const moved = numbers.map((value, index) => {
      const vertical = command === "V" || (command !== "H" && index % 2 === 1);
      return Math.round((value + (vertical ? dy : dx)) * 10) / 10;
    });
    return command + moved.join(" ");
  });
}
