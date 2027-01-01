/**
 * OpenDocument text (.odt) documents as a converted HTML body.
 *
 * Reads `content.xml` with the automatic and common styles it names (from
 * `content.xml` and `styles.xml`) for headings, lists and character
 * formatting, `meta.xml` for the title, author and language, and the
 * pictures the body embeds. Page layout, generated indexes and tracked
 * changes have no place in reflowable reading and are left out.
 */
import { AppError } from "@read-aware/core";
import { decodeEntryText } from "@foliate/entry-text";
import { parseXML } from "@foliate/xml-document";
import { inferBookLanguage } from "./book-language";
import {
  noteHtml,
  noteReferenceHtml,
  resourceSrc,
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
  office: "urn:oasis:names:tc:opendocument:xmlns:office:1.0",
  text: "urn:oasis:names:tc:opendocument:xmlns:text:1.0",
  table: "urn:oasis:names:tc:opendocument:xmlns:table:1.0",
  draw: "urn:oasis:names:tc:opendocument:xmlns:drawing:1.0",
  style: "urn:oasis:names:tc:opendocument:xmlns:style:1.0",
  fo: "urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0",
  svg: "urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0",
  xlink: "http://www.w3.org/1999/xlink",
  meta: "urn:oasis:names:tc:opendocument:xmlns:meta:1.0",
  dc: "http://purl.org/dc/elements/1.1/",
} as const;

type Namespace = keyof typeof NS;

const is = (node: Element, ns: Namespace, name: string): boolean =>
  node.namespaceURI === NS[ns] && node.localName === name;
const childElements = (element: Element) => Array.from(element.children);
const child = (element: Element | null | undefined, ns: Namespace, name: string) =>
  element ? (childElements(element).find((node) => is(node, ns, name)) ?? null) : null;
const attr = (element: Element | null | undefined, ns: Namespace, name: string) =>
  element?.getAttributeNS(NS[ns], name) || null;

/** A paragraph or heading, wherever in an element it is, but not those inside another. */
const paragraphsIn = (element: Element): Element[] =>
  childElements(element).flatMap((node) =>
    is(node, "text", "p") || is(node, "text", "h")
      ? [node]
      : NOT_TEXT.some(([ns, name]) => is(node, ns, name))
        ? []
        : paragraphsIn(node),
  );

/**
 * What holds words that are not the text's: comments, tracked changes, forms,
 * and indexes, which repeat the headings the reader's own contents show.
 */
const NOT_TEXT: readonly [Namespace, string][] = [
  ["office", "annotation"],
  ["office", "forms"],
  ["text", "tracked-changes"],
  ["text", "table-of-content"],
  ["text", "illustration-index"],
  ["text", "table-index"],
  ["text", "object-index"],
  ["text", "user-index"],
  ["text", "alphabetical-index"],
  ["text", "bibliography"],
];

// --- Styles -----------------------------------------------------------------

type Style = {
  displayName: string;
  parent: string | null;
  format: InlineFormat;
  alignment: Alignment;
  outlineLevel: number | null;
};

type ListLevel = { ordered: boolean; type: string | null; start: number };

function textFormat(properties: Element | null): InlineFormat {
  if (!properties) return {};
  const format: InlineFormat = {};
  const weight = attr(properties, "fo", "font-weight");
  if (weight) format.bold = weight === "bold" || Number(weight) >= 600;
  const fontStyle = attr(properties, "fo", "font-style");
  if (fontStyle) format.italic = fontStyle === "italic" || fontStyle === "oblique";
  const underline = attr(properties, "style", "text-underline-style");
  if (underline) format.underline = underline !== "none";
  const strike = attr(properties, "style", "text-line-through-style");
  if (strike) format.strike = strike !== "none";
  const variant = attr(properties, "fo", "font-variant");
  if (variant) format.smallCaps = variant === "small-caps";
  const position = attr(properties, "style", "text-position");
  if (position) {
    const offset = position.split(/\s+/)[0]!;
    const raised = offset === "super" || (offset.endsWith("%") && parseFloat(offset) > 0);
    const lowered = offset === "sub" || (offset.endsWith("%") && parseFloat(offset) < 0);
    format.superscript = raised;
    format.subscript = lowered;
  }
  return format;
}

