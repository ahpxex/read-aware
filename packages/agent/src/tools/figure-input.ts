/**
 * What the model says is in a figure, checked and turned into the figure the
 * host draws. One flat shape serves every kind (a tree is an outline with
 * depths, a link names its ends by their text), as models fill a flat list more
 * reliably than nested ones. Refusals say what to change, for the model to act
 * on; nothing is cut silently.
 */
import {
  FIGURE_CURVE_SHAPES,
  type DrawnFigure,
  type DrawnFigureKind,
  type FigureCurveShape,
  type FigureLine,
  type FigureLink,
  type FigureNode,
  type FigureScale,
  type FigureSource,
} from "@read-aware/core";
import { stripEmoji } from "../runtime/emoji";

export interface FigureItemInput {
  text?: string;
  detail?: string;
  depth?: number;
  when?: string;
  value?: number;
  line?: string;
  main?: boolean;
  shape?: string;
  shift?: string;
  x?: string;
  y?: string;
  bookId?: string;
  chapterIndex?: number;
  paragraph?: number;
}
export interface FigureLinkInput {
  from?: string;
  to?: string;
  label?: string;
  chapterIndex?: number;
  paragraph?: number;
}
export interface FigureInput {
  kind: DrawnFigureKind;
  title: string;
  items: FigureItemInput[];
  links?: FigureLinkInput[];
  unit?: string;
  x?: Partial<FigureScale>;
  y?: Partial<FigureScale>;
  bookId?: string;
}

/** How many items each kind takes: fewer say it better in words, more cannot be read. */
export const FIGURE_ITEMS: Record<DrawnFigureKind, { min: number; max: number }> = {
  map: { min: 3, max: 30 },
  timeline: { min: 3, max: 20 },
  relations: { min: 3, max: 9 },
  flow: { min: 3, max: 10 },
  bars: { min: 2, max: 12 },
  trend: { min: 3, max: 120 },
  curves: { min: 1, max: 4 },
  matrix: { min: 2, max: 12 },
};
export const MAX_FIGURE_LINKS = 14;
const MAX_LINES = 4;
/** How long each text may be, in letters; a Chinese, Japanese or Korean character takes the room of two. */
export const FIGURE_TEXT = { title: 60, text: 44, event: 64, detail: 90, name: 34, link: 28 } as const;

const refuse = (message: string): never => {
  throw new Error(message);
};

const oneLine = (value: unknown) =>
  stripEmoji(typeof value === "string" ? value : "")
    .replace(/\s+/g, " ")
    .trim();
const WIDE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uff60]/gu;
const room = (text: string) => text.length + (text.match(WIDE)?.length ?? 0);

/** One line of text as it is drawn. */
function words(value: unknown, what: string): string {
  return oneLine(value) || refuse(`${what} is missing.`);
}
const optionalWords = (value: unknown) => oneLine(value) || undefined;

/** Every text too long to be a label is named at once: refused one by one, each would cost the model another try. */
function refuseSentences(input: FigureInput): void {
  const named = input.kind === "relations" || input.kind === "curves";
  const ends = named ? FIGURE_TEXT.name : FIGURE_TEXT.text;
  const long: string[] = [];
  const check = (value: unknown, max: number) => {
    const text = oneLine(value);
    if (room(text) > max && long.length < 12) long.push(`"${text}" (${max})`);
  };
  check(input.title, FIGURE_TEXT.title);
  for (const item of input.items ?? []) {
    check(item.text, input.kind === "timeline" ? FIGURE_TEXT.event : ends);
    check(item.detail, FIGURE_TEXT.detail);
    check(item.when, FIGURE_TEXT.link);
    check(item.line, FIGURE_TEXT.name);
  }
  for (const link of input.links ?? []) check(link.label, FIGURE_TEXT.link);
  for (const axis of [input.x, input.y])
    for (const value of [axis?.name, axis?.low, axis?.high]) check(value, FIGURE_TEXT.name);
  check(input.unit, FIGURE_TEXT.link);
  if (long.length)
    refuse(
      `Too long for a label; shorten each to the letters allowed (a Chinese character counts as two) and say the rest in words: ${long.join("; ")}.`,
    );
}
const amount = (value: unknown, what: string): number =>
  typeof value === "number" && Number.isFinite(value) ? value : refuse(`${what} needs a number in value.`);

