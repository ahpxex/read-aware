// READAWARE: what the host sets in among a book's text, such as a translation
// under its paragraph.
//
// An inset stands in the section document, so it takes room, wraps and breaks
// across pages with the text around it, and yet it is no part of the book. Its
// content lives in a shadow tree: whatever reads the document (`textContent`,
// ranges, tree walkers, text extraction, read-aloud, search) finds an empty
// element there. What counts elements instead of reading them skips insets by
// name: CFIs (epubcfi.ts) and the visible range (paginator-geometry.ts). A
// position taken with insets on the page is the position without them.

export const INSET = "foliate-inset";

export const isInset = (node: Node): node is HTMLElement =>
  node.nodeType === 1 && (node as Element).localName === INSET;

/** An empty inset for `doc`, and the shadow tree its content goes into. */
export function createInset(doc: Document): { element: HTMLElement; root: ShadowRoot } {
  // A book's document can be XHTML or HTML; a shadow tree needs an HTML element in both.
  const element = doc.createElementNS("http://www.w3.org/1999/xhtml", INSET) as HTMLElement;
  return { element, root: element.attachShadow({ mode: "open" }) };
}
