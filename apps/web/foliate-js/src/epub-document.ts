// READAWARE: how an EPUB's documents are read, whatever state they are in.
//
// Few books are as strict as their format. What no browser would take as XML
// (an entity without a DTD, a bare `&`, a tag left open) is read the way other
// readers read it; a package is mended where the mistake has one meaning. The
// page a reader sees and the detached document that search, positions and the
// book's text work on are parsed here, so a place in one is the same in the other.

import { MIME, NS } from "./epub-dom.js";

/** Elements whose start tag takes what follows for their own text, or for what shows only when they cannot. */
const SWALLOWS =
  "audio|canvas|iframe|noembed|noframes|noscript|object|script|select|style|template|textarea|title|video|xmp";
const CLOSES_ITSELF = new RegExp(`<(${SWALLOWS})\\b((?:[^<>"']|"[^"]*"|'[^']*')*)/>`, "gi");

const isBroken = (doc: Document) => doc.querySelector("parsererror") !== null;

/**
 * As HTML. There a tag cannot close itself: `<title/>` opens a title that runs
 * to the end of the file, with the chapter in it, and is closed here first.
 */
const parseHTML = (text: string) =>
  new DOMParser().parseFromString(text.replace(CLOSES_ITSELF, "<$1$2></$1>"), MIME.HTML);

/** A document of the reading order, or one a page embeds, with a body to lay out. `type` is how it was read. */
export function parseContentDocument(
  text: string,
  mediaType: string,
  name: string,
): { doc: Document; type: "application/xhtml+xml" | "text/html" | "image/svg+xml" } {
  if (mediaType === MIME.SVG) return { doc: new DOMParser().parseFromString(text, MIME.SVG), type: MIME.SVG };
  if (mediaType === MIME.HTML) return { doc: parseHTML(text), type: MIME.HTML };
  const doc = new DOMParser().parseFromString(text, MIME.XHTML);
  const root = doc.documentElement;
  if (isBroken(doc) || root.localName !== "html" || root.namespaceURI !== NS.XHTML) {
    console.warn(`Parsing invalid EPUB XHTML as HTML: ${name}`);
    return { doc: parseHTML(text), type: MIME.HTML };
  }
  // Only an HTML parser makes up for a body that is not there.
  if (!doc.body) {
    const body = doc.createElementNS(NS.XHTML, "body");
    body.append(...Array.from(root.childNodes).filter((node) => (node as Element).localName !== "head"));
    root.append(body);
  }
  return { doc, type: MIME.XHTML };
}

/** The page of a picture that stands in the reading order by itself. */
export function picturePage(name: string, svg?: string): string {
  const page = new DOMParser().parseFromString(
    `<html xmlns="${NS.XHTML}"><head><title></title></head><body></body></html>`,
    MIME.XHTML,
  );
  const drawing = svg === undefined ? null : new DOMParser().parseFromString(svg, MIME.SVG);
  // Inline, for the pictures it refers to: an image may load none.
  if (drawing && !isBroken(drawing)) page.body.append(page.adoptNode(drawing.documentElement));
  else {
    const image = page.createElementNS(NS.XHTML, "img");
    image.setAttribute("src", encodeURIComponent(name.slice(name.lastIndexOf("/") + 1)));
    image.setAttribute("alt", "");
    page.body.append(image);
  }
  return new XMLSerializer().serializeToString(page);
}

/** Prefixes packages use and forget to declare. */
const PREFIXES: Record<string, string> = {
  dc: NS.DC,
  dcterms: NS.DCTERMS,
  epub: NS.EPUB,
  ncx: NS.NCX,
  opf: NS.OPF,
  xlink: NS.XLINK,
  xsi: "http://www.w3.org/2001/XMLSchema-instance",
};

const entityText = (name: string) => {
  const text = new DOMParser().parseFromString(`&${name};`, MIME.HTML).body.textContent ?? "";
  return text.startsWith("&") ? `&amp;${name};` : text;
};

/** The same XML without the mistakes that have one meaning: characters it may not hold, `&` for itself, HTML's entities, prefixes nobody declared. */
function mendXML(text: string): string {
  const declared = new Set(Array.from(text.matchAll(/\sxmlns:([\w-]+)\s*=/g), ([, prefix]) => prefix));
  const used = new Set(Array.from(text.matchAll(/[\s<]([a-z]+):[\w-]+/g), ([, prefix]) => prefix!));
  const missing = [...used].filter((prefix) => !declared.has(prefix) && PREFIXES[prefix]);
  return (
    text
      // The characters XML forbids.
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
      .replace(/&(?!#\d+;|#x[\da-f]+;|(?:amp|lt|gt|quot|apos);)(?:([a-z][\da-z]*);)?/gi, (_, name?: string) =>
        name ? entityText(name) : "&amp;",
      )
      .replace(
        /<[a-z_][\w:.-]*(?=[\s/>])/i,
        (root) => root + missing.map((prefix) => ` xmlns:${prefix}="${PREFIXES[prefix]}"`).join(""),
      )
  );
}

/** A document of the package itself: its container, its metadata, its navigation. */
export function parsePackageDocument(text: string, name: string): Document {
  // Nothing may stand before an XML declaration.
  const source = text.trimStart();
  const doc = new DOMParser().parseFromString(source, MIME.XML);
  if (!isBroken(doc)) return doc;
  const mended = new DOMParser().parseFromString(mendXML(source), MIME.XML);
  if (isBroken(mended)) throw new Error(`XML parsing error: ${name}\n${doc.querySelector("parsererror")!.textContent}`);
  console.warn(`Mended invalid XML: ${name}`);
  return mended;
}