function alignmentOf(properties: Element | null): Alignment {
  switch (attr(properties, "fo", "text-align")) {
    case "center":
      return "center";
    case "end":
    case "right":
      return "right";
    case "justify":
      return "justify";
    default:
      return null;
  }
}

function readStyles(docs: readonly (Document | null)[]) {
  const styles = new Map<string, Style>();
  const lists = new Map<string, Map<number, ListLevel>>();
  for (const doc of docs) {
    if (!doc) continue;
    for (const style of Array.from(doc.getElementsByTagNameNS(NS.style, "style"))) {
      const name = attr(style, "style", "name");
      if (!name) continue;
      const level = attr(style, "style", "default-outline-level");
      styles.set(name, {
        displayName: attr(style, "style", "display-name") ?? name.replace(/_20_/g, " "),
        parent: attr(style, "style", "parent-style-name"),
        format: textFormat(child(style, "style", "text-properties")),
        alignment: alignmentOf(child(style, "style", "paragraph-properties")),
        outlineLevel: level ? Number(level) || null : null,
      });
    }
    for (const listStyle of Array.from(doc.getElementsByTagNameNS(NS.text, "list-style"))) {
      const name = attr(listStyle, "style", "name");
      if (!name) continue;
      const levels = new Map<number, ListLevel>();
      for (const level of childElements(listStyle)) {
        const depth = Number(attr(level, "text", "level") ?? 1) || 1;
        if (is(level, "text", "list-level-style-number")) {
          const format = attr(level, "style", "num-format") ?? "1";
          levels.set(depth, {
            // An empty number format is an unnumbered level.
            ordered: format !== "",
            type: ["a", "A", "i", "I"].includes(format) ? format : null,
            start: Number(attr(level, "text", "start-value") ?? 1) || 1,
          });
        } else {
          levels.set(depth, { ordered: false, type: null, start: 1 });
        }
      }
      lists.set(name, levels);
    }
  }
  return { styles, lists };
}

// --- Conversion -----------------------------------------------------------------

class OdtConverter {
  readonly resources: DocumentResource[] = [];
  private readonly resourceIndex = new Map<string, number>();
  private readonly notes: string[] = [];
  private noteCount = { footnote: 0, endnote: 0 };

  constructor(
    /** None for a document that is one XML file, with its pictures in it. */
    private readonly zip: ZipPackage | null,
    private readonly styles: Map<string, Style>,
    private readonly lists: Map<string, Map<number, ListLevel>>,
  ) {}

  private chain(name: string | null): Style[] {
    const chain: Style[] = [];
    const seen = new Set<string>();
    let current = name;
    while (current && !seen.has(current)) {
      seen.add(current);
      const style = this.styles.get(current);
      if (!style) break;
      chain.push(style);
      current = style.parent;
    }
    return chain;
  }

  private format(name: string | null): InlineFormat {
    const merged: InlineFormat = {};
    for (const style of this.chain(name)) {
      for (const [key, value] of Object.entries(style.format) as Array<[keyof InlineFormat, never]>) {
        if (merged[key] === undefined && value !== undefined) merged[key] = value;
      }
    }
    return merged;
  }

  blocks(container: Element): string {
    let html = "";
    for (const element of childElements(container)) html += this.block(element);
    return html;
  }

