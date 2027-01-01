/**
 * Word (.docx, Office Open XML) documents as a converted HTML body.
 *
 * Reads the main document part and the parts it relies on — styles (for
 * headings and inherited character formatting), numbering (bullets vs.
 * numbers), relationships (links, images), footnotes and endnotes, and the
 * core properties — and renders the body's paragraphs, lists, tables, images
 * and notes. Page layout (sections, headers, footers, columns, floating
 * positions) has no place in reflowable reading and is left out.
 *
 * Both the transitional and the strict namespace sets are accepted.
 */
import { AppError } from "@read-aware/core";
import { inferBookLanguage } from "./book-language";
import {
  resourceSrc,
  noteHtml,
  noteReferenceHtml,
  type ConvertedDocument,
  type DocumentResource,
} from "./document-book";
import {
  anchorId,
  DOCUMENT_STYLE,
  hasVisibleContent,
  paragraphHtml,
  renderInline,
  safeHref,
  type Alignment,
  type InlineFormat,
  type InlineSegment,
} from "./document-markup";
import { escapeHtml } from "./section-document";
import { displayableImageType, openZipPackage, resolvePackagePath, type ZipPackage } from "./zip-package";

const NS = {
  w: [
    "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    "http://purl.oclc.org/ooxml/wordprocessingml/main",
  ],
  r: [
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "http://purl.oclc.org/ooxml/officeDocument/relationships",
  ],
  a: ["http://schemas.openxmlformats.org/drawingml/2006/main", "http://purl.oclc.org/ooxml/drawingml/main"],
  wp: [
    "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",
    "http://purl.oclc.org/ooxml/drawingml/wordprocessingDrawing",
  ],
  v: ["urn:schemas-microsoft-com:vml"],
  m: ["http://schemas.openxmlformats.org/officeDocument/2006/math", "http://purl.oclc.org/ooxml/officeDocument/math"],
  mc: ["http://schemas.openxmlformats.org/markup-compatibility/2006"],
  pkgRel: ["http://schemas.openxmlformats.org/package/2006/relationships"],
  dc: ["http://purl.org/dc/elements/1.1/"],
} as const;

type Namespace = keyof typeof NS;

// A plain boolean, not a type guard: every caller already holds an Element, and a
// guard would narrow the untaken branches of an if/else chain to `never`.
const is = (node: Node | null | undefined, ns: Namespace, name?: string): boolean =>
  !!node &&
  node.nodeType === 1 &&
  (NS[ns] as readonly string[]).includes((node as Element).namespaceURI ?? "") &&
  (name === undefined || (node as Element).localName === name);

const childElements = (element: Element) => Array.from(element.children);
const child = (element: Element | null | undefined, ns: Namespace, name: string) =>
  element ? (childElements(element).find((node) => is(node, ns, name)) ?? null) : null;
const descendants = (element: Element, ns: Namespace, name: string) =>
  Array.from(element.getElementsByTagNameNS("*", name)).filter((node) => is(node, ns, name));

/** What was taken out of the text, or moved elsewhere in it, with the changes tracked. */
const isRemoved = (node: Element) => is(node, "w", "del") || is(node, "w", "moveFrom");

/** What a reader of this version shows of content written for several. */
const alternative = (node: Element) =>
  childElements(node).find((inner) => is(inner, "mc", "Choice")) ??
  childElements(node).find((inner) => is(inner, "mc", "Fallback"));

/** The elements of a kind in a container, also where something wraps them: a content control, a tracked change. */
function unwrapped(container: Element, name: "tr" | "tc"): Element[] {
  return childElements(container).flatMap((node) => {
    if (is(node, "w", name)) return [node];
    if (isRemoved(node) || is(node, "w", "p") || is(node, "w", "tbl")) return [];
    return unwrapped(node, name);
  });
}

/**
 * Field marks of fields that never end. What follows one is the document's
 * text, not its instruction.
 */
function unendedFields(roots: Iterable<Element>): Set<Element> {
  const unended = new Set<Element>();
  for (const root of roots) {
    const open: Element[][] = [];
    for (const mark of descendants(root, "w", "fldChar")) {
      const type = attr(mark, "w", "fldCharType");
      if (type === "begin") open.push([mark]);
      else if (type === "separate") open.at(-1)?.push(mark);
      else if (type === "end") open.pop();
    }
    for (const marks of open) for (const mark of marks) unended.add(mark);
  }
  return unended;
}

/** An attribute in any of a namespace's spellings. */
function attr(element: Element | null | undefined, ns: Namespace, name: string): string | null {
  if (!element) return null;
  for (const uri of NS[ns]) {
    const value = element.getAttributeNS(uri, name);
    if (value !== null && value !== "") return value;
  }
  return null;
}
const wVal = (element: Element | null | undefined) => attr(element, "w", "val");

