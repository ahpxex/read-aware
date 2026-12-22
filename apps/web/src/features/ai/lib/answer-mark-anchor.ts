/**
 * Finding a reader's mark again in a rendered reply. A mark stores the words
 * it covers (`quote`), the text either side (`prefix`, `suffix`) and where it
 * began (`start`), never the reply's markup: the device that streamed a reply
 * renders it from its parts (prose split around tool calls), every other
 * device from its text in one piece, and both must find the same words.
 *
 * Matching ignores whitespace (rendering and selection differ in the breaks
 * and spaces between blocks), and `start` counts the characters before the
 * quote the same way. A match needs the quote's words with as much of the
 * stored context as the rendered text has on each side: a part's edge cuts
 * the context short, and what is there must still agree.
 */

export interface AnswerMarkAnchor {
  quote: string;
  prefix: string;
  suffix: string;
  start: number;
}

/** Words of one saved reply, and where they are. */
export type AnswerSelection = { messageId: string; anchor: AnswerMarkAnchor };

const WHITESPACE = /\s/u;

/** `text` without whitespace, and where each kept character sits in `text`. */
function compact(text: string): { text: string; at: number[] } {
  let out = "";
  const at: number[] = [];
  for (let index = 0; index < text.length; ) {
    const code = text.codePointAt(index)!;
    const char = String.fromCodePoint(code);
    if (!WHITESPACE.test(char)) {
      out += char;
      for (let unit = 0; unit < char.length; unit++) at.push(index + unit);
    }
    index += char.length;
  }
  return { text: out, at };
}

export const compactText = (text: string): string => compact(text).text;

/**
 * Where `anchor`'s quote is in `text`, as a `[from, to)` range of `text`, or
 * null when the words (with their context) are not there.
 */
export function locateAnswerMark(text: string, anchor: AnswerMarkAnchor): { from: number; to: number } | null {
  const source = compact(text);
  const quote = compactText(anchor.quote);
  if (!quote) return null;
  const prefix = compactText(anchor.prefix);
  const suffix = compactText(anchor.suffix);
  let best: { index: number; context: number; distance: number } | null = null;
  for (let index = source.text.indexOf(quote); index >= 0; index = source.text.indexOf(quote, index + 1)) {
    const end = index + quote.length;
    const before = Math.min(prefix.length, index);
    const after = Math.min(suffix.length, source.text.length - end);
    if (source.text.slice(index - before, index) !== prefix.slice(prefix.length - before)) continue;
    if (source.text.slice(end, end + after) !== suffix.slice(0, after)) continue;
    const context = before + after;
    const distance = Math.abs(index - anchor.start);
    if (!best || context > best.context || (context === best.context && distance < best.distance))
      best = { index, context, distance };
  }
  if (!best) return null;
  return { from: source.at[best.index]!, to: source.at[best.index + quote.length - 1]! + 1 };
}

/**
 * What marking the words `[from, to)` of a message's prose stores: the words,
 * the context either side (bounded by `contextChars`) and where they begin,
 * counted without whitespace. Null when the range holds no words.
 */
export function answerMarkAnchor(
  text: string,
  from: number,
  to: number,
  contextChars: number,
): AnswerMarkAnchor | null {
  const quote = text.slice(from, to);
  if (!quote.trim()) return null;
  // Context is cut by code point, never through a surrogate pair.
  // oxlint-disable-next-line no-misused-spread
  const before = [...text.slice(0, from)];
  // oxlint-disable-next-line no-misused-spread
  const after = [...text.slice(to)];
  return {
    quote,
    prefix: before.slice(-contextChars).join(""),
    suffix: after.slice(0, contextChars).join(""),
    start: compactText(text.slice(0, from)).length,
  };
}

// ─── Drawing marks into a rendered reply (a rehype step) ─────────────────────

/** The few hast shapes the step reads and writes. */
type HastText = { type: "text"; value: string };
type HastElement = {
  type: "element";
  tagName: string;
  properties: Record<string, unknown>;
  children: HastChild[];
};
type HastChild = HastText | HastElement | { type: string; children?: HastChild[] };
type HastParent = { children: HastChild[] };

/** A mark the reply draws: where it is, and what its element says. */
export type DrawnAnswerMark = AnswerMarkAnchor & { id: string; color: string; style: string };

/** Text nodes in document order, with their parents and offsets in the joined text. */
function textRuns(tree: HastParent) {
  const runs: { node: HastText; parent: HastParent; from: number }[] = [];
  let offset = 0;
  const walk = (parent: HastParent) => {
    for (const child of parent.children) {
      if (child.type === "text") {
        runs.push({ node: child as HastText, parent, from: offset });
        offset += (child as HastText).value.length;
      } else if ("children" in child && Array.isArray(child.children)) walk(child as HastParent);
    }
  };
  walk(tree);
  return { runs, text: runs.map((run) => run.node.value).join("") };
}

/** Wrap the text `[from, to)` in `mark` elements, one per text node it crosses. */
function wrap(tree: HastParent, from: number, to: number, mark: DrawnAnswerMark) {
  const { runs } = textRuns(tree);
  // Last first: splitting a node shifts only the siblings after it.
  for (const run of runs.reverse()) {
    const end = run.from + run.node.value.length;
    if (end <= from || run.from >= to) continue;
    const start = Math.max(from, run.from) - run.from;
    const stop = Math.min(to, end) - run.from;
    const value = run.node.value;
    const inside = value.slice(start, stop);
    // Whitespace between blocks (a list's line breaks) is no word to mark.
    if (!inside.trim()) continue;
    const pieces: HastChild[] = [];
    if (start > 0) pieces.push({ type: "text", value: value.slice(0, start) });
    pieces.push({
      type: "element",
      tagName: "mark",
      properties: {
        className: ["ra-answer-mark"],
        dataAnswerMark: mark.id,
        dataColor: mark.color,
        dataStyle: mark.style,
      },
      children: [{ type: "text", value: inside }],
    });
    if (stop < value.length) pieces.push({ type: "text", value: value.slice(stop) });
    run.parent.children.splice(run.parent.children.indexOf(run.node), 1, ...pieces);
  }
}

/**
 * A rehype step drawing `marks` into one rendered reply (or one prose part of
 * it): each mark found in its text is wrapped in `<mark data-answer-mark>`.
 * A mark not found here — it is in another part of the reply — draws nothing.
 */
export function rehypeAnswerMarks(options: { marks: readonly DrawnAnswerMark[] }) {
  return (tree: HastParent) => {
    for (const mark of options.marks) {
      const found = locateAnswerMark(textRuns(tree).text, mark);
      if (found) wrap(tree, found.from, found.to, mark);
    }
  };
}