  private block(element: Element): string {
    if (is(element, "text", "p") || is(element, "text", "h")) return this.paragraph(element);
    if (is(element, "text", "list")) return this.list(element, null, 0);
    if (is(element, "text", "numbered-paragraph")) {
      const style = attr(element, "text", "style-name");
      const depth = Number(attr(element, "text", "level") ?? 1) || 1;
      const inner = childElements(element)
        .map((node) => this.block(node))
        .join("");
      return this.listOpen(style, depth, null) + `<li>${inner}</li>` + this.listClose(style, depth);
    }
    if (is(element, "table", "table")) return this.table(element);
    if (is(element, "text", "section")) return this.blocks(element);
    if (NOT_TEXT.some(([ns, name]) => is(element, ns, name))) return "";
    if (is(element, "draw", "frame") || is(element, "draw", "a")) {
      const box = child(element, "draw", "text-box");
      const inline = this.inline([element], {});
      const shown = hasVisibleContent(inline) ? `<p>${inline}</p>` : "";
      const content = box ? this.blocks(box) : "";
      return shown + (content ? `<div class="textbox">${content}</div>` : "");
    }
    // Shapes with text in them, and whatever else wraps blocks.
    if (!paragraphsIn(element).length) return "";
    const content = this.blocks(element);
    return element.namespaceURI === NS.draw ? `<div class="textbox">${content}</div>` : content;
  }

  private paragraph(element: Element): string {
    const styleName = attr(element, "text", "style-name");
    const chain = this.chain(styleName);
    // An undefined style still names its role (`Title`, `Quotations`) by its encoded name.
    const display = (
      chain.length ? chain.map((style) => style.displayName) : [styleName?.replace(/_20_/g, " ") ?? ""]
    ).map((name) => name.trim().toLowerCase());
    const alignment = chain.find((style) => style.alignment)?.alignment ?? null;
    const inline = this.inline(Array.from(element.childNodes), this.format(styleName), element);
    if (!hasVisibleContent(inline)) {
      // Empty paragraphs are spacing; anchors in them still need a home.
      return inline.match(/<a id="[^"]*"><\/a>/g)?.join("") ?? "";
    }
    if (is(element, "text", "h")) {
      const level = Number(attr(element, "text", "outline-level") ?? 1) || 1;
      return paragraphHtml(`h${Math.min(Math.max(level, 1), 6)}`, inline, alignment);
    }
    if (display[0] === "title") return paragraphHtml("h1", inline, alignment);
    if (display[0] === "subtitle") return paragraphHtml("p", inline, alignment, "subtitle");
    const outline = chain.find((style) => style.outlineLevel !== null)?.outlineLevel;
    if (outline) return paragraphHtml(`h${Math.min(outline, 6)}`, inline, alignment);
    if (display.some((name) => name === "quotations" || name === "block text" || name === "quote"))
      return `<blockquote>${paragraphHtml("p", inline, alignment)}</blockquote>`;
    return paragraphHtml("p", inline, alignment);
  }

  private listLevel(style: string | null, depth: number): ListLevel {
    return (style ? this.lists.get(style)?.get(depth) : undefined) ?? { ordered: false, type: null, start: 1 };
  }

  private listOpen(style: string | null, depth: number, start: number | null): string {
    const level = this.listLevel(style, depth);
    if (!level.ordered) return "<ul>";
    const first = start ?? level.start;
    return `<ol${first !== 1 ? ` start="${first}"` : ""}${level.type ? ` type="${level.type}"` : ""}>`;
  }

  private listClose(style: string | null, depth: number): string {
    return this.listLevel(style, depth).ordered ? "</ol>" : "</ul>";
  }

  /** A nested list without a style of its own continues its parent's list style one level down. */
  private list(element: Element, inherited: string | null, parentDepth: number): string {
    const style = attr(element, "text", "style-name") ?? inherited;
    const depth = parentDepth + 1;
    const items = childElements(element).filter(
      (node) => is(node, "text", "list-item") || is(node, "text", "list-header"),
    );
    const firstStart = items[0] ? attr(items[0], "text", "start-value") : null;
    let html = this.listOpen(style, depth, firstStart ? Number(firstStart) || 1 : null);
    for (const item of items) {
      const inner = childElements(item)
        .map((node) => (is(node, "text", "list") ? this.list(node, style, depth) : this.block(node)))
        .join("");
      // A list header is an unnumbered entry.
      html += is(item, "text", "list-header") ? `<li style="list-style: none">${inner}</li>` : `<li>${inner}</li>`;
    }
    return html + this.listClose(style, depth);
  }