/** A toggle property (`<w:b/>`, `<w:i w:val="0"/>`): absent is undefined, present decides on/off. */
function toggle(properties: Element | null, name: string): boolean | undefined {
  const element = child(properties, "w", name);
  if (!element) return undefined;
  const value = wVal(element);
  return value === null || !/^(0|false|off|none)$/i.test(value);
}

// --- Styles -----------------------------------------------------------------

type StyleInfo = {
  name: string;
  basedOn: string | null;
  outlineLevel: number | null;
  run: InlineFormat;
  numbering: { numId: string; level: number } | null;
};

function runFormat(properties: Element | null): InlineFormat {
  const vertical = wVal(child(properties, "w", "vertAlign"));
  const underline = child(properties, "w", "u");
  const format: InlineFormat = {};
  const bold = toggle(properties, "b");
  const italic = toggle(properties, "i");
  const strike = toggle(properties, "strike") ?? toggle(properties, "dstrike");
  const smallCaps = toggle(properties, "smallCaps");
  if (bold !== undefined) format.bold = bold;
  if (italic !== undefined) format.italic = italic;
  if (strike !== undefined) format.strike = strike;
  if (smallCaps !== undefined) format.smallCaps = smallCaps;
  if (underline) format.underline = !/^none$/i.test(wVal(underline) ?? "single");
  if (vertical) {
    format.superscript = vertical === "superscript";
    format.subscript = vertical === "subscript";
  }
  return format;
}

function numberingReference(paragraphProperties: Element | null) {
  const numPr = child(paragraphProperties, "w", "numPr");
  const numId = wVal(child(numPr, "w", "numId"));
  if (!numId) return null;
  return { numId, level: Number(wVal(child(numPr, "w", "ilvl")) ?? 0) || 0 };
}

function outlineLevel(paragraphProperties: Element | null): number | null {
  const value = wVal(child(paragraphProperties, "w", "outlineLvl"));
  if (value === null) return null;
  const level = Number(value);
  // Level 9 is Word's "body text".
  return Number.isInteger(level) && level >= 0 && level < 9 ? level : null;
}

function readStyles(doc: Document | null): Map<string, StyleInfo> {
  const styles = new Map<string, StyleInfo>();
  if (!doc) return styles;
  for (const style of descendants(doc.documentElement, "w", "style")) {
    const id = attr(style, "w", "styleId");
    if (!id) continue;
    const paragraph = child(style, "w", "pPr");
    styles.set(id, {
      name: wVal(child(style, "w", "name")) ?? id,
      basedOn: wVal(child(style, "w", "basedOn")),
      outlineLevel: outlineLevel(paragraph),
      run: runFormat(child(style, "w", "rPr")),
      numbering: numberingReference(paragraph),
    });
  }
  return styles;
}

/** A style and the styles it is based on, nearest first; cycles end the walk. */
function styleChain(styles: Map<string, StyleInfo>, id: string | null): StyleInfo[] {
  const chain: StyleInfo[] = [];
  const seen = new Set<string>();
  let current = id;
  while (current && !seen.has(current)) {
    seen.add(current);
    const style = styles.get(current);
    if (!style) break;
    chain.push(style);
    current = style.basedOn;
  }
  return chain;
}

/** Nearest definition wins for every property. */
function mergeFormats(formats: readonly InlineFormat[]): InlineFormat {
  const merged: InlineFormat = {};
  for (const format of formats) {
    for (const [key, value] of Object.entries(format) as Array<[keyof InlineFormat, never]>) {
      if (merged[key] === undefined && value !== undefined) merged[key] = value;
    }
  }
  return merged;
}

// --- Numbering --------------------------------------------------------------

type ListLevel = { ordered: boolean; type: string | null; start: number };

