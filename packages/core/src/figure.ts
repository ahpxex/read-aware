/**
 * A figure inside a companion's reply: structured data the host draws, never a
 * picture or a drawing language. What the reader sees (layout, type, colors,
 * the way back into the book) belongs to the host; the model says only what is
 * in it.
 *
 * `figureText` is the same figure in words. It travels with the saved message,
 * where a version of the app from before figures shows it instead, and it is
 * what copying a reply, the conversation's record and the model's own history
 * read.
 */
import type { BookImageRef } from "./book-images";
import type { ReadingLocation } from "./reading-session";

/** Where in a book an item of a figure is said. */
export type FigureSource = {
  bookId: string;
  /** Zero-based extracted chapter, not a printed number. */
  chapterIndex: number;
  chapterTitle?: string;
  /** How the paragraph opens, in the book's own words: finds it again whatever its address has become. */
  quote?: string;
};
type Sourced = { source?: FigureSource };

export type FigureNode = Sourced & { text: string; children?: FigureNode[] };
export type FigureEvent = Sourced & { when: string; text: string; detail?: string };
export type FigurePerson = Sourced & { text: string; main?: boolean };
/** Between two items, by their place in the figure's list. */
export type FigureLink = Sourced & { from: number; to: number; label?: string };
export type FigureStep = Sourced & { text: string; detail?: string };
export type FigureBar = Sourced & { text: string; value: number };
export type FigurePoint = Sourced & { when: string; value: number };
export type FigureLine = { name?: string; points: FigurePoint[] };
export const FIGURE_CURVE_SHAPES = [
  "rising",
  "falling",
  "flat",
  "vertical",
  "accelerating",
  "levelling",
  "decaying",
  "s-curve",
  "hump",
  "valley",
] as const;
export type FigureCurveShape = (typeof FIGURE_CURVE_SHAPES)[number];
export type FigureCurve = Sourced & {
  text: string;
  shape: FigureCurveShape;
  /** The curve after it moved, beside the one it moved from. */
  shift?: "left" | "right" | "up" | "down";
};
export type FigureCell = Sourced & { text: string; x: "low" | "high"; y: "low" | "high" };
export type FigureScale = { name?: string; low: string; high: string };

export type Figure = { title: string } & (
  | { kind: "map"; branches: FigureNode[] }
  | { kind: "timeline"; events: FigureEvent[] }
  | { kind: "relations"; people: FigurePerson[]; links: FigureLink[] }
  | { kind: "flow"; steps: FigureStep[]; links: FigureLink[] }
  | { kind: "bars"; unit?: string; bars: FigureBar[] }
  | { kind: "trend"; unit?: string; lines: FigureLine[] }
  | { kind: "curves"; x: string; y: string; curves: FigureCurve[]; crossings: FigureLink[] }
  | { kind: "matrix"; x: FigureScale; y: FigureScale; cells: FigureCell[] }
  | { kind: "picture"; image: BookImageRef; place?: string; location?: ReadingLocation }
);
export type FigureKind = Figure["kind"];
/** The kinds the host draws from data; `picture` shows an illustration the book already has. */
export const DRAWN_FIGURE_KINDS = [
  "map",
  "timeline",
  "relations",
  "flow",
  "bars",
  "trend",
  "curves",
  "matrix",
] as const satisfies readonly FigureKind[];
export type DrawnFigureKind = (typeof DRAWN_FIGURE_KINDS)[number];
export type DrawnFigure = Extract<Figure, { kind: DrawnFigureKind }>;
export type PictureFigure = Extract<Figure, { kind: "picture" }>;

const PREFIX_UNIT = /^\p{Sc}/u;
const TIGHT_UNIT = /^[%‰°]/u;
/** A value as the figure writes it: `$1,200`, `47%`, `3 hours`. `number` formats for the reader's language. */
export function figureValue(value: number, unit?: string, number: (value: number) => string = String): string {
  const text = number(value);
  if (!unit) return text;
  if (PREFIX_UNIT.test(unit)) return value < 0 ? `-${unit}${number(-value)}` : `${unit}${text}`;
  return TIGHT_UNIT.test(unit) ? `${text}${unit}` : `${text} ${unit}`;
}

const cell = (text: string) => text.replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ");
function table(head: readonly string[], rows: readonly (readonly string[])[]): string {
  const line = (row: readonly string[]) => `| ${row.map(cell).join(" | ")} |`;
  return [line(head), `|${" --- |".repeat(head.length)}`, ...rows.map(line)].join("\n");
}
const outline = (nodes: readonly FigureNode[], depth = 0): string[] =>
  nodes.flatMap((node) => [`${"  ".repeat(depth)}- ${node.text}`, ...outline(node.children ?? [], depth + 1)]);
const withDetail = (text: string, detail?: string) => (detail ? `${text} (${detail})` : text);

function figureBody(figure: Figure): string {
  switch (figure.kind) {
    case "map":
      return outline(figure.branches).join("\n");
    case "timeline":
      return figure.events.map((event) => `- ${event.when}: ${withDetail(event.text, event.detail)}`).join("\n");
    case "relations":
      return figure.links
        .map((link) => {
          const pair = `${figure.people[link.from]!.text} – ${figure.people[link.to]!.text}`;
          return link.label ? `- ${pair}: ${link.label}` : `- ${pair}`;
        })
        .join("\n");
    case "flow":
      return figure.steps
        .map((step, index) => {
          const next = figure.links
            .filter((link) => link.from === index)
            .map((link) => `→ ${figure.steps[link.to]!.text}${link.label ? ` (${link.label})` : ""}`);
          return `- ${[withDetail(step.text, step.detail), ...next].join(" ")}`;
        })
        .join("\n");
    case "bars":
      return figure.bars.map((bar) => `- ${bar.text}: ${figureValue(bar.value, figure.unit)}`).join("\n");
    case "trend": {
      const when = [...new Set(figure.lines.flatMap((line) => line.points.map((point) => point.when)))];
      return table(
        ["", ...figure.lines.map((line) => line.name ?? figure.unit ?? "")],
        when.map((at) => [
          at,
          ...figure.lines.map((line) => {
            const point = line.points.find((entry) => entry.when === at);
            return point ? figureValue(point.value, figure.unit) : "";
          }),
        ]),
      );
    }
    case "curves":
      return [
        `- ${figure.x} × ${figure.y}`,
        ...figure.curves.map((curve) => `- ${curve.text}`),
        ...figure.crossings.map(
          (at) => `- ${figure.curves[at.from]!.text} × ${figure.curves[at.to]!.text}${at.label ? `: ${at.label}` : ""}`,
        ),
      ].join("\n");
    case "matrix":
      return figure.cells.map((entry) => `- ${figure.x[entry.x]} × ${figure.y[entry.y]}: ${entry.text}`).join("\n");
    case "picture":
      return figure.place ?? "";
  }
}

/** The figure in words, as Markdown. */
export function figureText(figure: Figure): string {
  return [`**${figure.title}**`, figureBody(figure)].filter(Boolean).join("\n\n");
}