  private inline(nodes: readonly Node[], base: InlineFormat, paragraph?: Element): string {
    const segments: InlineSegment[] = [];
    const visit = (node: Node, format: InlineFormat) => {
      if (node.nodeType === 3) {
        // XML whitespace inside ODF paragraphs is significant only as single spaces.
        const value = (node.textContent ?? "").replace(/[\t\n\r ]+/g, " ");
        if (value) segments.push({ html: escapeHtml(value), format });
        return;
      }
      if (node.nodeType !== 1) return;
      const element = node as Element;
      if (is(element, "text", "span")) {
        const own = this.format(attr(element, "text", "style-name"));
        const merged = { ...format };
        for (const [key, value] of Object.entries(own) as Array<[keyof InlineFormat, never]>)
          if (value !== undefined) merged[key] = value;
        element.childNodes.forEach((inner) => visit(inner, merged));
      } else if (is(element, "text", "a")) {
        const raw = attr(element, "xlink", "href") ?? "";
        const href = raw.startsWith("#") ? `#${anchorId(safeDecode(raw.slice(1)))}` : safeHref(raw);
        element.childNodes.forEach((inner) => visit(inner, { ...format, href: href ?? format.href }));
      } else if (is(element, "text", "s")) {
        const count = Number(attr(element, "text", "c") ?? 1) || 1;
        segments.push({ html: " ".repeat(Math.min(count, 64)), format });
      } else if (is(element, "text", "tab")) {
        segments.push({ html: "\t", format });
      } else if (is(element, "text", "line-break")) {
        segments.push({ html: "<br>", format: null });
      } else if (is(element, "text", "bookmark") || is(element, "text", "bookmark-start")) {
        const name = attr(element, "text", "name");
        if (name) segments.push({ html: `<a id="${escapeHtml(anchorId(name))}"></a>`, format: null });
      } else if (is(element, "text", "note")) {
        segments.push({ html: this.note(element), format: null });
      } else if (is(element, "text", "ruby")) {
        const base = this.inline(Array.from(child(element, "text", "ruby-base")?.childNodes ?? []), format);
        const annotation = escapeHtml(child(element, "text", "ruby-text")?.textContent ?? "");
        segments.push({ html: `<ruby>${base}<rt>${annotation}</rt></ruby>`, format: null });
      } else if (is(element, "draw", "frame")) {
        const image = this.image(element);
        if (image) segments.push({ html: image, format: null });
        const box = child(element, "draw", "text-box");
        if (box && paragraph) this.box(box, segments);
      } else if (is(element, "draw", "a")) {
        const href = safeHref(attr(element, "xlink", "href"));
        const inner = this.inline(Array.from(element.childNodes), format);
        segments.push({ html: href ? `<a href="${escapeHtml(href)}">${inner}</a>` : inner, format: null });
      } else if (
        is(element, "office", "annotation") ||
        is(element, "office", "annotation-end") ||
        is(element, "text", "soft-page-break") ||
        is(element, "text", "change") ||
        is(element, "text", "change-start") ||
        is(element, "text", "change-end") ||
        is(element, "text", "hidden-text") ||
        is(element, "text", "bookmark-end") ||
        is(element, "text", "reference-mark-end")
      ) {
        // Comments, layout marks and tracked changes carry no reading text.
      } else if (element.namespaceURI === NS.draw) {
        // A drawing shows here for the words in it.
        this.box(element, segments);
      } else {
        // Fields (dates, page refs, sequence numbers) and other text containers show their text.
        element.childNodes.forEach((inner) => visit(inner, format));
      }
    };
    nodes.forEach((node) => visit(node, base));
    return renderInline(segments);
  }

