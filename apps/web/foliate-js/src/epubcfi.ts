import { isInset } from "./insets.js";

export type CFIStep = {
  index: number;
  id?: string;
  offset?: number | null;
  temporal?: number;
  spatial?: number[];
  text?: string[];
  side?: string;
};
export type CFIPath = CFIStep[][];
export type CFIRange = { parent: CFIPath; start: CFIPath; end: CFIPath };
export type ParsedCFI = CFIPath | CFIRange;
export type CFIFilter = (node: Node) => number;

type Parameter = `;${string}`;
type Token = ["/" | ":" | "~" | "@", number] | ["[" | Parameter, string] | ["!" | ","];

const findIndices = <T>(arr: T[], f: (value: T, index: number, arr: T[]) => boolean) =>
  arr.map((x, i, a) => (f(x, i, a) ? i : null)).filter((x) => x != null);
const splitAt = <T>(arr: T[], indices: number[]): T[][] => {
  const result: T[][] = [];
  let start = 0;
  for (const end of [...indices, arr.length]) {
    result.push(arr.slice(start, end));
    start = end + 1;
  }
  return result;
};
const concatArrays = (a: CFIPath, b: CFIPath): CFIPath =>
  a
    .slice(0, -1)
    .concat([a[a.length - 1].concat(b[0])])
    .concat(b.slice(1));

const isNumber = /\d/;
export const isCFI = /^epubcfi\((.*)\)$/;
const escapeCFI = (str: string) => str.replace(/[\^[\](),;=]/g, "^$&");

const wrap = (x: string) => (isCFI.test(x) ? x : `epubcfi(${x})`);
const unwrap = (x: string) => x.match(isCFI)?.[1] ?? x;
export const joinIndir = (...parts: string[]) => wrap(parts.map(unwrap).join("!"));
const isParameter = (value: string | null): value is Parameter => value?.startsWith(";") === true;

const tokenizer = (str: string) => {
  const tokens: Token[] = [];
  let state: string | null = null;
  let escape = false,
    value = "";
  const push = (token: Token) => {
    tokens.push(token);
    state = null;
    value = "";
  };
  const cat = (char: string) => {
    value += char;
    escape = false;
  };
  for (const char of Array.from(str.trim()).concat("")) {
    if (char === "^" && !escape) {
      escape = true;
      continue;
    }
    if (state === "!") push(["!"]);
    else if (state === ",") push([","]);
    else if (state === "/" || state === ":") {
      if (isNumber.test(char)) {
        cat(char);
        continue;
      } else push([state, parseInt(value)]);
    } else if (state === "~") {
      if (isNumber.test(char) || char === ".") {
        cat(char);
        continue;
      } else push(["~", parseFloat(value)]);
    } else if (state === "@") {
      if (char === ":") {
        push(["@", parseFloat(value)]);
        state = "@";
        continue;
      }
      if (isNumber.test(char) || char === ".") {
        cat(char);
        continue;
      } else push(["@", parseFloat(value)]);
    } else if (state === "[") {
      if (char === ";" && !escape) {
        push(["[", value]);
        state = ";";
      } else if (char === "," && !escape) {
        push(["[", value]);
        state = "[";
      } else if (char === "]" && !escape) push(["[", value]);
      else cat(char);
      continue;
    } else if (isParameter(state)) {
      if (char === "=" && !escape) {
        state = `;${value}`;
        value = "";
      } else if (char === ";" && !escape) {
        push([state, value]);
        state = ";";
      } else if (char === "]" && !escape) push([state, value]);
      else cat(char);
      continue;
    }
    if (char === "/" || char === ":" || char === "~" || char === "@" || char === "[" || char === "!" || char === ",")
      state = char;
  }
  return tokens;
};

const findTokens = (tokens: Token[], x: Token[0]) => findIndices(tokens, ([t]) => t === x);