const sourced = (source: FigureSource | undefined) => (source ? { source } : {});

/** An outline in reading order becomes a tree; a depth that skips a level hangs under the nearest item above it. */
function tree(items: readonly { depth: number; node: FigureNode }[]): FigureNode[] {
  const roots: FigureNode[] = [];
  const path: { depth: number; node: FigureNode }[] = [];
  for (const item of items) {
    while (path.length && path[path.length - 1]!.depth >= item.depth) path.pop();
    const parent = path[path.length - 1]?.node;
    if (parent) (parent.children ??= []).push(item.node);
    else roots.push(item.node);
    path.push(item);
  }
  return roots;
}

/** Links between items named by their text; two links of one pair become one with both labels. */
function links(
  input: readonly FigureLinkInput[],
  names: readonly string[],
  directed: boolean,
  source: (at: FigureLinkInput) => FigureSource | undefined,
): FigureLink[] {
  if (input.length > MAX_FIGURE_LINKS)
    refuse(`At most ${MAX_FIGURE_LINKS} links can be read in one figure; keep the ones that matter.`);
  const fold = (name: string) => name.normalize("NFKC").toLocaleLowerCase();
  const at = (value: unknown, end: string) => {
    const name = words(value, `A link's ${end}`);
    const index = names.findIndex((entry) => fold(entry) === fold(name));
    return index >= 0 ? index : refuse(`The link end "${name}" is not the text of any item: ${names.join(", ")}.`);
  };
  const out: FigureLink[] = [];
  for (const link of input) {
    const from = at(link.from, "from");
    const to = at(link.to, "to");
    if (from === to) refuse(`"${names[from]}" is linked to itself.`);
    const label = optionalWords(link.label);
    const same = out.find(
      (entry) => (entry.from === from && entry.to === to) || (!directed && entry.from === to && entry.to === from),
    );
    if (same) {
      if (label && !same.label?.includes(label)) {
        const both = same.label ? `${same.label} / ${label}` : label;
        if (room(both) > FIGURE_TEXT.link)
          refuse(
            `"${names[from]}" and "${names[to]}" share one line: give it one label of ${FIGURE_TEXT.link} letters.`,
          );
        same.label = both;
      }
      same.source ??= source(link);
    } else out.push({ from, to, ...(label ? { label } : {}), ...sourced(source(link)) });
  }
  return out;
}

function scale(value: Partial<FigureScale> | undefined, axis: string): FigureScale {
  const name = optionalWords(value?.name);
  return {
    ...(name ? { name } : {}),
    low: words(value?.low, `${axis}.low`),
    high: words(value?.high, `${axis}.high`),
  };
}

function distinct(names: readonly string[]): void {
  const twice = names.find((name, index) => names.indexOf(name) !== index);
  if (twice) refuse(`Two items are called "${twice}"; each needs its own text.`);
}

/** Steps the links leave apart from the first one: a flow drawn with a gap in it reads as two that have nothing to do with each other. */
function apartFromFirst(names: readonly string[], joined: readonly FigureLink[]): string[] {
  const reached = new Set([0]);
  // Every pass that finds nothing new ends it, so at most one pass per step.
  for (let before = 0; before !== reached.size; ) {
    before = reached.size;
    for (const { from, to } of joined) if (reached.has(from) || reached.has(to)) reached.add(from).add(to);
  }
  return names.filter((_, index) => !reached.has(index));
}

