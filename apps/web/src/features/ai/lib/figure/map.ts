/**
 * A map of ideas: its subject at the left, branches running right, words and
 * lines only. Where the columns would break words, the subject moves above
 * them; where even that is too narrow, the branches hang below one another.
 */
import type { DrawnFigure, FigureNode } from "@read-aware/core";
import {
  columns,
  lineHeight,
  n,
  narrowest,
  STRONG,
  textMarks,
  wrap,
  type Drawing,
  type FigureItem,
  type Layout,
  type Mark,
  type TextBlock,
} from "./drawing";

type MapFigure = Extract<DrawnFigure, { kind: "map" }>;
type Placed = { node: FigureNode; block: TextBlock; children: Placed[]; height: number };

const ROW_GAP = 12;
const BRANCH_GAP = 20;
/** Between a word and the line that leaves or reaches it. */
const AIR = 7;

const levels = (nodes: readonly FigureNode[], depth = 0, out: FigureNode[][] = []): FigureNode[][] => {
  for (const node of nodes) {
    (out[depth] ??= []).push(node);
    levels(node.children ?? [], depth + 1, out);
  }
  return out;
};

const curve = (ax: number, ay: number, bx: number, by: number): Mark => {
  const middle = (ax + bx) / 2;
  return {
    type: "path",
    d: `M${n(ax)} ${n(ay)}C${n(middle)} ${n(ay)} ${n(middle)} ${n(by)} ${n(bx)} ${n(by)}`,
    stroke: "line",
    width: 1.2,
  };
};

export function layoutMap(figure: MapFigure, layout: Layout): Drawing {
  const byLevel = levels(figure.branches);
  const gap = layout.width >= 480 ? 52 : 30;
  const natural = byLevel.map((nodes) =>
    Math.max(...nodes.map((node) => layout.measure(node.text, layout.size, 400) + 1)),
  );
  const least = byLevel.map((nodes) => Math.max(...nodes.map((node) => narrowest(node.text, layout))));
  const rootNatural = layout.measure(figure.title, layout.size, STRONG) + 1;
  const rootLeast = narrowest(figure.title, layout, layout.size, STRONG);
  // A column narrower than this is a column of nothing but breaks.
  const floor = layout.size * 7;
  const holds = (widths: readonly number[], needs: readonly number[], wants: readonly number[]) =>
    widths.every((width, index) => width >= Math.min(wants[index]!, Math.max(floor, needs[index]!)));

  const beside = columns([rootNatural, ...natural], layout.width - gap * natural.length);
  if (holds(beside, [rootLeast, ...least], [rootNatural, ...natural]))
    return inColumns(figure, layout, beside.slice(1), gap, beside[0]);
  const indent = 20;
  const below = columns(natural, layout.width - indent - gap * (natural.length - 1));
  if (holds(below, least, natural)) return inColumns(figure, layout, below, gap);
  return hanging(figure, layout, indent);
}

