/**
 * What leads to what, from the top down. Steps stand in layers by how many
 * others come before them; a link that skips layers keeps a lane of its own
 * through them, and one that leads back up runs along the right edge.
 */
import type { DrawnFigure, FigureLink } from "@read-aware/core";
import { apart, n, noteSize, wrap, type Box, type Drawing, type FigureItem, type Layout, type Mark } from "./drawing";
import { labelItem, nodeBox, nodeItem, type NodeBox } from "./node-box";
import { framed } from "./relations";

type FlowFigure = Extract<DrawnFigure, { kind: "flow" }>;
/** A step, or the lane of a link passing a layer it does not stop in. */
type Cell = { step?: number; box?: NodeBox; width: number; x: number };

const GAP = 14;
const LANE = 10;
const LEAST_STEP = 92;
const RAIL = 16;

/** The links that close a circle, found by walking the steps in the order given. */
function backLinks(count: number, links: readonly FigureLink[]): Set<FigureLink> {
  const back = new Set<FigureLink>();
  const state = Array.from({ length: count }, () => 0);
  const walk = (at: number) => {
    state[at] = 1;
    for (const link of links) {
      if (link.from !== at) continue;
      if (state[link.to] === 1) back.add(link);
      else if (!state[link.to]) walk(link.to);
    }
    state[at] = 2;
  };
  for (let index = 0; index < count; index++) if (!state[index]) walk(index);
  return back;
}

function layersOf(count: number, links: readonly FigureLink[], most: number): number[] {
  const layer = Array.from({ length: count }, () => 0);
  // At most one pass per step: the links that are left close no circle.
  for (let pass = 0; pass < count; pass++)
    for (const link of links) layer[link.to] = Math.max(layer[link.to]!, layer[link.from]! + 1);
  // What nothing leads to stands just above what it leads to, not at the top of a long line down.
  for (let step = 0; step < count; step++) {
    if (links.some((link) => link.to === step)) continue;
    const next = links.flatMap((link) => (link.from === step ? [layer[link.to]!] : []));
    if (next.length) layer[step] = Math.max(0, Math.min(...next) - 1);
  }
  // A layer with more steps than fit side by side continues in one of its own.
  for (let at = 0; at <= Math.max(...layer); at++) {
    const inside = layer.flatMap((value, step) => (value === at ? [step] : []));
    if (inside.length <= most) continue;
    const kept = new Set(inside.slice(0, most));
    for (let step = 0; step < count; step++)
      if (layer[step]! > at || (layer[step] === at && !kept.has(step))) layer[step]!++;
  }
  return layer;
}