function readNumbering(doc: Document | null): (numId: string, level: number) => ListLevel {
  const abstracts = new Map<string, Map<number, ListLevel>>();
  const nums = new Map<string, { abstractId: string; overrides: Map<number, number> }>();
  if (doc) {
    for (const abstract of descendants(doc.documentElement, "w", "abstractNum")) {
      const levels = new Map<number, ListLevel>();
      for (const level of childElements(abstract).filter((node) => is(node, "w", "lvl"))) {
        const format = wVal(child(level, "w", "numFmt")) ?? "decimal";
        levels.set(Number(attr(level, "w", "ilvl") ?? 0), {
          ordered: format !== "bullet" && format !== "none",
          type: listType(format),
          start: Number(wVal(child(level, "w", "start")) ?? 1) || 1,
        });
      }
      const id = attr(abstract, "w", "abstractNumId");
      if (id !== null) abstracts.set(id, levels);
    }
    for (const num of descendants(doc.documentElement, "w", "num")) {
      const id = attr(num, "w", "numId");
      const abstractId = wVal(child(num, "w", "abstractNumId"));
      if (id === null || abstractId === null) continue;
      const overrides = new Map<number, number>();
      for (const override of childElements(num).filter((node) => is(node, "w", "lvlOverride"))) {
        const start = wVal(child(override, "w", "startOverride"));
        if (start !== null) overrides.set(Number(attr(override, "w", "ilvl") ?? 0), Number(start) || 1);
      }
      nums.set(id, { abstractId, overrides });
    }
  }
  return (numId, level) => {
    const num = nums.get(numId);
    const definition = num ? abstracts.get(num.abstractId)?.get(level) : undefined;
    const base = definition ?? { ordered: false, type: null, start: 1 };
    const start = num?.overrides.get(level);
    return start === undefined ? base : { ...base, start };
  };
}

function listType(format: string): string | null {
  switch (format) {
    case "lowerLetter":
      return "a";
    case "upperLetter":
      return "A";
    case "lowerRoman":
      return "i";
    case "upperRoman":
      return "I";
    default:
      return null;
  }
}

/** Nested lists from flat numbered paragraphs, with numbering that continues across interruptions. */
class ListWriter {
  private stack: Array<{ ordered: boolean; numId: string; itemOpen: boolean }> = [];
  private counters = new Map<string, number>();

  constructor(private readonly levelOf: (numId: string, level: number) => ListLevel) {}

  item(numId: string, level: number, content: string): string {
    const definition = this.levelOf(numId, level);
    let html = "";
    while (this.stack.length > level + 1) html += this.closeTop();
    const top = this.stack[this.stack.length - 1];
    if (this.stack.length === level + 1 && top && (top.numId !== numId || top.ordered !== definition.ordered)) {
      html += this.closeTop();
    }
    while (this.stack.length < level + 1) {
      const depth = this.stack.length;
      const current = this.levelOf(numId, depth);
      const counter = this.counters.get(`${numId}:${depth}`);
      const start = counter === undefined ? current.start : counter + 1;
      const attributes = current.ordered
        ? `${start !== 1 ? ` start="${start}"` : ""}${current.type ? ` type="${current.type}"` : ""}`
        : "";
      html += current.ordered ? `<ol${attributes}>` : "<ul>";
      this.stack.push({ ordered: current.ordered, numId, itemOpen: false });
    }
    const current = this.stack[this.stack.length - 1]!;
    if (current.itemOpen) html += "</li>";
    const key = `${numId}:${level}`;
    this.counters.set(key, (this.counters.get(key) ?? definition.start - 1) + 1);
    // A higher-level item restarts the numbering below it.
    for (const existing of this.counters.keys()) {
      const [id, depth] = existing.split(":");
      if (id === numId && Number(depth) > level) this.counters.delete(existing);
    }
    current.itemOpen = true;
    return `${html}<li>${content}`;
  }

  close(): string {
    let html = "";
    while (this.stack.length) html += this.closeTop();
    return html;
  }

  private closeTop(): string {
    const top = this.stack.pop()!;
    return `${top.itemOpen ? "</li>" : ""}${top.ordered ? "</ol>" : "</ul>"}`;
  }
}

// --- Conversion ---------------------------------------------------------------

/** What shows text, or stands for a character, inside a run. */
const RUN_TEXT = ["t", "tab", "ptab", "noBreakHyphen", "softHyphen", "sym", "br", "cr"];

/** A formula deeper than any that is written is shown as its characters alone. */
const MAX_FORMULA_DEPTH = 64;

/** A formula in a line of text: its characters, raised and lowered where they are, a fraction with its stroke. */
function formulaHtml(node: Element, depth = 0): string {
  if (is(node, "m", "t") || depth > MAX_FORMULA_DEPTH) return escapeHtml(node.textContent ?? "");
  const inside = (inner: Element) => formulaHtml(inner, depth + 1);
  const part = (name: string) => {
    const content = child(node, "m", name);
    return content ? inside(content) : "";
  };
  const set = (name: string, tag: "sub" | "sup") => {
    const html = part(name);
    return html ? `<${tag}>${html}</${tag}>` : "";
  };
  const grouped = (html: string) => (/^(?:&\w+;|[^\s&<])$|^[\p{L}\p{N}]*$/u.test(html) ? html : `(${html})`);
  if (is(node, "m", "f")) return `${grouped(part("num"))}/${grouped(part("den"))}`;
  if (is(node, "m", "sSub") || is(node, "m", "sSup") || is(node, "m", "sSubSup"))
    return part("e") + set("sub", "sub") + set("sup", "sup");
  if (is(node, "m", "rad")) return `${set("deg", "sup")}√${grouped(part("e"))}`;
  if (is(node, "m", "nary")) {
    const sign = attr(child(child(node, "m", "naryPr"), "m", "chr"), "m", "val") ?? "∫";
    return escapeHtml(sign) + set("sub", "sub") + set("sup", "sup") + part("e");
  }
  if (is(node, "m", "d")) {
    const properties = child(node, "m", "dPr");
    const mark = (name: string, usual: string) =>
      escapeHtml(child(properties, "m", name)?.getAttributeNS(NS.m[0], "val") ?? usual);
    const parts = childElements(node).filter((inner) => is(inner, "m", "e"));
    return mark("begChr", "(") + parts.map(inside).join(mark("sepChr", "|")) + mark("endChr", ")");
  }
  return childElements(node).map(inside).join("");
}