function inColumns(
  figure: MapFigure,
  layout: Layout,
  widths: readonly number[],
  gap: number,
  rootWidth?: number,
): Drawing {
  const place = (node: FigureNode, depth: number): Placed => {
    const block = wrap(node.text, widths[depth]!, layout);
    const children = (node.children ?? []).map((child) => place(child, depth + 1));
    return { node, block, children, height: Math.max(block.height, stacked(children)) };
  };
  const stacked = (nodes: readonly Placed[]) =>
    nodes.reduce((sum, node, index) => sum + node.height + (index ? between(nodes[index - 1]!, node) : 0), 0);
  const between = (above: Placed, below: Placed) =>
    above.children.length || below.children.length ? BRANCH_GAP : ROW_GAP;

  const marks: Mark[] = [];
  const items: FigureItem[] = [];
  const root = wrap(figure.title, rootWidth ?? layout.width, layout, layout.size, STRONG);
  const starts = widths.map((_, depth) =>
    widths.slice(0, depth).reduce((x, width) => x + width + gap, rootWidth === undefined ? 20 : rootWidth + gap),
  );
  /** Draws the nodes from `top` down and returns the middle of each. */
  const draw = (nodes: readonly Placed[], depth: number, top: number): number[] => {
    const middles: number[] = [];
    let y = top;
    for (const [index, placed] of nodes.entries()) {
      if (index) y += between(nodes[index - 1]!, placed);
      const inner = stacked(placed.children);
      const childMiddles = draw(placed.children, depth + 1, y + (placed.height - inner) / 2);
      const middle = childMiddles.length ? (childMiddles[0]! + childMiddles.at(-1)!) / 2 : y + placed.height / 2;
      // Beside children of unequal height the middle can leave no room for a long text.
      const half = placed.block.height / 2;
      const at = Math.min(Math.max(middle, y + half), y + placed.height - half);
      const x = starts[depth]!;
      for (const child of childMiddles)
        marks.push(curve(x + placed.block.width + AIR, at, starts[depth + 1]! - AIR, child));
      items.push({
        label: placed.node.text,
        source: placed.node.source,
        box: { x, y: at - half, width: placed.block.width, height: placed.block.height },
        marks: textMarks(placed.block, x, at - half),
      });
      middles.push(at);
      y += placed.height;
    }
    return middles;
  };

  const branches = figure.branches.map((node) => place(node, 0));
  const height = stacked(branches);
  const right = () => Math.max(root.width, ...items.map((item) => item.box.x + item.box.width));
  if (rootWidth === undefined) {
    const top = root.height + ROW_GAP;
    marks.push(...rail(5, root.height + 2, draw(branches, 0, top)));
    marks.push(...textMarks(root, 0, 0));
    return { width: right(), height: top + height, marks, items };
  }
  const tall = Math.max(height, root.height);
  const middles = draw(branches, 0, (tall - height) / 2);
  const middle = Math.min(Math.max((middles[0]! + middles.at(-1)!) / 2, root.height / 2), tall - root.height / 2);
  for (const at of middles) marks.push(curve(root.width + AIR, middle, starts[0]! - AIR, at));
  marks.push(...textMarks(root, 0, middle - root.height / 2));
  return { width: right(), height: tall, marks, items };
}

/** One line down from `top`, turning off to each of the places beside it. */
function rail(x: number, top: number, places: readonly number[]): Mark[] {
  const last = places.at(-1)!;
  return [
    {
      type: "path",
      d: [
        `M${n(x)} ${n(top)}V${n(last - 7)}`,
        ...places.map((at) => `M${n(x)} ${n(at - 7)}Q${n(x)} ${n(at)} ${n(x + 7)} ${n(at)}`),
      ].join(""),
      stroke: "line",
      width: 1.2,
    },
  ];
}

function hanging(figure: MapFigure, layout: Layout, indent: number): Drawing {
  const marks: Mark[] = [];
  const items: FigureItem[] = [];
  const root = wrap(figure.title, layout.width, layout, layout.size, STRONG);
  marks.push(...textMarks(root, 0, 0));
  let y = root.height;
  const draw = (nodes: readonly FigureNode[], depth: number) => {
    if (!nodes.length) return;
    const x = depth * indent;
    const from = y;
    const places = nodes.map((node) => {
      y += depth === 1 ? ROW_GAP : 6;
      const block = wrap(node.text, layout.width - x, layout);
      const place = y + lineHeight(layout.size) / 2;
      items.push({
        label: node.text,
        source: node.source,
        box: { x, y, width: block.width, height: block.height },
        marks: textMarks(block, x, y),
      });
      y += block.height;
      draw(node.children ?? [], depth + 1);
      return place;
    });
    marks.push(...rail(x - indent + 5, from + 2, places));
  };
  draw(figure.branches, 1);
  return {
    width: Math.max(root.width, ...items.map((item) => item.box.x + item.box.width)),
    height: y,
    marks,
    items,
  };
}