export function layoutFlow(figure: FlowFigure, layout: Layout): Drawing {
  const { steps } = figure;
  const small = noteSize(layout) - 1;
  const back = backLinks(steps.length, figure.links);
  const forward = figure.links.filter((link) => !back.has(link));
  const labels = new Map(
    figure.links.flatMap((link) =>
      link.label
        ? [[link, wrap(link.label, back.has(link) ? 72 : Math.max(72, layout.width * 0.3), layout, small)] as const]
        : [],
    ),
  );
  // A word on a link back stands beside the steps, never over them.
  const beside = (link: FigureLink) => Math.max(RAIL, (labels.get(link)?.width ?? 0) / 2 + 10);
  const rail = back.size ? Math.max(...[...back].map((link) => beside(link) * 2)) + (back.size - 1) * 8 - RAIL + 1 : 0;
  const room = layout.width - rail;
  const layer = layersOf(steps.length, forward, Math.max(1, Math.floor((room + GAP) / (LEAST_STEP + GAP))));
  const depth = Math.max(...layer) + 1;

  const cells: Cell[][] = Array.from({ length: depth }, () => []);
  const cellOf: Cell[] = steps.map((_, step) => {
    const cell: Cell = { step, width: 0, x: 0 };
    cells[layer[step]!]!.push(cell);
    return cell;
  });
  /** The cells each forward link goes through, its two steps included. */
  const routes = forward.map((link) => {
    const route = [cellOf[link.from]!];
    for (let at = layer[link.from]! + 1; at < layer[link.to]!; at++) {
      const lane: Cell = { width: LANE, x: 0 };
      cells[at]!.push(lane);
      route.push(lane);
    }
    return [...route, cellOf[link.to]!];
  });

  const widest = layout.width >= 480 ? 280 : 240;
  for (const row of cells) {
    const inRow = row.filter((cell) => cell.step !== undefined);
    const lanes = row.length - inRow.length;
    const share = (room - lanes * LANE - (row.length - 1) * GAP) / inRow.length;
    for (const cell of inRow) {
      cell.box = nodeBox(steps[cell.step!]!, Math.min(widest, share), layout);
      cell.width = cell.box.width;
    }
  }
  const neighbours = (cell: Cell, up: boolean) =>
    routes.flatMap((route) => {
      const at = route.indexOf(cell);
      const next = at < 0 ? undefined : route[at + (up ? -1 : 1)];
      return next ? [next.x] : [];
    });
  const place = (row: Cell[], wanted: (cell: Cell) => number, ordered: boolean) => {
    const at = row.map(wanted);
    if (!ordered) {
      const order = new Map(row.map((cell, index) => [cell, at[index]!]));
      row.sort((a, b) => order.get(a)! - order.get(b)!);
      at.sort((a, b) => a - b);
    }
    const widths = row.map((cell) => cell.width);
    for (const [index, x] of apart(at, widths, { low: 0, high: room, gap: GAP, ordered: true }).entries())
      row[index]!.x = x;
  };
  for (const row of cells) place(row, (cell) => ((row.indexOf(cell) + 1) * room) / (row.length + 1), true);
  // First the order that crosses least, then, keeping it, each step under what leads to it.
  for (let sweep = 0; sweep < 14; sweep++) {
    const up = sweep % 2 === 0;
    for (const row of up ? cells : cells.toReversed())
      place(
        row,
        (cell) => {
          const near = sweep < 6 ? neighbours(cell, up) : [...neighbours(cell, true), ...neighbours(cell, false)];
          return near.length ? near.reduce((sum, x) => sum + x, 0) / near.length : cell.x;
        },
        sweep >= 6,
      );
  }

  const tops: number[] = [];
  const heights: number[] = [];
  let y = 0;
  for (let at = 0; at < depth; at++) {
    tops.push(y);
    heights.push(Math.max(...cells[at]!.map((cell) => cell.box?.height ?? 0)));
    const tallest = Math.max(
      0,
      ...forward.flatMap((link, index) =>
        layer[link.to]! - 1 === at || (layer[link.from] === at && routes[index]!.length === 2)
          ? [labels.get(link)?.height ?? 0]
          : [],
      ),
    );
    y += heights[at]! + (tallest ? tallest + 26 : 28);
  }

  const items: FigureItem[] = [];
  const boxes: Box[] = [];
  const areaOf = new Map<number, Box>();
  for (const [at, row] of cells.entries())
    for (const cell of row) {
      if (cell.step === undefined) continue;
      const item = nodeItem(cell.box!, cell.x, tops[at]! + heights[at]! / 2);
      items.push(item);
      boxes.push(item.box);
      areaOf.set(cell.step, item.box);
    }
  items.sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);

  const marks: Mark[] = [];
  const words: FigureItem[] = [];
  const word = (link: FigureLink, x: number, y: number) => {
    const block = labels.get(link);
    if (block) words.push(labelItem(block, x, y, link, [steps[link.from]!, steps[link.to]!]));
  };
  const stroke = (d: string): Mark => ({ type: "path", d, stroke: "line", width: 1.2 });
  const arrow = (x: number, tip: number, to: "down" | "left" | "right"): Mark => {
    const back = to === "right" ? -6 : 6;
    return {
      type: "path",
      d:
        to === "down"
          ? `M${n(x)} ${n(tip)}L${n(x - 3.5)} ${n(tip - 6)}L${n(x + 3.5)} ${n(tip - 6)}Z`
          : `M${n(x)} ${n(tip)}L${n(x + back)} ${n(tip - 3.5)}L${n(x + back)} ${n(tip + 3.5)}Z`,
      fill: "subtle",
      width: 0,
    };
  };
  /** Where on a step's edge its links leave or arrive: side by side, in the order of what they lead to. */
  const port = (step: number, link: FigureLink, leaving: boolean) => {
    const own = forward
      .filter((entry) => (leaving ? entry.from : entry.to) === step)
      .map((entry) => {
        const route = routes[forward.indexOf(entry)]!;
        return { entry, x: route[leaving ? 1 : route.length - 2]!.x };
      })
      .sort((a, b) => a.x - b.x);
    const area = areaOf.get(step)!;
    const spacing = Math.min(18, (area.width - 16) / own.length);
    const at = own.findIndex((entry) => entry.entry === link);
    return area.x + area.width / 2 + (at - (own.length - 1) / 2) * spacing;
  };
  for (const [index, link] of forward.entries()) {
    const route = routes[index]!;
    const from = areaOf.get(link.from)!;
    const to = areaOf.get(link.to)!;
    let x = port(link.from, link, true);
    let top = from.y + from.height;
    let d = `M${n(x)} ${n(top)}`;
    for (const [step, cell] of route.slice(1).entries()) {
      const at = layer[link.from]! + step + 1;
      const last = cell.step !== undefined;
      const nextX = last ? port(link.to, link, false) : cell.x;
      const nextTop = last ? to.y - 6 : tops[at]!;
      const middle = (top + nextTop) / 2;
      d += `C${n(x)} ${n(middle)} ${n(nextX)} ${n(middle)} ${n(nextX)} ${n(nextTop)}`;
      if (last) word(link, (x + nextX) / 2, middle);
      x = nextX;
      top = nextTop;
      if (!last) {
        top += heights[at]!;
        d += `L${n(x)} ${n(top)}`;
      }
    }
    marks.push(stroke(d), arrow(x, to.y - 1, "down"));
  }
  // A link back runs up beside the figure. A step with others between it and
  // that side is left from below and reached from above, through the room
  // between the rows.
  const outermost = (step: number, right: boolean) => {
    const inRow = cells[layer[step]!]!.filter((cell) => cell.step !== undefined);
    return (right ? inRow.at(-1) : inRow[0])!.step === step;
  };
  const edges = {
    left: Math.min(...boxes.map((box) => box.x)),
    right: Math.max(...boxes.map((box) => box.x + box.width)),
  };
  const used = { left: 0, right: 0 };
  for (const link of back) {
    const reach = (right: boolean) => Number(outermost(link.from, right)) + Number(outermost(link.to, right));
    const side = reach(false) > reach(true) ? "left" : "right";
    const out = side === "right" ? 1 : -1;
    const x = edges[side] + out * (beside(link) + used[side]++ * 8);
    const from = areaOf.get(link.from)!;
    const to = areaOf.get(link.to)!;
    const edgeOf = (box: Box) => (out > 0 ? box.x + box.width : box.x);
    const straightOut = outermost(link.from, out > 0);
    const straightIn = outermost(link.to, out > 0);
    const start = straightOut ? from.y + from.height / 2 : tops[layer[link.from]!]! + heights[layer[link.from]!]! + 9;
    const end = straightIn ? to.y + to.height / 2 : tops[layer[link.to]!]! - 14;
    const below = from.x + from.width / 2 + (out * from.width) / 4;
    const above = to.x + to.width / 2 + (out * to.width) / 4;
    const turn = 6 * out;
    marks.push(
      stroke(
        (straightOut
          ? `M${n(edgeOf(from))} ${n(start)}`
          : `M${n(below)} ${n(from.y + from.height)}L${n(below)} ${n(start - 5)}Q${n(below)} ${n(start)} ${n(below + turn)} ${n(start)}`) +
          `L${n(x - turn)} ${n(start)}Q${n(x)} ${n(start)} ${n(x)} ${n(start - 6)}` +
          `L${n(x)} ${n(end + 6)}Q${n(x)} ${n(end)} ${n(x - turn)} ${n(end)}` +
          (straightIn
            ? `L${n(edgeOf(to) + turn)} ${n(end)}`
            : `L${n(above + turn)} ${n(end)}Q${n(above)} ${n(end)} ${n(above)} ${n(end + 5)}L${n(above)} ${n(to.y - 6)}`),
      ),
      straightIn ? arrow(edgeOf(to) + out, end, side === "right" ? "left" : "right") : arrow(above, to.y - 1, "down"),
    );
    boxes.push({ x, y: Math.min(end, start), width: 1, height: Math.abs(start - end) });
    word(link, x, (start + end) / 2);
  }
  return framed(
    { width: 0, height: 0, marks, gaps: words.map((entry) => entry.box), items: [...words, ...items] },
    [...boxes, ...words.map((word) => word.box)],
    layout.width,
  );
}