type Relationship = { target: string; external: boolean; type: string };

type Notes = { kind: "footnote" | "endnote"; bodies: Map<string, Element>; order: string[] };

/** A converted paragraph: block markup, or a list item's content; `after` holds its text boxes. */
type ParagraphResult = { html: string; list: { numId: string; level: number } | null; after: string };

function enclosing(element: Element, matches: (node: Element) => boolean): Element | null {
  for (let node = element.parentElement; node; node = node.parentElement) if (matches(node)) return node;
  return null;
}

class DocxConverter {
  readonly resources: DocumentResource[] = [];
  private readonly resourceIndex = new Map<string, number>();
  private readonly footnotes: Notes;
  private readonly endnotes: Notes;
  /** Complex fields open at this point of the text: their instruction, and whether the result began. */
  private fields: Array<{ instruction: string; inResult: boolean; href?: string }> = [];
  private readonly unended: Set<Element>;

  constructor(
    body: Element,
    private readonly zip: ZipPackage,
    private readonly part: string,
    private readonly rels: Map<string, Relationship>,
    private readonly styles: Map<string, StyleInfo>,
    private readonly levelOf: (numId: string, level: number) => ListLevel,
    footnotes: Map<string, Element>,
    endnotes: Map<string, Element>,
  ) {
    this.footnotes = { kind: "footnote", bodies: footnotes, order: [] };
    this.endnotes = { kind: "endnote", bodies: endnotes, order: [] };
    this.unended = unendedFields([body, ...footnotes.values(), ...endnotes.values()]);
  }

  /** Block content: paragraphs, tables and content controls, in document order. */
  blocks(container: Element): string {
    const lists = new ListWriter(this.levelOf);
    let html = "";
    let pendingAnchors = "";
    const visit = (element: Element) => {
      if (is(element, "w", "p")) {
        const paragraph = this.paragraph(element, pendingAnchors);
        pendingAnchors = "";
        if (!paragraph) return;
        if (paragraph.list) html += lists.item(paragraph.list.numId, paragraph.list.level, paragraph.html);
        else html += lists.close() + paragraph.html;
        html += paragraph.after;
      } else if (is(element, "w", "tbl")) {
        html += lists.close() + this.table(element);
      } else if (is(element, "mc", "AlternateContent")) {
        const content = alternative(element);
        if (content) childElements(content).forEach(visit);
      } else if (is(element, "w", "bookmarkStart")) {
        pendingAnchors += this.bookmark(element);
      } else if (isRemoved(element) || is(element, "w", "sectPr")) {
        // Not in the text, or not text.
      } else if (descendants(element, "w", "p").length || descendants(element, "w", "tbl").length) {
        // Content controls, tracked insertions, and whatever else wraps blocks.
        childElements(element).forEach(visit);
      } else {
        // Runs and formulas that stand between the paragraphs.
        const inline = this.inline([element], {}, []);
        if (hasVisibleContent(inline)) html += lists.close() + paragraphHtml("p", inline, null);
      }
    };
    childElements(container).forEach(visit);
    return html + lists.close() + pendingAnchors;
  }

