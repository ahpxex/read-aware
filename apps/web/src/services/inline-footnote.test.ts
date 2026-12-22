import { expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { inlineFootnoteAt, isInlineFootnote } from "./inline-footnote";

/** A section document, in a realm of its own as the engine's iframes are. */
const section = (body: string) => new JSDOM(`<!doctype html><body>${body}</body>`).window.document;

test("a click on a note's marker is its note, whichever window the page belongs to", () => {
  const doc = section(
    `<p id="text">Text<img id="marker" class="epub-footnote" zy-footnote=" The aside. " alt="note"><img id="plate"></p>`,
  );
  const marker = doc.getElementById("marker")!;
  expect(inlineFootnoteAt(marker)).toEqual({ marker, text: "The aside." });
  expect(inlineFootnoteAt(doc.getElementById("plate"))).toBeNull();
  expect(inlineFootnoteAt(doc.getElementById("text"))).toBeNull();
});

test("a marker keeping its note in the image's alternative text, and one with nothing to say", () => {
  const doc = section(
    `<img id="alt" class="epub-footnote" alt="Kept in the alt text."><img id="empty" class="epub-footnote" alt=" ">`,
  );
  expect(inlineFootnoteAt(doc.getElementById("alt"))?.text).toBe("Kept in the alt text.");
  expect(isInlineFootnote(doc.getElementById("empty")!)).toBe(true);
  expect(inlineFootnoteAt(doc.getElementById("empty"))).toBeNull();
});

test("a click on no element is no note", () => {
  const doc = section("Text");
  expect(inlineFootnoteAt(null)).toBeNull();
  expect(inlineFootnoteAt(doc)).toBeNull();
  expect(inlineFootnoteAt(doc.body.firstChild)).toBeNull();
});