const parser = (tokens: Token[]): CFIStep[] => {
  const parts: CFIStep[] = [];
  let state: Token[0] | undefined;
  for (const [type, val] of tokens) {
    if (type === "/") parts.push({ index: val });
    else if (type === ":" || type === "~" || type === "@" || type === ";s" || type === "[") {
      const last = parts[parts.length - 1];
      if (!last) throw new Error("Invalid CFI: assertion or offset without a step");
      if (type === ":") last.offset = val;
      else if (type === "~") last.temporal = val;
      else if (type === "@") last.spatial = (last.spatial ?? []).concat(val);
      else if (type === ";s") last.side = val;
      else if (type === "[") {
        if (state === "/" && val) last.id = val;
        else {
          last.text = (last.text ?? []).concat(val);
          continue;
        }
      }
    }
    state = type;
  }
  return parts;
};

// split at step indirections, then parse each part
const parserIndir = (tokens: Token[]): CFIPath => splitAt(tokens, findTokens(tokens, "!")).map(parser);

export const parse = (cfi: string): ParsedCFI => {
  const tokens = tokenizer(unwrap(cfi));
  const commas = findTokens(tokens, ",");
  if (!commas.length) return parserIndir(tokens);
  if (commas.length !== 2) throw new Error("Invalid CFI: a range needs two endpoints");
  const [parent, start, end] = splitAt(tokens, commas).map(parserIndir);
  return { parent, start, end };
};

const partToString = ({ index, id, offset, temporal, spatial, text, side }: CFIStep): string => {
  const param = side ? `;s=${side}` : "";
  return (
    `/${index}` +
    (id ? `[${escapeCFI(id)}${param}]` : "") +
    // "CFI expressions [..] SHOULD include an explicit character offset"
    (offset != null && index % 2 ? `:${offset}` : "") +
    (temporal ? `~${temporal}` : "") +
    (spatial ? `@${spatial.join(":")}` : "") +
    (text || (!id && side) ? "[" + (text?.map(escapeCFI)?.join(",") ?? "") + param + "]" : "")
  );
};

const toInnerString = (parsed: ParsedCFI): string =>
  Array.isArray(parsed)
    ? parsed.map((parts) => parts.map(partToString).join("")).join("!")
    : [parsed.parent, parsed.start, parsed.end].map(toInnerString).join(",");

export const toString = (parsed: ParsedCFI) => wrap(toInnerString(parsed));

export function collapse(x: string, toEnd?: boolean): string;
export function collapse(x: ParsedCFI, toEnd?: boolean): CFIPath;
export function collapse(x: string | ParsedCFI, toEnd = false): string | CFIPath {
  if (typeof x === "string") return toString(collapse(parse(x), toEnd));
  return Array.isArray(x) ? x : concatArrays(x.parent, x[toEnd ? "end" : "start"]);
}

// create range CFI from two CFIs
const buildRange = (from: string | ParsedCFI, to: string | ParsedCFI): string => {
  const start = collapse(typeof from === "string" ? parse(from) : from);
  const end = collapse(typeof to === "string" ? parse(to) : to, true);
  // ranges across multiple documents are not allowed; handle local paths only
  const localFrom = start[start.length - 1],
    localTo = end[end.length - 1];
  const localParent: CFIStep[] = [],
    localStart: CFIStep[] = [],
    localEnd: CFIStep[] = [];
  let pushToParent = true;
  const len = Math.max(localFrom.length, localTo.length);
  for (let i = 0; i < len; i++) {
    const a = localFrom[i],
      b = localTo[i];
    pushToParent &&= a?.index === b?.index && !a?.offset && !b?.offset;
    if (pushToParent) localParent.push(a);
    else {
      if (a) localStart.push(a);
      if (b) localEnd.push(b);
    }
  }
  // copy non-local paths from `from`
  const parent = start.slice(0, -1).concat([localParent]);
  return toString({ parent, start: [localStart], end: [localEnd] });
};

export const compare = (left: string | ParsedCFI, right: string | ParsedCFI): number => {
  const a = typeof left === "string" ? parse(left) : left;
  const b = typeof right === "string" ? parse(right) : right;
  if (!Array.isArray(a) || !Array.isArray(b))
    return compare(collapse(a), collapse(b)) || compare(collapse(a, true), collapse(b, true));

  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const p = a[i] ?? [],
      q = b[i] ?? [];
    const maxIndex = Math.max(p.length, q.length) - 1;
    for (let i = 0; i <= maxIndex; i++) {
      const x = p[i],
        y = q[i];
      if (!x) return -1;
      if (!y) return 1;
      if (x.index > y.index) return 1;
      if (x.index < y.index) return -1;
      if (i === maxIndex && x.offset != null && y.offset != null) {
        // TODO: compare temporal & spatial offsets
        if (x.offset > y.offset) return 1;
        if (x.offset < y.offset) return -1;
      }
    }
  }
  return 0;
};