  private paragraph(element: Element, leadingAnchors: string): ParagraphResult | null {
    const properties = child(element, "w", "pPr");
    const chain = styleChain(this.styles, wVal(child(properties, "w", "pStyle")));
    const styleName = chain[0]?.name.trim().toLowerCase() ?? "";
    const after: string[] = [];
    const inline = this.inline(childElements(element), mergeFormats(chain.map((style) => style.run)), after);
    const trailing = after.join("");
    if (!hasVisibleContent(inline)) {
      // An empty paragraph is spacing, not content; its anchors still need a home.
      const anchors = (leadingAnchors + inline).match(/<a id="[^"]*"><\/a>/g)?.join("") ?? "";
      return anchors || trailing ? { html: anchors, list: null, after: trailing } : null;
    }
    const content = leadingAnchors + inline;
    const alignment = alignmentOf(wVal(child(properties, "w", "jc")));
    const block = (html: string): ParagraphResult => ({ html, list: null, after: trailing });
    if (styleName === "title") return block(paragraphHtml("h1", content, alignment));
    if (styleName === "subtitle") return block(paragraphHtml("p", content, alignment, "subtitle"));
    const level =
      outlineLevel(properties) ??
      chain.find((style) => style.outlineLevel !== null)?.outlineLevel ??
      headingLevelFromName(chain);
    if (level !== null) return block(paragraphHtml(`h${Math.min(level + 1, 6)}`, content, alignment));
    const list = numberingReference(properties) ?? chain.find((style) => style.numbering)?.numbering ?? null;
    // numId 0 is Word's explicit "not numbered" override of a numbered style.
    if (list && list.numId !== "0") return { html: content, list, after: trailing };
    if (/^((intense )?quote|block text)$/.test(styleName))
      return block(`<blockquote>${paragraphHtml("p", content, alignment)}</blockquote>`);
    return block(paragraphHtml("p", content, alignment));
  }

  /** Inline content; text boxes met along the way are appended to `after` as blocks. */
  private inline(nodes: readonly Element[], paragraphFormat: InlineFormat, after: string[], href?: string): string {
    const segments: InlineSegment[] = [];
    const visit = (node: Element, link: string | undefined) => {
      if (is(node, "w", "r")) {
        this.run(node, paragraphFormat, link, segments, after);
      } else if (is(node, "w", "hyperlink")) {
        const id = attr(node, "r", "id");
        const anchor = attr(node, "w", "anchor");
        const relationship = id ? this.rels.get(id) : undefined;
        const target = anchor
          ? `#${anchorId(anchor)}`
          : relationship?.external
            ? safeHref(relationship.target)
            : undefined;
        childElements(node).forEach((inner) => visit(inner, target ?? link));
      } else if (is(node, "w", "fldSimple")) {
        const target = fieldHyperlink(attr(node, "w", "instr") ?? "");
        childElements(node).forEach((inner) => visit(inner, target ?? link));
      } else if (is(node, "w", "bookmarkStart")) {
        const anchor = this.bookmark(node);
        if (anchor) segments.push({ html: anchor, format: null });
      } else if (is(node, "mc", "AlternateContent")) {
        const content = alternative(node);
        if (content) childElements(content).forEach((inner) => visit(inner, link));
      } else if (is(node, "m", "oMath")) {
        const formula = formulaHtml(node);
        if (formula) segments.push({ html: formula, format: null });
      } else if (RUN_TEXT.some((name) => is(node, "w", name))) {
        // Text that lost the run around it.
        this.runContent([node], paragraphFormat, link, segments, after);
      } else if (!isRemoved(node) && !is(node, "w", "pPr")) {
        // Content controls, tracked insertions, smart tags, and whatever else wraps runs.
        childElements(node).forEach((inner) => visit(inner, link));
      }
    };
    nodes.forEach((node) => visit(node, href));
    return renderInline(segments);
  }

  private run(
    run: Element,
    paragraphFormat: InlineFormat,
    link: string | undefined,
    segments: InlineSegment[],
    after: string[],
  ) {
    const properties = child(run, "w", "rPr");
    if (toggle(properties, "vanish") || toggle(properties, "webHidden")) return;
    const styled = styleChain(this.styles, wVal(child(properties, "w", "rStyle"))).map((style) => style.run);
    const format = mergeFormats([runFormat(properties), ...styled, paragraphFormat]);
    this.runContent(childElements(run), format, link, segments, after);
  }

