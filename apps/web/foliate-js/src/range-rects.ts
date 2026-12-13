// READAWARE: the boxes of what a range holds, for marks drawn over it.
//
// `Range.getClientRects()` also returns the border box of every element the
// range holds whole, beside the boxes of the text inside it. A PDF text-layer
// line is such an element (a pdf.js `<span>`), and so is a paragraph a mark
// runs across, or an `<em>` inside a sentence. Drawn once per box, a line then
// shows twice — a doubled underline, a selection twice as dark, a veil whose
// two windows over one spot fill it again — and a paragraph's box spreads a
// mark over its whole block. A mark belongs on the content itself: the boxes
// of its text, plus the boxes of whole media it holds, which have no text.

/** Elements whose content is drawn, not text: a range holding one whole marks its box. */
const MEDIA = new Set(["img", "svg", "video", "canvas", "iframe", "object", "embed"]);

const isMedia = (node: Node): node is Element =>
  node.nodeType === Node.ELEMENT_NODE && MEDIA.has((node as Element).localName.toLowerCase());

/**
 * The boxes of the text `range` holds — only its part of a text node it
 * starts or ends in — and of each whole media element in it. A range around
 * nothing measurable (an empty element, a collapsed point) falls back to
 * `range.getClientRects()`, so it is still placed somewhere.
 */
export function rangeContentRects(range: Range): DOMRect[] {
  const doc = (range.startContainer.ownerDocument ?? range.startContainer) as Document;
  const root = range.commonAncestorContainer;
  const rects: DOMRect[] = [];
  const piece = doc.createRange();
  const measure = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node as Text;
      const start = node === range.startContainer ? range.startOffset : 0;
      const end = node === range.endContainer ? range.endOffset : text.length;
      if (end <= start) return;
      piece.setStart(text, start);
      piece.setEnd(text, end);
      rects.push(...Array.from(piece.getClientRects()));
    } else if (isMedia(node)) {
      piece.selectNode(node);
      // Only media held whole: one the range merely starts or ends inside is
      // not what it marks.
      if (
        range.compareBoundaryPoints(Range.START_TO_START, piece) <= 0 &&
        range.compareBoundaryPoints(Range.END_TO_END, piece) >= 0
      )
        rects.push(...Array.from((node as Element).getClientRects()));
    }
  };
  if (root.nodeType === Node.TEXT_NODE) measure(root);
  else {
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      // Media are measured as a whole; the text an SVG draws is part of its box.
      acceptNode: (node) =>
        node.parentNode && node.parentNode !== root && isMedia(node.parentNode)
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT,
    });
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!range.intersectsNode(node)) continue;
      measure(node);
    }
  }
  return rects.length ? rects : Array.from(range.getClientRects());
}