const isTextNode = (node: Node): node is Text | CDATASection => node.nodeType === 3 || node.nodeType === 4;
const isElementNode = (node: Node): node is Element => node.nodeType === 1;
type ContentNode = Element | Text | CDATASection;
type IndexedNode = ContentNode | (Text | CDATASection)[] | null | "first" | "last" | "before" | "after";

// READAWARE: the child nodes one at a time, so a caller that only needs the
// ones before a given node stops there instead of listing every sibling.
function* childNodesOf(node: Node, filter?: CFIFilter): Generator<ContentNode, void, undefined> {
  for (let child = node.firstChild; child; child = child.nextSibling) {
    // "content other than element and character data is ignored"
    if (!isTextNode(child) && !isElementNode(child)) continue;
    // READAWARE: what the host set in is no part of the book, and is not counted.
    if (isInset(child)) continue;
    const accept = filter?.(child);
    if (accept === NodeFilter.FILTER_REJECT) continue;
    if (accept === NodeFilter.FILTER_SKIP) yield* childNodesOf(child, filter);
    else yield child;
  }
}

const getChildNodes = (node: Node, filter?: CFIFilter): ContentNode[] => [...childNodesOf(node, filter)];

// child nodes are organized such that the result is always
//     [element, text, element, text, ..., element],
// regardless of the actual structure in the document;
// so multiple text nodes need to be combined, and nonexistent ones counted;
// see "Step Reference to Child Element or Character Data (/)" in EPUB CFI spec
const indexChildNodes = (node: Node, filter?: CFIFilter): IndexedNode[] => {
  const nodes = getChildNodes(node, filter).reduce<IndexedNode[]>((arr, node) => {
    const last = arr[arr.length - 1];
    if (!last) arr.push(node);
    // "there is one chunk between each pair of child elements"
    else if (isTextNode(node)) {
      if (Array.isArray(last)) last.push(node);
      else if (typeof last !== "string" && isTextNode(last)) arr[arr.length - 1] = [last, node];
      else arr.push(node);
    } else {
      if (!Array.isArray(last) && typeof last !== "string" && isElementNode(last)) arr.push(null, node);
      else arr.push(node);
    }
    return arr;
  }, []);
  // "the first chunk is located before the first child element"
  const first = nodes[0],
    last = nodes[nodes.length - 1];
  if (first && typeof first !== "string" && !Array.isArray(first) && isElementNode(first)) nodes.unshift("first");
  // "the last chunk is located after the last child element"
  if (last && typeof last !== "string" && !Array.isArray(last) && isElementNode(last)) nodes.push("last");
  if (!nodes.length) nodes.push(null);
  // "'virtual' elements"
  nodes.unshift("before"); // "0 is a valid index"
  nodes.push("after"); // "n+2 is a valid index"
  return nodes;
};

/**
 * Where `node` sits in `indexChildNodes(parent, filter)`, found by walking only
 * the children before it (READAWARE: a turn of the page asks this of a body
 * with thousands of children). Null when `node` is not one of them. `merged`
 * says whether its chunk joins several text nodes, and `before` how much text
 * precedes it in that chunk: what an offset into it is shifted by.
 */
