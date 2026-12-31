/** The figures that are rows down the page: a timeline, and numbers compared as bars. */
import { figureValue, type DrawnFigure } from "@read-aware/core";
import {
  line,
  lineHeight,
  noteSize,
  STRONG,
  textMarks,
  wrap,
  type Drawing,
  type FigureItem,
  type Layout,
  type Mark,
} from "./drawing";

/** When on the left, what happened on the right, and what is said about it under that. */
export function layoutTimeline(figure: Extract<DrawnFigure, { kind: "timeline" }>, layout: Layout): Drawing {
  const small = noteSize(layout);
  const gap = 16;
  const widest = Math.max(...figure.events.map((event) => layout.measure(event.when, small, 400) + 1));
  const whenWidth = Math.min(widest, layout.width * 0.32);
  const x = whenWidth + gap;
  const items: FigureItem[] = [];
  let y = 0;
  for (const event of figure.events) {
    if (y) y += 14;
    const when = wrap(event.when, whenWidth, layout, small);
    const text = wrap(event.text, layout.width - x, layout, layout.size, STRONG);
    const detail = event.detail ? wrap(event.detail, layout.width - x, layout, small) : undefined;
    const height = Math.max(when.height, text.height + (detail ? 2 + detail.height : 0));
    // Two sizes on one line stand on one baseline.
    const drop = (lineHeight(layout.size) - lineHeight(small)) / 2 + (layout.size - small) * 0.35;
    items.push({
      label: [event.when, event.text, event.detail].filter(Boolean).join(", "),
      source: event.source,
      box: { x: 0, y, width: layout.width, height },
      marks: [
        ...textMarks(when, 0, y + drop, "subtle"),
        ...textMarks(text, x, y),
        ...(detail ? textMarks(detail, x, y + text.height + 2, "muted") : []),
      ],
    });
    y += height;
  }
  return { width: layout.width, height: y, marks: [], items };
}

/** One bar a row under its name, the value at its end; a value below zero runs left from the zero line. */
export function layoutBars(figure: Extract<DrawnFigure, { kind: "bars" }>, layout: Layout): Drawing {
  const small = noteSize(layout);
  const values = figure.bars.map((bar) => figureValue(bar.value, figure.unit, layout.number));
  const valueWidth = Math.max(...values.map((value) => layout.measure(value, small, 400))) + 10;
  const low = Math.min(0, ...figure.bars.map((bar) => bar.value));
  const high = Math.max(0, ...figure.bars.map((bar) => bar.value));
  const room = layout.width - valueWidth * (low < 0 && high > 0 ? 2 : 1);
  const scale = high > low ? room / (high - low) : 0;
  const zero = (low < 0 ? valueWidth : 0) - low * scale;
  const items: FigureItem[] = [];
  let y = 0;
  for (const [index, bar] of figure.bars.entries()) {
    if (y) y += 12;
    const name = wrap(bar.text, layout.width, layout);
    const middle = y + name.height + 3 + lineHeight(small) / 2;
    const length = Math.max(Math.abs(bar.value) * scale, bar.value ? 2 : 0);
    const value = wrap(values[index]!, valueWidth * 2, layout, small);
    const marks: Mark[] = [
      ...textMarks(name, 0, y),
      {
        type: "rect",
        x: bar.value < 0 ? zero - length : zero,
        y: middle - 4,
        width: length,
        height: 8,
        radius: 2,
        fill: "fg",
      },
      ...textMarks(
        value,
        bar.value < 0 ? zero - length - 10 : zero + length + 10,
        middle - value.height / 2,
        "muted",
        bar.value < 0 ? "end" : "start",
      ),
    ];
    const height = name.height + 3 + lineHeight(small);
    items.push({
      label: `${bar.text}, ${values[index]}`,
      source: bar.source,
      box: { x: 0, y, width: layout.width, height },
      marks,
    });
    y += height;
  }
  return {
    width: layout.width,
    height: y,
    marks: low < 0 && high > 0 ? [line(zero, 0, zero, y, "hairline", 1)] : [],
    items,
  };
}