  private box(element: Element, segments: InlineSegment[]) {
    const html = this.inlineBlocks(element);
    if (html) segments.push({ html: `<span class="textbox">${html}</span>`, format: null });
  }

  /** A text box's paragraphs inside running text: line breaks keep them apart without block markup. */
  private inlineBlocks(box: Element): string {
    return paragraphsIn(box)
      .map((node) => this.inline(Array.from(node.childNodes), this.format(attr(node, "text", "style-name"))))
      .filter(hasVisibleContent)
      .join("<br>");
  }

  private note(element: Element): string {
    const kind = attr(element, "text", "note-class") === "endnote" ? "endnote" : "footnote";
    this.noteCount[kind]++;
    const id = `${kind}-${this.noteCount[kind]}`;
    // The citation text is a cached rendering; only an author's custom mark (`text:label`) is authoritative.
    const citation = child(element, "text", "note-citation");
    const label = attr(citation, "text", "label") || String(this.noteCount[kind]);
    const body = child(element, "text", "note-body");
    this.notes.push(noteHtml(id, kind, label, body ? this.blocks(body) : ""));
    return noteReferenceHtml(id, label);
  }

  private image(frame: Element): string | null {
    const image = child(frame, "draw", "image");
    const href = attr(image, "xlink", "href");
    const index = this.embedded(image) ?? this.packaged(href);
    if (index === null) return null;
    const alt = child(frame, "svg", "title")?.textContent ?? child(frame, "svg", "desc")?.textContent ?? "";
    const width = lengthInPixels(attr(frame, "svg", "width"));
    return `<img src="${resourceSrc(index)}" alt="${escapeHtml(alt.trim())}"${width ? ` width="${width}"` : ""}>`;
  }

  /** A picture of the package, by its place in `resources`. */
  private packaged(href: string | null): number | null {
    const zip = this.zip;
    if (!zip || !href || /^[a-z][a-z0-9+.-]*:/i.test(href)) return null;
    const path = resolvePackagePath("", href);
    // The declared `draw:mime-type` is the file's claim; the type comes from the extension allow-list.
    const mime = displayableImageType(path);
    if (!mime || !zip.has(path)) return null;
    let index = this.resourceIndex.get(path);
    if (index === undefined) {
      index = this.resources.length;
      this.resourceIndex.set(path, index);
      this.resources.push({ mime, read: async () => zip.read(path) ?? new Uint8Array() });
    }
    return index;
  }

  /** A picture written into the document itself. */
  private embedded(image: Element | null): number | null {
    const data = child(image, "office", "binary-data")?.textContent?.replace(/\s+/g, "");
    const mime = data ? base64ImageType(data) : null;
    if (!data || !mime) return null;
    this.resources.push({
      mime,
      read: async () => {
        try {
          return Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
        } catch (cause) {
          throw new AppError("book/parse-failed", "A picture of the document is damaged", { cause });
        }
      },
    });
    return this.resources.length - 1;
  }

  private table(table: Element): string {
    let html = "";
    const rows = (container: Element, header: boolean) => {
      for (const node of childElements(container)) {
        if (is(node, "table", "table-header-rows")) rows(node, true);
        else if (is(node, "table", "table-rows") || is(node, "table", "table-row-group")) rows(node, header);
        else if (is(node, "table", "table-row")) {
          const cells = childElements(node)
            .map((cell) => {
              if (!is(cell, "table", "table-cell")) return "";
              const tag = header ? "th" : "td";
              const columns = Number(attr(cell, "table", "number-columns-spanned") ?? 1) || 1;
              const rowsSpanned = Number(attr(cell, "table", "number-rows-spanned") ?? 1) || 1;
              const span = `${columns > 1 ? ` colspan="${columns}"` : ""}${rowsSpanned > 1 ? ` rowspan="${rowsSpanned}"` : ""}`;
              const repeat = Math.min(Number(attr(cell, "table", "number-columns-repeated") ?? 1) || 1, 64);
              return `<${tag}${span}>${this.blocks(cell)}</${tag}>`.repeat(repeat);
            })
            .join("");
          html += `<tr>${cells}</tr>`;
        }
      }
    };
    rows(table, false);
    return `<table><tbody>${html}</tbody></table>`;
  }