const locateChild = (
  parent: Node,
  node: Node,
  filter?: CFIFilter,
): { index: number; merged: boolean; before: number } | null => {
  // Mirrors indexChildNodes: entries so far, and the kind of the last one.
  let entries = 0;
  let last: "text" | "element" | null = null;
  let firstIsElement = false;
  /** Text nodes in the current run, and their length before the one being looked for. */
  let run = 0;
  let runLength = 0;
  const children = childNodesOf(parent, filter);
  for (let step = children.next(); !step.done; step = children.next()) {
    const child = step.value;
    if (isTextNode(child)) {
      if (last === "text") run++;
      else {
        entries++;
        run = 1;
        runLength = 0;
      }
      last = "text";
    } else {
      // "there is one chunk between each pair of child elements"
      entries += last === "element" ? 2 : 1;
      if (entries === 1) firstIsElement = true;
      last = "element";
    }
    if (child === node) {
      // A text node's chunk is a merged run when another text node joins it,
      // before it or right after it.
      let merged = false;
      if (last === "text") {
        merged = run > 1;
        if (!merged) {
          const next = children.next();
          merged = !next.done && isTextNode(next.value);
        }
      }
      // "before" (and "first" when the first chunk is an element) come first.
      return { index: entries + (firstIsElement ? 1 : 0), merged, before: runLength };
    }
    if (last === "text") runLength += (child as Text | CDATASection).length;
  }
  return null;
};

type Boundary = { node: Node; offset: number; before?: boolean; after?: boolean };

const partsToNode = (root: Element, parts: CFIStep[], filter?: CFIFilter): Boundary => {
  const last = parts[parts.length - 1];
  if (!last) throw new Error("Invalid CFI: empty path");
  if (last.id) {
    const el = root.ownerDocument.getElementById(last.id);
    if (el) return { node: el, offset: 0 };
  }
  let node: Node | (Text | CDATASection)[] | null = root;
  for (const { index } of parts) {
    if (!node || Array.isArray(node)) throw new Error("Invalid CFI: path does not resolve");
    const indexed = indexChildNodes(node, filter);
    const newNode: IndexedNode = indexed[index];
    // handle non-existent nodes
    if (newNode === "before") return { node, offset: 0 };
    if (newNode === "after") return { node, offset: node.childNodes.length };
    if (newNode === null || newNode === "first" || newNode === "last") {
      const previous = indexed[index - 1],
        next = indexed[index + 1];
      const adjacent =
        previous && typeof previous !== "string" && !Array.isArray(previous)
          ? previous
          : next && typeof next !== "string" && !Array.isArray(next)
            ? next
            : null;
      if (!adjacent?.parentNode) return { node, offset: 0 };
      return {
        node: adjacent.parentNode,
        offset: Array.from(adjacent.parentNode.childNodes).indexOf(adjacent) + (adjacent === previous ? 1 : 0),
      };
    }
    node = newNode;
  }
  if (!node) throw new Error("Invalid CFI: path does not resolve");
  const offset = last.offset ?? 0;
  if (!Array.isArray(node)) return { node, offset };
  // get underlying text node and offset from the chunk
  let sum = 0;
  for (const n of node) {
    const { length } = n;
    if (sum + length >= offset) return { node: n, offset: offset - sum };
    sum += length;
  }
  throw new Error("Invalid CFI: character offset exceeds text length");
};

const nodeToParts = (node: Node, offset: number | null = null, filter?: CFIFilter): CFIStep[] => {
  const doc = node.ownerDocument;
  const id = isElementNode(node) ? node.id : undefined;
  let parentNode = node.parentNode;
  if (!doc || !parentNode) throw new Error("Cannot create a CFI for a detached node");
  while (
    filter &&
    parentNode.parentNode &&
    parentNode !== doc.documentElement &&
    filter(parentNode) === NodeFilter.FILTER_SKIP
  )
    parentNode = parentNode.parentNode;
  const located = locateChild(parentNode, node, filter);
  const index = located?.index ?? -1;
  // adjust offset as if merging the text nodes in the chunk
  if (located?.merged) offset = located.before + (offset ?? 0);
  const part = { id, index, offset };
  return (
    (parentNode !== doc.documentElement ? nodeToParts(parentNode, null, filter).concat(part) : [part])
      // remove ignored nodes
      .filter((x) => x.index !== -1)
  );
};

