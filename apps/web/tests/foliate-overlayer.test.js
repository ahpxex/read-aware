import { describe, expect, test } from "bun:test";
import { Overlayer } from "../public/foliate-js/overlayer.js";

class FakeSvgElement {
  style = {};
  children = [];

  append(...elements) {
    this.children.push(...elements);
  }

  removeChild(element) {
    const index = this.children.indexOf(element);
    if (index >= 0) this.children.splice(index, 1);
  }

  getRootNode() {
    return this;
  }
}

describe("foliate overlayer identities", () => {
  test("keeps layers with one hit-test value independently addressable", () => {
    const originalDocument = globalThis.document;
    const originalNode = globalThis.Node;
    try {
      globalThis.document = {
        createElementNS: () => new FakeSvgElement(),
      };
      // The node-type constants rangeContentRects reads.
      globalThis.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3 };
      const overlayer = new Overlayer();
      const rect = { left: 10, top: 20, right: 110, bottom: 40 };
      // A range over part of one text node: marks are measured by the text
      // they hold, one piece range per text node.
      const text = {
        nodeType: 3,
        length: 12,
        ownerDocument: {
          createRange: () => ({ setStart() {}, setEnd() {}, getClientRects: () => [rect] }),
        },
      };
      const range = {
        startContainer: text,
        startOffset: 2,
        endContainer: text,
        endOffset: 9,
        commonAncestorContainer: text,
        getClientRects: () => [],
      };
      const draw = () => new FakeSvgElement();

      overlayer.add("saved-mark", range, draw, {}, "shared-cfi");
      overlayer.add("navigator", range, draw, {}, "shared-cfi");
      overlayer.add("temporary-emphasis", range, draw, {}, null);

      expect(overlayer.element.children).toHaveLength(3);
      expect(overlayer.hitTest({ x: 20, y: 30 })[0]).toBe("shared-cfi");

      overlayer.remove("navigator");
      expect(overlayer.element.children).toHaveLength(2);
      expect(overlayer.hitTest({ x: 20, y: 30 })[0]).toBe("shared-cfi");
      overlayer.redraw();
      expect(overlayer.hitTest({ x: 20, y: 30 })[0]).toBe("shared-cfi");
      overlayer.remove("saved-mark");
      expect(overlayer.hitTest({ x: 20, y: 30 })).toEqual([]);
    } finally {
      if (originalDocument === undefined) delete globalThis.document;
      else globalThis.document = originalDocument;
      if (originalNode === undefined) delete globalThis.Node;
      else globalThis.Node = originalNode;
    }
  });
});
