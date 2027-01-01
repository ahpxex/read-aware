// READAWARE: XML as books have it.
//
// An XML parser gives up at the first mistake, and a book with one is still a
// book. What was written is tried first, so a sound document is read exactly as
// any parser reads it; then the same without the mistakes that have one
// meaning; and only then with its tags put in order. `book_metadata.rs` and
// `fb2_metadata.rs` (crates/store) bear with the same mistakes.

import { MIME, NS } from "./epub-dom.js";
import { BookParseError } from "./errors.js";

export const isBroken = (doc: Document) => doc.querySelector("parsererror") !== null;

/** Prefixes books use and forget to declare. */
const PREFIXES: Record<string, string> = {
  dc: NS.DC,
  dcterms: NS.DCTERMS,
  epub: NS.EPUB,
  // FictionBooks write their links as `l:href`.
  l: NS.XLINK,
  ncx: NS.NCX,
  opf: NS.OPF,
  xlink: NS.XLINK,
  xsi: "http://www.w3.org/2001/XMLSchema-instance",
};

const entityText = (name: string) => {
  const text = new DOMParser().parseFromString(`&${name};`, MIME.HTML).body.textContent ?? "";
  return text.startsWith("&") ? `&amp;${name};` : text;
};

/** Whether XML has room for the character of this number. */
const isCharacter = (code: number) =>
  code === 9 ||
  code === 10 ||
  code === 13 ||
  (code >= 0x20 && code < 0xd800) ||
  (code >= 0xe000 && code < 0xfffe) ||
  (code >= 0x10000 && code <= 0x10ffff);