// DOM element offsets count child nodes, not characters. Encode their boundary
// in an adjacent logical text chunk rather than discarding that offset.
const boundaryToParts = (node: Node, offset: number, filter?: CFIFilter): CFIStep[] => {
  if (isTextNode(node)) return nodeToParts(node, offset, filter);
  // READAWARE: a boundary inside an inset is the place in the text where it stands.
  const { parentNode } = node;
  if (isInset(node) && parentNode) return boundaryToParts(parentNode, [...parentNode.childNodes].indexOf(node), filter);
  const doc = node.ownerDocument;
  if (!doc) throw new Error("Cannot create a CFI without a content document");
  const point = doc.createRange();
  point.setStart(node, offset);
  point.collapse(true);
  const children = getChildNodes(node, filter);
  const nextIndex = children.findIndex((child) => point.comparePoint(child, 0) >= 0);
  const next = children[nextIndex];
  const previous = children[nextIndex < 0 ? children.length - 1 : nextIndex - 1];
  if (next && isTextNode(next)) return nodeToParts(next, 0, filter);
  if (previous && isTextNode(previous)) return nodeToParts(previous, previous.length, filter);
  const adjacent = next ?? previous;
  if (!adjacent) return nodeToParts(node, null, filter).concat({ index: 1, offset: 0 });
  const parts = nodeToParts(adjacent, null, filter);
  const last = parts.at(-1);
  if (!last) throw new Error("Cannot create a CFI for an ignored boundary");
  parts[parts.length - 1] = { index: last.index + (next ? -1 : 1), offset: 0 };
  return parts;
};

export const fromRange = (range: Range, filter?: CFIFilter): string => {
  const { startContainer, startOffset, endContainer, endOffset } = range;
  const start = boundaryToParts(startContainer, startOffset, filter);
  if (range.collapsed) return toString([start]);
  const end = boundaryToParts(endContainer, endOffset, filter);
  return buildRange([start], [end]);
};

export const toRange = (doc: Document, parts: ParsedCFI, filter?: CFIFilter): Range => {
  const startParts = collapse(parts);
  const endParts = collapse(parts, true);

  const root = doc.documentElement;
  const start = partsToNode(root, startParts[0], filter);
  const end = partsToNode(root, endParts[0], filter);

  const range = doc.createRange();

  if (start.before) range.setStartBefore(start.node);
  else if (start.after) range.setStartAfter(start.node);
  else range.setStart(start.node, start.offset);

  if (end.before) range.setEndBefore(end.node);
  else if (end.after) range.setEndAfter(end.node);
  else range.setEnd(end.node, end.offset);
  return range;
};

// faster way of getting CFIs for sorted elements in a single parent
export const fromElements = (elements: Element[]): string[] => {
  if (!elements.length) return [];
  const results: string[] = [];
  const { parentNode } = elements[0];
  if (!parentNode) throw new Error("Cannot create a CFI for detached elements");
  const parts = nodeToParts(parentNode);
  for (const [index, node] of indexChildNodes(parentNode).entries()) {
    const el = elements[results.length];
    if (node === el) results.push(toString([parts.concat({ id: el.id, index })]));
  }
  return results;
};

export const toElement = (doc: Document, parts: CFIStep[]): Element | null => {
  const { node } = partsToNode(doc.documentElement, parts);
  return isElementNode(node) ? node : null;
};

// turn indices into standard CFIs when you don't have an actual package document
export const fake = {
  fromIndex: (index: number): string => wrap(`/6/${(index + 1) * 2}`),
  toIndex: (parts: CFIStep[] | undefined): number => (parts?.at(-1)?.index ?? NaN) / 2 - 1,
};

// get CFI from Calibre bookmarks
// see https://github.com/johnfactotum/foliate/issues/849
export const fromCalibrePos = (pos: string): string => {
  const parsed = parse(pos);
  if (!Array.isArray(parsed)) throw new Error("Invalid Calibre position: expected a point CFI");
  const [parts] = parsed;
  const item = parts.shift();
  if (!item) throw new Error("Invalid Calibre position: missing spine item");
  parts.shift();
  return toString([[{ index: 6 }, item], parts]);
};
export const fromCalibreHighlight = ({
  spine_index,
  start_cfi,
  end_cfi,
}: {
  spine_index: number;
  start_cfi: string;
  end_cfi: string;
}): string => {
  const pre = fake.fromIndex(spine_index) + "!";
  return buildRange(pre + start_cfi.slice(2), pre + end_cfi.slice(2));
};