  /** A run's content. Field state can change between its children, so it is read per child. */
  private runContent(
    nodes: readonly Element[],
    format: InlineFormat,
    link: string | undefined,
    segments: InlineSegment[],
    after: string[],
  ) {
    const field = () => this.fields[this.fields.length - 1];
    /** Inside a field's instruction nothing is shown; inside its result a link field links. */
    const hidden = () => {
      const current = field();
      return !!current && !current.inResult;
    };
    const text = (value: string) => {
      if (hidden()) return;
      const current = field();
      segments.push({ html: escapeHtml(value), format: { ...format, href: current?.href ?? link } });
    };
    for (const node of nodes) {
      if (is(node, "w", "t")) text(node.textContent ?? "");
      else if (is(node, "w", "tab") || is(node, "w", "ptab")) text("\t");
      else if (is(node, "w", "noBreakHyphen")) text("\u2011");
      else if (is(node, "w", "softHyphen")) text("\u00ad");
      else if (is(node, "w", "sym")) {
        const code = parseInt(attr(node, "w", "char") ?? "", 16);
        // Symbol fonts map their glyphs into the private-use area at F000.
        if (Number.isFinite(code)) text(String.fromCodePoint(code >= 0xf000 ? code - 0xf000 : code));
      } else if (is(node, "w", "br") || is(node, "w", "cr")) {
        const type = attr(node, "w", "type");
        if (type !== "page" && type !== "column" && !hidden()) segments.push({ html: "<br>", format: null });
      } else if (is(node, "w", "fldChar")) {
        if (this.unended.has(node)) continue;
        const type = attr(node, "w", "fldCharType");
        const current = field();
        if (type === "begin") this.fields.push({ instruction: "", inResult: false });
        else if (type === "separate" && current) {
          current.inResult = true;
          current.href = fieldHyperlink(current.instruction);
        } else if (type === "end") this.fields.pop();
      } else if (is(node, "w", "instrText")) {
        const current = field();
        if (current && !current.inResult) current.instruction += node.textContent ?? "";
      } else if (is(node, "w", "footnoteReference") || is(node, "w", "endnoteReference")) {
        const notes = is(node, "w", "footnoteReference") ? this.footnotes : this.endnotes;
        const id = attr(node, "w", "id");
        if (id && notes.bodies.has(id) && !hidden()) {
          if (!notes.order.includes(id)) notes.order.push(id);
          const number = notes.order.indexOf(id) + 1;
          segments.push({
            html: noteReferenceHtml(noteId(notes.kind, id), noteLabel(notes.kind, number)),
            format: null,
          });
        }
      } else if (is(node, "w", "drawing") || is(node, "w", "pict") || is(node, "w", "object")) {
        if (hidden()) continue;
        for (const image of this.images(node)) segments.push({ html: image, format: null });
        for (const box of descendants(node, "w", "txbxContent")) {
          const content = this.blocks(box);
          if (content) after.push(`<div class="textbox">${content}</div>`);
        }
      } else if (is(node, "mc", "AlternateContent")) {
        const content = alternative(node);
        if (content) this.runContent(childElements(content), format, link, segments, after);
      } else if (is(node, "w", "ruby")) {
        if (hidden()) continue;
        const part = (name: string) => {
          const content = child(node, "w", name);
          return content ? this.inline(childElements(content), format, after, link) : "";
        };
        segments.push({ html: `<ruby>${part("rubyBase")}<rt>${part("rt")}</rt></ruby>`, format: null });
      } else if (!is(node, "w", "rPr") && !is(node, "w", "delText") && descendants(node, "w", "t").length) {
        // Whatever else wraps text inside a run.
        segments.push({ html: this.inline(childElements(node), format, after, link), format: null });
      }
    }
  }

  private images(container: Element): string[] {
    const images: string[] = [];
    for (const blip of descendants(container, "a", "blip")) {
      const id = attr(blip, "r", "embed");
      const drawing = enclosing(blip, (node) => is(node, "wp", "inline") || is(node, "wp", "anchor"));
      const properties = drawing ? childElements(drawing).find((node) => is(node, "wp", "docPr")) : undefined;
      const extent = drawing ? childElements(drawing).find((node) => is(node, "wp", "extent")) : undefined;
      const width = Number(extent?.getAttribute("cx") ?? 0) / 9525;
      const image = this.image(id, properties?.getAttribute("descr") || properties?.getAttribute("title") || "", width);
      if (image) images.push(image);
    }
    for (const data of descendants(container, "v", "imagedata")) {
      const image = this.image(attr(data, "r", "id"), data.getAttribute("o:title") ?? "", 0);
      if (image) images.push(image);
    }
    return images;
  }

  private image(relationshipId: string | null, alt: string, width: number): string | null {
    const relationship = relationshipId ? this.rels.get(relationshipId) : undefined;
    if (!relationship || relationship.external) return null;
    const path = resolvePackagePath(this.part, relationship.target);
    const mime = displayableImageType(path);
    if (!mime || !this.zip.has(path)) return null;
    let index = this.resourceIndex.get(path);
    if (index === undefined) {
      index = this.resources.length;
      this.resourceIndex.set(path, index);
      this.resources.push({
        mime,
        read: async () => this.zip.read(path) ?? new Uint8Array(),
      });
    }
    const size = width >= 1 ? ` width="${Math.round(width)}"` : "";
    return `<img src="${resourceSrc(index)}" alt="${escapeHtml(alt.trim())}"${size}>`;
  }