/** The same XML without the mistakes that have one meaning: characters it may not hold, `&` for itself, HTML's entities, prefixes nobody declared. */
function mendXML(text: string): string {
  const declared = new Set(Array.from(text.matchAll(/\sxmlns:([\w-]+)\s*=/g), ([, prefix]) => prefix));
  const used = new Set(Array.from(text.matchAll(/[\s<]([a-z]+):[\w-]+/g), ([, prefix]) => prefix!));
  const missing = [...used].filter((prefix) => !declared.has(prefix) && Object.hasOwn(PREFIXES, prefix));
  return text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
    .replace(/&#(?:x([\da-f]+)|(\d+));/gi, (written, hex?: string, decimal?: string) =>
      isCharacter(hex ? Number.parseInt(hex, 16) : Number(decimal)) ? written : "",
    )
    .replace(/&(?!#\d+;|#x[\da-f]+;|(?:amp|lt|gt|quot|apos);)(?:([a-z][\da-z]*);)?/gi, (_, name?: string) =>
      name ? entityText(name) : "&amp;",
    )
    .replace(
      /<[a-z_][\w:.-]*(?=[\s/>])/i,
      (root) => root + missing.map((prefix) => ` xmlns:${prefix}="${PREFIXES[prefix]}"`).join(""),
    );
}

const LETTER = String.raw`[\p{L}\p{N}_:.\-]`;
const NAME = String.raw`[\p{L}_]${LETTER}*(?!${LETTER})`;
/** What markup is made of: what is not for the page, an end tag, a start tag, and a `<` that is none of them. */
const MARKUP = new RegExp(
  String.raw`<!--[\s\S]*?(?:-->|$)|<\?[\s\S]*?(?:\?>|$)|<!\[CDATA\[([\s\S]*?)(?:\]\]>|$)|<![a-z][^<>]*>|<\/\s*(${NAME})[^<>]*>|<(${NAME})((?:[^<>"']|"[^"<]*"|'[^'<]*')*?)(\/?)>|<`,
  "giu",
);
/** A run of letters, and its value if it has one: taken whole either way, so that no part of a long one is tried again. */
const ATTRIBUTE = new RegExp(String.raw`(${LETTER}+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+)))?`, "gu");
const NAME_START = /^[\p{L}_]/u;

const escapeText = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** The tags of a start tag's attributes, each once, every prefix declared that `known` has not. */
function attributesOf(name: string, written: string, known: ReadonlySet<string>) {
  const attributes = new Map<string, string>();
  for (const [, key, double, single, bare] of written.matchAll(ATTRIBUTE)) {
    const value = double ?? single ?? bare;
    if (value === undefined || !NAME_START.test(key!)) continue;
    if (!attributes.has(key!)) attributes.set(key!, value.replaceAll('"', "&quot;").replaceAll("<", "&lt;"));
  }
  const own = new Set<string>();
  for (const key of attributes.keys()) if (key.startsWith("xmlns:")) own.add(key.slice(6));
  for (const key of [name, ...attributes.keys()]) {
    const [prefix, local] = key.split(":");
    if (local === undefined || prefix === "xmlns" || prefix === "xml" || own.has(prefix!) || known.has(prefix!))
      continue;
    own.add(prefix!);
    attributes.set(`xmlns:${prefix}`, Object.hasOwn(PREFIXES, prefix!) ? PREFIXES[prefix!]! : `urn:prefix:${prefix}`);
  }
  const news = [...own].some((prefix) => !known.has(prefix));
  return {
    text: Array.from(attributes, ([key, value]) => ` ${key}="${value}"`).join(""),
    declared: news ? new Set([...known, ...own]) : known,
  };
}

/** Elements that end by themselves, as a paragraph ends where the next block begins. By local name. */
export type SelfEnding = { elements: ReadonlySet<string>; before: ReadonlySet<string> };

const localName = (name: string) => name.slice(name.indexOf(":") + 1);

/** No book lies deeper than this; what does is read without its tags. */
const MAX_DEPTH = 1000;

/**
 * XML with its tags in order: an element ends with the one around it, an end
 * that nothing began is dropped, and the file's end is everyone's. What is
 * written after the root's end still belongs to the document.
 */
export function orderTags(text: string, selfEnding?: SelfEnding): string {
  const open: Array<{ name: string; declared: ReadonlySet<string> }> = [];
  /** Where the open elements of each name are, and those that end by themselves. */
  const places = new Map<string, number[]>();
  const ending: number[] = [];
  /** Tags left out for their depth, whose ends are left out too. */
  const left = new Map<string, number>();
  const out: string[] = [];
  const closeTo = (depth: number) => {
    left.clear();
    while (open.length > depth) {
      const { name } = open.pop()!;
      places.get(name)!.pop();
      if (ending.at(-1) === open.length) ending.pop();
      out.push(`</${name}>`);
    }
  };
  const write = (run: string) => {
    if (open.length) out.push(run.replaceAll("]]>", "]]&gt;"));
  };
  let at = 0;
  for (const match of text.matchAll(MARKUP)) {
    const [markup, data, end, start, attributes = "", closed] = match;
    write(text.slice(at, match.index));
    at = match.index + markup.length;
    if (end !== undefined) {
      const skipped = left.get(end);
      if (skipped) left.set(end, skipped - 1);
      else {
        const depth = places.get(end)?.at(-1);
        // The root ends with the file.
        if (depth) closeTo(depth);
      }
    } else if (start !== undefined) {
      const local = localName(start);
      if (ending.length && selfEnding?.before.has(local)) closeTo(ending[0]!);
      const empty = closed !== "" && open.length > 0;
      if (open.length >= MAX_DEPTH) {
        if (!empty) left.set(start, (left.get(start) ?? 0) + 1);
        continue;
      }
      const { text: written, declared } = attributesOf(start, attributes, open.at(-1)?.declared ?? new Set());
      out.push(`<${start}${written}${empty ? "/" : ""}>`);
      if (empty) continue;
      if (!places.has(start)) places.set(start, []);
      places.get(start)!.push(open.length);
      if (open.length && selfEnding?.elements.has(local)) ending.push(open.length);
      open.push({ name: start, declared });
    } else if (data !== undefined) write(escapeText(data));
    else if (markup === "<") write("&lt;");
  }
  write(text.slice(at));
  closeTo(0);
  return out.join("");
}

/** The document `text` holds. */
export function parseXML(text: string, name: string, selfEnding?: SelfEnding): Document {
  // Nothing may stand before an XML declaration, and some files have a line of something else there.
  const source = text.slice(Math.max(0, text.indexOf("<")));
  const parse = (xml: string) => new DOMParser().parseFromString(xml, MIME.XML);
  const doc = parse(source);
  if (!isBroken(doc)) return doc;
  const mended = mendXML(source);
  for (const read of [() => mended, () => orderTags(mended, selfEnding)]) {
    const result = parse(read());
    if (isBroken(result)) continue;
    console.warn(`Mended invalid XML: ${name}`);
    return result;
  }
  throw new BookParseError(`XML parsing error: ${name}\n${doc.querySelector("parsererror")!.textContent}`);
}
