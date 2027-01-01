/**
 * Quotations in a reply (`.ra-chat-markdown blockquote`), put right as they
 * are rendered, in a rehype step:
 *
 * - One mark hangs beside a quotation. Models also type a pair around the
 *   quoted words now and then, which would show the same thing twice: each
 *   mark of that pair is wrapped in a span the stylesheet hides.
 * - A line ends where the model ended it. Markdown runs the lines of a
 *   paragraph together, but in a quotation they are lines: verse, a dialogue,
 *   or who said it, under the words.
 *
 * The text itself stays as it is: a reader's mark on an answer is found again
 * by the words around it (answer-mark-anchor.ts), the hidden marks included.
 */

type HastText = { type: "text"; value: string };
type HastElement = { type: "element"; tagName: string; properties: Record<string, unknown>; children: HastChild[] };
type HastChild = HastText | HastElement | { type: string; children?: HastChild[] };
type HastParent = { children: HastChild[] };

const CLOSING: Record<string, string> = { "“": "”", "「": "」", "『": "』", "«": "»", '"': '"' };
/** What may follow the closing mark: a full stop or comma, then the end or a new line (who said it). */
const ENDS_THERE = /^[。，.,]?[ \t]*(?:\n|$)/;

/**
 * Where the pair around all the quoted words is in `text`. `close` is null
 * while the closing mark has not been written yet. Null when there is no such
 * pair: marks around only some of the words belong to those words.
 */
export function enclosingQuotationMarks(text: string): { open: number; close: number | null } | null {
  const open = text.search(/\S/);
  const opening = text[open];
  const closing = opening && CLOSING[opening];
  if (!closing) return null;
  let depth = 1;
  let close: number | null = null;
  for (let index = open + 1; index < text.length; index++) {
    const char = text[index];
    if (char !== opening && char !== closing) continue;
    // A second quotation after the first has ended: neither encloses the whole.
    if (close !== null) return null;
    depth += char === closing ? -1 : 1;
    if (depth === 0) close = index;
  }
  if (close === null) return text.includes(closing, open + 1) ? null : { open, close };
  return ENDS_THERE.test(text.slice(close + 1)) ? { open, close } : null;
}

function textRuns(parent: HastParent, runs: { node: HastText; parent: HastParent }[] = []) {
  for (const child of parent.children) {
    if (child.type === "text") runs.push({ node: child as HastText, parent });
    else if ("children" in child && child.children) textRuns(child as HastParent, runs);
  }
  return runs;
}

/** Wrap the one character at `offset` of the quotation's text. */
function hide(quotation: HastParent, offset: number) {
  let from = 0;
  for (const { node, parent } of textRuns(quotation)) {
    const at = offset - from;
    from += node.value.length;
    if (offset >= from) continue;
    const pieces: HastChild[] = [
      { type: "text", value: node.value.slice(0, at) },
      {
        type: "element",
        tagName: "span",
        properties: { className: ["ra-typed-quotation-mark"] },
        children: [{ type: "text", value: node.value[at]! }],
      },
      { type: "text", value: node.value.slice(at + 1) },
    ];
    parent.children.splice(
      parent.children.indexOf(node),
      1,
      ...pieces.filter((piece) => piece.type !== "text" || (piece as HastText).value !== ""),
    );
    return;
  }
}

/** A line break for every line that ends inside a paragraph, as Markdown's own hard break has it: `<br>`, then the newline. */
function breakLines(parent: HastParent, inParagraph = false) {
  parent.children = parent.children.flatMap((child, index, siblings): HastChild[] => {
    if (child.type !== "text") {
      const { tagName } = child as HastElement;
      if ("children" in child && child.children && tagName !== "pre")
        breakLines(child as HastParent, inParagraph || tagName === "p");
      return [child];
    }
    if (!inParagraph) return [child];
    const lines = (child as HastText).value.split("\n");
    return lines.flatMap((line, at): HastChild[] => {
      if (at === 0) return line ? [{ type: "text", value: line }] : [];
      const broken = at === 1 && !lines[0] && (siblings[index - 1] as HastElement | undefined)?.tagName === "br";
      const text: HastText = { type: "text", value: `\n${line}` };
      return broken ? [text] : [{ type: "element", tagName: "br", properties: {}, children: [] }, text];
    });
  });
}

/** Whether there was a pair around the whole quotation to hide. */
function hideEnclosingMarks(quotation: HastParent): boolean {
  const text = textRuns(quotation)
    .map(({ node }) => node.value)
    .join("");
  const marks = enclosingQuotationMarks(text);
  if (!marks) return false;
  // Last first: wrapping changes the runs, not the offsets before it.
  if (marks.close !== null) hide(quotation, marks.close);
  hide(quotation, marks.open);
  return true;
}

export function rehypeQuotations() {
  const walk = (parent: HastParent) => {
    for (const child of parent.children) {
      if (!("children" in child) || !child.children) continue;
      if ((child as HastElement).tagName !== "blockquote") walk(child as HastParent);
      else {
        // Else a quotation inside this one may have a pair of its own.
        if (!hideEnclosingMarks(child as HastParent)) walk(child as HastParent);
        breakLines(child as HastParent);
      }
    }
  };
  return walk;
}