  private table(table: Element): string {
    type Cell = {
      html: string;
      column: number;
      span: number;
      rows: number;
      header: boolean;
      merged: "restart" | "continue" | null;
    };
    const rows: Cell[][] = [];
    for (const row of unwrapped(table, "tr")) {
      const header = !!child(child(row, "w", "trPr"), "w", "tblHeader");
      const cells: Cell[] = [];
      let column = Number(wVal(child(child(row, "w", "trPr"), "w", "gridBefore")) ?? 0) || 0;
      const addCell = (cell: Element) => {
        const properties = child(cell, "w", "tcPr");
        const span = Number(wVal(child(properties, "w", "gridSpan")) ?? 1) || 1;
        const merge = child(properties, "w", "vMerge");
        cells.push({
          html: this.blocks(cell),
          column,
          span,
          rows: 1,
          header,
          merged: merge ? (wVal(merge) === "restart" ? "restart" : "continue") : null,
        });
        column += span;
      };
      unwrapped(row, "tc").forEach(addCell);
      rows.push(cells);
    }
    // A continued vertical merge lengthens the cell that began it, in the same column.
    for (let index = 1; index < rows.length; index++) {
      for (const cell of rows[index]!) {
        if (cell.merged !== "continue") continue;
        for (let above = index - 1; above >= 0; above--) {
          const owner = rows[above]!.find((candidate) => candidate.column === cell.column);
          if (owner && owner.merged !== "continue") {
            owner.rows++;
            break;
          }
          if (!owner) break;
        }
      }
    }
    const body = rows
      .map(
        (cells) =>
          `<tr>${cells
            .filter((cell) => cell.merged !== "continue")
            .map((cell) => {
              const tag = cell.header ? "th" : "td";
              const span = `${cell.span > 1 ? ` colspan="${cell.span}"` : ""}${cell.rows > 1 ? ` rowspan="${cell.rows}"` : ""}`;
              return `<${tag}${span}>${cell.html}</${tag}>`;
            })
            .join("")}</tr>`,
      )
      .join("");
    return `<table><tbody>${body}</tbody></table>`;
  }

  private bookmark(element: Element): string {
    const name = attr(element, "w", "name");
    // `_GoBack` and `_Toc…`/`_Ref…` are Word's own bookkeeping, yet links target the latter.
    if (!name || name === "_GoBack") return "";
    return `<a id="${escapeHtml(anchorId(name))}"></a>`;
  }

  /** Every referenced note, in order of first reference; footnotes, then endnotes. */
  notes(): string {
    let html = "";
    for (const notes of [this.footnotes, this.endnotes]) {
      // Converting a note can reference further notes; the order grows while it is walked.
      for (let index = 0; index < notes.order.length; index++) {
        const id = notes.order[index]!;
        const body = this.blocks(notes.bodies.get(id)!);
        html += noteHtml(noteId(notes.kind, id), notes.kind, noteLabel(notes.kind, index + 1), body);
      }
    }
    return html;
  }
}

const noteId = (kind: "footnote" | "endnote", id: string) => `${kind}-${id}`;
const noteLabel = (kind: "footnote" | "endnote", number: number) =>
  kind === "endnote" ? toRoman(number) : String(number);

function toRoman(value: number): string {
  const numerals: Array<[number, string]> = [
    [1000, "m"],
    [900, "cm"],
    [500, "d"],
    [400, "cd"],
    [100, "c"],
    [90, "xc"],
    [50, "l"],
    [40, "xl"],
    [10, "x"],
    [9, "ix"],
    [5, "v"],
    [4, "iv"],
    [1, "i"],
  ];
  let remaining = value;
  let out = "";
  for (const [amount, numeral] of numerals) {
    while (remaining >= amount) {
      out += numeral;
      remaining -= amount;
    }
  }
  return out;
}

function headingLevelFromName(chain: readonly StyleInfo[]): number | null {
  for (const style of chain) {
    const match = /^heading\s*([1-9])$/i.exec(style.name.trim());
    if (match) return Number(match[1]) - 1;
  }
  return null;
}

function alignmentOf(value: string | null): Alignment {
  switch (value) {
    case "center":
      return "center";
    case "right":
    case "end":
      return "right";
    case "both":
    case "distribute":
      return "justify";
    default:
      return null;
  }
}

/** The target of a `HYPERLINK "url"` or `HYPERLINK \l "bookmark"` field. */
function fieldHyperlink(instruction: string): string | undefined {
  const match = /^\s*HYPERLINK\s+(.*)$/i.exec(instruction);
  if (!match) return undefined;
  const rest = match[1]!;
  const local = /\\l\s+"([^"]+)"/i.exec(rest);
  if (local) return `#${anchorId(local[1]!)}`;
  const url = /"([^"]+)"/.exec(rest)?.[1] ?? /^(\S+)/.exec(rest.trim())?.[1];
  return safeHref(url);
}

