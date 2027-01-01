// READAWARE: how the documents of an EPUB, and the chapters of a KF8 book, are read, whatever state they are in.
//
// Few books are as strict as their format. What no browser would take as XML
// (an entity without a DTD, a bare `&`, a tag left open) is read the way other
// readers read it; `xml-document.ts` mends the package's own documents. The
// page a reader sees and the detached document that search, positions and the
// book's text work on are parsed here, so a place in one is the same in the other.

import { MIME, NS } from "./epub-dom.js";
import { isBroken } from "./xml-document.js";

/** Elements whose start tag takes what follows for their own text, or for what shows only when they cannot. */
const SWALLOWS =
  "audio|canvas|iframe|noembed|noframes|noscript|object|script|select|style|template|textarea|title|video|xmp";
const CLOSES_ITSELF = new RegExp(`<(${SWALLOWS})\\b((?:[^<>"']|"[^"<]*"|'[^'<]*')*)/>`, "gi");

/**
 * As HTML. There a tag cannot close itself: `<title/>` opens a title that runs
 * to the end of the file, with the chapter in it, and is closed here first.
 */
export const parseHTML = (text: string) =>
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
    console.warn(`Parsing invalid XHTML as HTML: ${name}`);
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
