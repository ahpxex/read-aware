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

/** Runs `check` with a document whose text ranges measure as the boxes given to `rangeOver`. */
function withFakeDocument(check) {
  const originalDocument = globalThis.document;
  const originalNode = globalThis.Node;
  try {
    globalThis.document = {
      createElementNS: () => new FakeSvgElement(),
    };
    // The node-type constants rangeContentRects reads.
    globalThis.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3 };
    check();
  } finally {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
    if (originalNode === undefined) delete globalThis.Node;
    else globalThis.Node = originalNode;
  }
}

/** A range over part of one text node: marks are measured by the text they hold, one piece range per text node. */
function rangeOver(rect) {
  const text = {
    nodeType: 3,
    length: 12,
    ownerDocument: {
      createRange: () => ({ setStart() {}, setEnd() {}, getClientRects: () => [rect] }),
    },
  };
  return {
    startContainer: text,
    startOffset: 2,
    endContainer: text,
    endOffset: 9,
    commonAncestorContainer: text,
    getClientRects: () => [],
  };
}

const draw = () => new FakeSvgElement();

describe("foliate overlayer identities", () => {
  test("keeps layers with one hit-test value independently addressable", () => {
    withFakeDocument(() => {
      const overlayer = new Overlayer();
      const range = rangeOver({ left: 10, top: 20, right: 110, bottom: 40 });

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
    });
  });
});

describe("pressing a line drawn past the marked text", () => {
  test("finds its mark under the text, and no farther than the line reaches", () => {
    withFakeDocument(() => {
      const overlayer = new Overlayer();
      overlayer.add("underlined", rangeOver({ left: 10, top: 20, right: 110, bottom: 40 }), draw, { reach: 3 });
      expect(overlayer.hitTest({ x: 20, y: 42 })[0]).toBe("underlined");
      expect(overlayer.hitTest({ x: 20, y: 44 })).toEqual([]);
      expect(overlayer.hitTest({ x: 112, y: 30 })).toEqual([]);
    });
  });

  test("finds it beside a vertical column", () => {
    withFakeDocument(() => {
      const overlayer = new Overlayer();
      const options = { reach: 3, writingMode: "vertical-rl" };
      overlayer.add("underlined", rangeOver({ left: 10, top: 20, right: 30, bottom: 220 }), draw, options);
      expect(overlayer.hitTest({ x: 32, y: 100 })[0]).toBe("underlined");
      expect(overlayer.hitTest({ x: 20, y: 222 })).toEqual([]);
    });
  });

  test("gives way to the marked words of the next line", () => {
    withFakeDocument(() => {
      const overlayer = new Overlayer();
      overlayer.add("next line", rangeOver({ left: 10, top: 41, right: 110, bottom: 61 }), draw, {});
      overlayer.add("underlined", rangeOver({ left: 10, top: 20, right: 110, bottom: 40 }), draw, { reach: 3 });
      expect(overlayer.hitTest({ x: 20, y: 42 })[0]).toBe("next line");
    });
  });
});