/** `source` turns an item's coordinates into a place in the book, refusing one the reader has not reached. */
export function figureFromInput(
  input: FigureInput,
  source: (at: Pick<FigureItemInput, "bookId" | "chapterIndex" | "paragraph">) => FigureSource | undefined,
): DrawnFigure {
  const { kind } = input;
  const title = words(input.title, "title");
  const items = input.items ?? [];
  const limits = FIGURE_ITEMS[kind];
  if (items.length < limits.min)
    refuse(
      `A ${kind} of ${items.length} says no more than a sentence does: it needs ${limits.min} items. Write it instead.`,
    );
  if (items.length > limits.max)
    refuse(
      `${items.length} items cannot be read in one ${kind}; at most ${limits.max}. Keep the ones that answer the question.`,
    );
  refuseSentences(input);
  const text = (item: FigureItemInput) => words(item.text, "An item's text");
  const detail = (item: FigureItemInput) => {
    const value = optionalWords(item.detail);
    return value ? { detail: value } : {};
  };
  const unit = optionalWords(input.unit);
  switch (kind) {
    case "map":
      return {
        kind,
        title,
        branches: tree(
          items.map((item) => ({
            depth: Math.min(3, Math.max(1, Math.round(item.depth ?? 1))),
            node: { text: text(item), ...sourced(source(item)) },
          })),
        ),
      };
    case "timeline":
      return {
        kind,
        title,
        events: items.map((item) => ({
          when: words(item.when, `The when of "${item.text}"`),
          text: text(item),
          ...detail(item),
          ...sourced(source(item)),
        })),
      };
    case "relations": {
      const people = items.map((item) => ({
        text: text(item),
        ...(item.main ? { main: true } : {}),
        ...sourced(source(item)),
      }));
      const names = people.map((person) => person.text);
      distinct(names);
      const joined = links(input.links ?? [], names, false, source);
      const alone = names.filter((_, index) => !joined.some((link) => link.from === index || link.to === index));
      if (alone.length) refuse(`Nothing links ${alone.join(", ")} to the others. Link them or leave them out.`);
      return { kind, title, people, links: joined };
    }
    case "flow": {
      const steps = items.map((item) => ({ text: text(item), ...detail(item), ...sourced(source(item)) }));
      const names = steps.map((step) => step.text);
      distinct(names);
      const given = links(input.links ?? [], names, true, source);
      const apart = given.length ? apartFromFirst(names, given) : [];
      if (apart.length)
        refuse(
          `No line joins "${names[0]}" to ${apart.map((name) => `"${name}"`).join(", ")}. Give every link, also those between steps that simply follow one another.`,
        );
      return {
        kind,
        title,
        steps,
        // Steps listed without links follow one another.
        links: given.length ? given : steps.slice(1).map((_, index) => ({ from: index, to: index + 1 })),
      };
    }
    case "bars":
      return {
        kind,
        title,
        ...(unit ? { unit } : {}),
        bars: items.map((item) => ({
          text: text(item),
          value: amount(item.value, `"${item.text}"`),
          ...sourced(source(item)),
        })),
      };
    case "trend": {
      const lines: FigureLine[] = [];
      for (const item of items) {
        const name = optionalWords(item.line);
        let line = lines.find((entry) => entry.name === name);
        if (!line) lines.push((line = { ...(name ? { name } : {}), points: [] }));
        const when = words(item.when, "A point's when");
        line.points.push({ when, value: amount(item.value, `The point at ${when}`), ...sourced(source(item)) });
      }
      if (lines.length > MAX_LINES) refuse(`At most ${MAX_LINES} lines can be told apart in one figure.`);
      if (lines.length > 1 && lines.some((line) => !line.name))
        refuse("With several lines, every point names its line.");
      const short = lines.find((line) => line.points.length < 2);
      if (short) refuse(`The line ${short.name ? `"${short.name}" ` : ""}has one point; a trend needs at least two.`);
      return { kind, title, ...(unit ? { unit } : {}), lines };
    }
    case "curves": {
      const curves = items.map((item) => {
        const shape = item.shape as FigureCurveShape;
        if (!FIGURE_CURVE_SHAPES.includes(shape))
          refuse(`"${item.text}" needs a shape: ${FIGURE_CURVE_SHAPES.join(", ")}.`);
        const shift = (["left", "right", "up", "down"] as const).find((entry) => entry === item.shift);
        return { text: text(item), shape, ...(shift ? { shift } : {}), ...sourced(source(item)) };
      });
      const names = curves.map((curve) => curve.text);
      distinct(names);
      return {
        kind,
        title,
        x: words(input.x?.name, "x.name"),
        y: words(input.y?.name, "y.name"),
        curves,
        crossings: links(input.links ?? [], names, false, source),
      };
    }
    case "matrix": {
      const side = (value: unknown, axis: string, of: string | undefined) =>
        value === "low" || value === "high" ? value : refuse(`"${of}" needs ${axis}: low or high.`);
      return {
        kind,
        title,
        x: scale(input.x, "x"),
        y: scale(input.y, "y"),
        cells: items.map((item) => ({
          text: text(item),
          x: side(item.x, "x", item.text),
          y: side(item.y, "y", item.text),
          ...sourced(source(item)),
        })),
      };
    }
  }
}