  notesHtml(): string {
    return this.notes.join("");
  }
}

/** The type of a picture in base64, by how the formats begin. */
function base64ImageType(data: string): string | null {
  if (data.startsWith("iVBORw0KGgo")) return "image/png";
  if (data.startsWith("/9j/")) return "image/jpeg";
  if (data.startsWith("R0lGOD")) return "image/gif";
  return null;
}

const safeDecode = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    // A literal `%` in a bookmark name is not an escape.
    return value;
  }
};

/** An ODF length (`2.5in`, `4cm`, `120px`) in CSS pixels; null when it has no usable unit. */
function lengthInPixels(value: string | null): number | null {
  const match = /^([\d.]+)(in|cm|mm|pt|pc|px)$/.exec(value ?? "");
  if (!match) return null;
  const amount = Number(match[1]);
  const perUnit = { in: 96, cm: 96 / 2.54, mm: 96 / 25.4, pt: 96 / 72, pc: 16, px: 1 }[match[2] as "in"];
  const pixels = Math.round(amount * perUnit);
  return pixels >= 1 ? pixels : null;
}

function readMeta(doc: Document | null) {
  const text = (ns: Namespace, name: string) =>
    doc?.getElementsByTagNameNS(NS[ns], name)[0]?.textContent?.trim() || undefined;
  return {
    title: text("dc", "title"),
    author: text("dc", "creator") ?? text("meta", "initial-creator"),
    language: text("dc", "language"),
  };
}

/** The default paragraph language, preferring the Asian one when set: that is the text the body is set in. */
function defaultLanguage(styles: Document | null): string | undefined {
  if (!styles) return undefined;
  for (const style of Array.from(styles.getElementsByTagNameNS(NS.style, "default-style"))) {
    if (attr(style, "style", "family") !== "paragraph") continue;
    const properties = child(style, "style", "text-properties");
    const asian = attr(properties, "style", "language-asian");
    if (asian && /^(zh|ja|ko)$/.test(asian)) {
      const country = attr(properties, "style", "country-asian");
      return country ? `${asian}-${country}` : asian;
    }
    const language = attr(properties, "fo", "language");
    if (language && language !== "none") {
      const country = attr(properties, "fo", "country");
      return country && country !== "none" ? `${language}-${country}` : language;
    }
  }
  return undefined;
}

export function convertOdt(bytes: Uint8Array): ConvertedDocument {
  // OpenDocument may also be one XML file with everything in it.
  const zip = bytes[0] === 0x50 && bytes[1] === 0x4b ? openZipPackage(bytes) : null;
  const flat = zip ? null : parseXML(decodeEntryText(bytes), "document");
  const content = zip ? zip.xml("content.xml") : flat;
  const body = content?.getElementsByTagNameNS(NS.office, "text")[0];
  if (!content || !body) throw new AppError("book/parse-failed", "The OpenDocument file has no text body");
  const stylesDoc = zip ? zip.xml("styles.xml") : flat;
  const { styles, lists } = readStyles([stylesDoc, content]);
  const converter = new OdtConverter(zip, styles, lists);
  const bodyHtml = converter.blocks(body);
  const meta = readMeta(zip ? zip.xml("meta.xml") : flat);
  return {
    title: meta.title,
    author: meta.author,
    language: meta.language || defaultLanguage(stylesDoc) || inferBookLanguage(body.textContent ?? "") || "und",
    bodyHtml,
    notesHtml: converter.notesHtml(),
    style: DOCUMENT_STYLE,
    resources: converter.resources,
  };
}
