/**
 * What a figure is once laid out: shapes and lines of text at fixed places, in
 * the interface's inks. The page draws it as SVG and the enlarged and copied
 * picture on a canvas, both from this one description, so they cannot differ.
 *
 * Measuring text is handed in: a browser measures with the reader's own font,
 * a test with a fixed rule.
 */
import type { FigureSource } from "@read-aware/core";

/** The interface's own tokens; a figure has no color of its own. */
export type Ink = "fg" | "muted" | "subtle" | "inverse" | "line" | "hairline" | "surface";

export type Mark =
  | {
      type: "text";
      x: number;
      /** The baseline. */
      y: number;
      text: string;
      size: number;
      weight: number;
      ink: Ink;
      anchor: "start" | "middle" | "end";
    }
  | { type: "path"; d: string; stroke?: Ink; fill?: Ink; width: number; dash?: readonly [number, number] }
  | { type: "rect"; x: number; y: number; width: number; height: number; radius: number; fill?: Ink; stroke?: Ink }
  | { type: "circle"; x: number; y: number; radius: number; fill: Ink };

export type Box = { x: number; y: number; width: number; height: number };

/** One thing the figure names: what is drawn for it, and the area that answers a press. */
export type FigureItem = {
  /** The item in words. */
  label: string;
  source?: FigureSource;
  box: Box;
  marks: Mark[];
};

export type Drawing = {
  width: number;
  height: number;
  /** Everything that belongs to no single item, drawn under the items. */
  marks: Mark[];
  /** Where those stop: a line leaves room for the word written on it, whatever the figure stands on. */
  gaps?: Box[];
  items: FigureItem[];
};

export type Measure = (text: string, size: number, weight: number) => number;

/** What a layout is given besides the figure. */
export type Layout = {
  width: number;
  /** The figure's text size; its notes are one step smaller. */
  size: number;
  measure: Measure;
  /** Writes a number the way the reader's language does. */
  number: (value: number) => string;
};

export const REGULAR = 400;
export const STRONG = 600;
export const lineHeight = (size: number) => Math.round(size * 1.45);
/** From the top of a line to its baseline, for text centred in that line. */
const baseline = (size: number) => lineHeight(size) / 2 + size * 0.35;
export const noteSize = (layout: Layout) => layout.size - 1;

/** Text wrapped to a width: its lines and the box they fill. */
export type TextBlock = { lines: string[]; width: number; height: number; size: number; weight: number };

const WIDE = /[\u2e80-\u9fff\uac00-\ud7a3\uf900-\ufaff\uff00-\uffef]/u;
const NEVER_FIRST = /^[\s、。，．：；！？）」』】》〉”’…—·,.:;!?)\]%]/u;
const NEVER_LAST = /[（「『【《〈“‘([]$/u;

/**
 * Pieces a line can be broken between: words with the space after them, and
 * single characters in scripts written without spaces, which keep closing
 * punctuation with what it closes. Korean is written with spaces and breaks there.
 */
function pieces(text: string): string[] {
  const out: string[] = [];
  let word = "";
  const flush = () => {
    if (word) out.push(word);
    word = "";
  };
  for (const char of text) {
    const single = WIDE.test(char) && !/[\uac00-\ud7a3]/u.test(char);
    if (single) {
      if (word && !NEVER_LAST.test(word) && !NEVER_FIRST.test(char)) flush();
      word += char;
      if (NEVER_LAST.test(char)) continue;
      flush();
    } else if (NEVER_FIRST.test(char) && !word && out.length) {
      out[out.length - 1] += char;
    } else {
      word += char;
      if (/[\s\-–—/]/u.test(char)) flush();
    }
  }
  flush();
  // Closing punctuation that ended up on its own goes back to what it closes.
  return out.reduce<string[]>((joined, piece) => {
    if (joined.length && NEVER_FIRST.test(piece)) joined[joined.length - 1] += piece;
    else joined.push(piece);
    return joined;
  }, []);
}

function fill(parts: readonly string[], width: number, wide: (text: string) => number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const part of parts) {
    if (line && wide((line + part).trimEnd()) > width) {
      lines.push(line.trimEnd());
      line = "";
    }
    line += part;
    // A word longer than the line breaks inside.
    while (wide(line.trimEnd()) > width) {
      const chars = Array.from(line);
      let cut = chars.length - 1;
      while (cut > 1 && wide(chars.slice(0, cut).join("")) > width) cut--;
      if (cut < 1 || cut >= chars.length) break;
      lines.push(chars.slice(0, cut).join(""));
      line = chars.slice(cut).join("");
    }
  }
  if (line.trim()) lines.push(line.trimEnd());
  return lines;
}

/** Wraps `text` to `width`; a text of several lines has them of even length rather than one word left over. */
export function wrap(text: string, width: number, layout: Layout, size = layout.size, weight = REGULAR): TextBlock {
  const wide = (part: string) => layout.measure(part, size, weight);
  const parts = pieces(text);
  let lines = fill(parts, width, wide);
  if (lines.length > 1) {
    let low = width / lines.length;
    let high = width;
    while (high - low > 2) {
      const middle = (low + high) / 2;
      if (fill(parts, middle, wide).length > lines.length) low = middle;
      else high = middle;
    }
    lines = fill(parts, high, wide);
  }
  return {
    lines,
    width: Math.max(0, ...lines.map(wide)),
    height: lines.length * lineHeight(size),
    size,
    weight,
  };
}

/** The narrowest column that breaks no word of `text`. */
export function narrowest(text: string, layout: Layout, size = layout.size, weight = REGULAR): number {
  return Math.max(0, ...pieces(text).map((part) => layout.measure(part.trimEnd(), size, weight)));
}

/** The marks of a wrapped text whose top is at `y`; `x` is its start, middle or end. */
export function textMarks(
  block: TextBlock,
  x: number,
  y: number,
  ink: Ink = "fg",
  anchor: "start" | "middle" | "end" = "start",
): Mark[] {
  return block.lines.map((text, index) => ({
    type: "text",
    x,
    y: y + index * lineHeight(block.size) + baseline(block.size),
    text,
    size: block.size,
    weight: block.weight,
    ink,
    anchor,
  }));
}

export const line = (
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  stroke: Ink = "line",
  width = 1.2,
  dash?: readonly [number, number],
): Mark => ({ type: "path", d: `M${n(x1)} ${n(y1)}L${n(x2)} ${n(y2)}`, stroke, width, ...(dash ? { dash } : {}) });

/** A coordinate in a path, short enough to read. */
export const n = (value: number) => String(Math.round(value * 10) / 10);

export const overlap = (a: Box, b: Box, gap = 0) =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) + gap) *
  Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) + gap);

