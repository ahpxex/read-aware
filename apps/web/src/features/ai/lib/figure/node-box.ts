/** The boxed name both networks are made of: who is related to whom, and what leads to what. */
import type { FigureLink, FigureSource } from "@read-aware/core";
import { noteSize, textMarks, wrap, type Box, type FigureItem, type Ink, type Layout, type TextBlock } from "./drawing";

export const PAD_X = 12;
const PAD_Y = 6;

export type NodeText = { text: string; detail?: string; source?: FigureSource; main?: boolean };
export type NodeBox = { node: NodeText; text: TextBlock; detail?: TextBlock; width: number; height: number };

/** A node as wide as its text, up to `max`. */
export function nodeBox(node: NodeText, max: number, layout: Layout): NodeBox {
  const inner = max - PAD_X * 2;
  const text = wrap(node.text, inner, layout);
  const detail = node.detail ? wrap(node.detail, inner, layout, noteSize(layout)) : undefined;
  return {
    node,
    text,
    ...(detail ? { detail } : {}),
    width: Math.max(text.width, detail?.width ?? 0) + PAD_X * 2,
    height: text.height + (detail ? detail.height + 1 : 0) + PAD_Y * 2,
  };
}

/** The node drawn around a middle; the main one is filled with ink. */
export function nodeItem(box: NodeBox, x: number, y: number): FigureItem {
  const { node } = box;
  const area: Box = { x: x - box.width / 2, y: y - box.height / 2, width: box.width, height: box.height };
  const ink: Ink = node.main ? "inverse" : "fg";
  return {
    label: node.detail ? `${node.text}, ${node.detail}` : node.text,
    source: node.source,
    box: area,
    marks: [
      {
        type: "rect",
        ...area,
        radius: 6,
        fill: node.main ? "fg" : "surface",
        ...(node.main ? {} : { stroke: "hairline" as const }),
      },
      ...textMarks(box.text, x, area.y + PAD_Y, ink, "middle"),
      ...(box.detail
        ? textMarks(box.detail, x, area.y + PAD_Y + box.text.height + 1, node.main ? "inverse" : "muted", "middle")
        : []),
    ],
  };
}

/** A link's word on its line, which stops for it (`gaps`). */
export function labelItem(
  block: TextBlock,
  x: number,
  y: number,
  link: Pick<FigureLink, "label" | "source">,
  ends: readonly [NodeText, NodeText],
): FigureItem {
  const area: Box = {
    x: x - block.width / 2 - 4,
    y: y - block.height / 2,
    width: block.width + 8,
    height: block.height,
  };
  return {
    label: `${ends[0].text} – ${ends[1].text}: ${link.label}`,
    source: link.source,
    box: area,
    marks: textMarks(block, x, area.y, "subtle", "middle"),
  };
}