function readRelationships(zip: ZipPackage, part: string): Map<string, Relationship> {
  const slash = part.lastIndexOf("/");
  const relsPath = `${part.slice(0, slash + 1)}_rels/${part.slice(slash + 1)}.rels`;
  const doc = zip.xml(relsPath);
  const rels = new Map<string, Relationship>();
  if (!doc) return rels;
  for (const rel of Array.from(doc.getElementsByTagNameNS("*", "Relationship"))) {
    const id = rel.getAttribute("Id");
    const target = rel.getAttribute("Target");
    if (id && target)
      rels.set(id, {
        target,
        external: rel.getAttribute("TargetMode") === "External",
        type: rel.getAttribute("Type") ?? "",
      });
  }
  return rels;
}

/** The part a relationship of this type names, relative to the package root. */
function relatedPart(part: string, rels: Map<string, Relationship>, type: string): string | null {
  for (const rel of rels.values()) {
    if (!rel.external && rel.type.endsWith(`/${type}`)) return resolvePackagePath(part, rel.target);
  }
  return null;
}

function readNotes(doc: Document | null, name: "footnote" | "endnote"): Map<string, Element> {
  const notes = new Map<string, Element>();
  if (!doc) return notes;
  for (const note of descendants(doc.documentElement, "w", name)) {
    const type = attr(note, "w", "type");
    const id = attr(note, "w", "id");
    // Separators and continuation notices are page furniture.
    if (id !== null && (!type || type === "normal")) notes.set(id, note);
  }
  return notes;
}

function coreProperties(zip: ZipPackage) {
  const doc = zip.xml("docProps/core.xml");
  const text = (name: string) => {
    if (!doc) return undefined;
    const element = Array.from(doc.getElementsByTagNameNS("*", name)).find((node) => is(node, "dc", name));
    return element?.textContent?.trim() || undefined;
  };
  return { title: text("title"), author: text("creator"), language: text("language") };
}

const MAIN_PART = "word/document.xml";

/** The main document part, as the package relationships name it. */
function mainPart(zip: ZipPackage): string {
  const doc = zip.xml("_rels/.rels");
  const rel = doc
    ? Array.from(doc.getElementsByTagNameNS("*", "Relationship")).find((node) =>
        (node.getAttribute("Type") ?? "").endsWith("/officeDocument"),
      )
    : undefined;
  const target = rel?.getAttribute("Target");
  return target ? resolvePackagePath("", target) : MAIN_PART;
}

/** The document default language; an East Asian one wins, since that is the text the body is set in. */
function defaultLanguage(styles: Document | null): string | undefined {
  if (!styles) return undefined;
  const defaults = descendants(styles.documentElement, "w", "docDefaults")[0];
  const lang = defaults ? descendants(defaults, "w", "lang")[0] : undefined;
  const eastAsia = attr(lang, "w", "eastAsia");
  if (eastAsia && /^(zh|ja|ko)\b/i.test(eastAsia)) return eastAsia;
  return attr(lang, "w", "val") ?? undefined;
}

export function convertDocx(bytes: Uint8Array): ConvertedDocument {
  const zip = openZipPackage(bytes);
  const part = mainPart(zip);
  // The relationships may be missing, or name a part that is not there.
  const document = zip.xml(part) ?? zip.xml(MAIN_PART);
  const body = document ? descendants(document.documentElement, "w", "body")[0] : undefined;
  if (!body) throw new AppError("book/parse-failed", "The Word document has no body");
  const rels = readRelationships(zip, part);
  const stylesDoc = zip.xml(relatedPart(part, rels, "styles") ?? "word/styles.xml");
  const numberingDoc = zip.xml(relatedPart(part, rels, "numbering") ?? "word/numbering.xml");
  const footnotes = readNotes(zip.xml(relatedPart(part, rels, "footnotes") ?? ""), "footnote");
  const endnotes = readNotes(zip.xml(relatedPart(part, rels, "endnotes") ?? ""), "endnote");
  const converter = new DocxConverter(
    body,
    zip,
    part,
    rels,
    readStyles(stylesDoc),
    readNumbering(numberingDoc),
    footnotes,
    endnotes,
  );
  const bodyHtml = converter.blocks(body);
  const notesHtml = converter.notes();
  const properties = coreProperties(zip);
  return {
    title: properties.title,
    author: properties.author,
    language: properties.language || defaultLanguage(stylesDoc) || inferBookLanguage(body.textContent ?? "") || "und",
    bodyHtml,
    notesHtml,
    style: DOCUMENT_STYLE,
    resources: converter.resources,
  };
}