/** The box around everything in it. */
export function around(boxes: readonly Box[]): Box {
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  return {
    x,
    y,
    width: Math.max(...boxes.map((box) => box.x + box.width)) - x,
    height: Math.max(...boxes.map((box) => box.y + box.height)) - y,
  };
}

/** Columns as wide as their content; when `width` is less than all of it, the widest ones give way first. */
export function columns(natural: readonly number[], width: number): number[] {
  const total = natural.reduce((sum, value) => sum + value, 0);
  if (total <= width) return [...natural];
  const sorted = [...natural].sort((a, b) => a - b);
  let left = width;
  for (const [index, value] of sorted.entries()) {
    const share = left / (sorted.length - index);
    if (value > share) return natural.map((entry) => Math.min(entry, share));
    left -= value;
  }
  return [...natural];
}

/**
 * Places things of the given sizes along a line, each as near to where it is
 * wanted as the others let it, in the order given or that of their places.
 */
export function apart(
  wanted: readonly number[],
  sizes: readonly number[],
  { low, high, gap = 0, ordered = false }: { low: number; high: number; gap?: number; ordered?: boolean },
): number[] {
  const order = wanted.map((_, index) => index);
  if (!ordered) order.sort((a, b) => wanted[a]! - wanted[b]!);
  // Neighbours that want one place share the difference: a run of them stands around its middle.
  type Run = { members: number[]; size: number; middle: number };
  const extent = (members: readonly number[]) =>
    members.reduce((sum, index) => sum + sizes[index]!, 0) + gap * (members.length - 1);
  const fit = (members: number[]): Run => {
    const size = extent(members);
    let offset = 0;
    let sum = 0;
    for (const index of members) {
      sum += wanted[index]! - (offset + sizes[index]! / 2 - size / 2);
      offset += sizes[index]! + gap;
    }
    const middle = Math.min(Math.max(sum / members.length, low + size / 2), Math.max(high - size / 2, low + size / 2));
    return { members, size, middle };
  };
  const runs: Run[] = [];
  for (const index of order) {
    let run = fit([index]);
    let before = runs.at(-1);
    while (before && before.middle + before.size / 2 + gap > run.middle - run.size / 2) {
      runs.pop();
      run = fit([...before.members, ...run.members]);
      before = runs.at(-1);
    }
    runs.push(run);
  }
  const at = [...wanted];
  for (const run of runs) {
    let start = run.middle - run.size / 2;
    for (const index of run.members) {
      at[index] = start + sizes[index]! / 2;
      start += sizes[index]! + gap;
    }
  }
  return at;
}
