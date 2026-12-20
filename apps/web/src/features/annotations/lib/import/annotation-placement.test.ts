import { expect, test } from "bun:test";
import type { BookQuoteMatch, BookQuoteResult } from "@/features/library";
import { hintedSection, placeAnnotations } from "./annotation-placement";
import type { ImportedAnnotation } from "./imported-annotations";

const match = (sectionIndex: number, offset: number): BookQuoteMatch => ({
  range: { bookId: "b", contentVersion: "v", cfi: `epubcfi(/6/${sectionIndex * 2}!/4,/${offset}:0,/${offset}:1)` },
  text: "t",
  sectionIndex,
  offset,
});
const found = (...matches: BookQuoteMatch[]): BookQuoteResult => ({ matches, incomplete: false });

test("a passage found once is placed; one found nowhere or too often is not", () => {
  const a: ImportedAnnotation = { kind: "highlight", quote: "a" };
  const b: ImportedAnnotation = { kind: "highlight", quote: "b" };
  const c: ImportedAnnotation = { kind: "highlight", quote: "c" };
  const d: ImportedAnnotation = { kind: "note", body: "no passage" };
  const placements = placeAnnotations(
    [a, b, c, d],
    new Map([
      [a, found(match(1, 5))],
      [b, found()],
      [c, { matches: [match(1, 1)], incomplete: true }],
    ]),
    [],
  );
  expect(placements.map((placement) => placement.status)).toEqual(["placed", "not-found", "ambiguous", "no-passage"]);
});

test("a named document breaks a tie, but only among the passage's own occurrences", () => {
  const sections = ["OEBPS/Text/ch1.xhtml", "OEBPS/Text/ch2.xhtml", "OEBPS/Text/ch3.xhtml"];
  const kobo: ImportedAnnotation = { kind: "highlight", quote: "x", section: { href: "Text/ch2.xhtml" } };
  const koreader: ImportedAnnotation = { kind: "highlight", quote: "y", section: { index: 2 } };
  const elsewhere: ImportedAnnotation = { kind: "highlight", quote: "z", section: { index: 0 } };
  const placements = placeAnnotations(
    [kobo, koreader, elsewhere],
    new Map([
      [kobo, found(match(0, 1), match(1, 1))],
      [koreader, found(match(1, 1), match(2, 9))],
      [elsewhere, found(match(1, 1), match(2, 9))],
    ]),
    sections,
  );
  expect(placements[0]).toEqual({ status: "placed", match: match(1, 1) });
  expect(placements[1]).toEqual({ status: "placed", match: match(2, 9) });
  expect(placements[2].status).toBe("ambiguous");
  expect(hintedSection({ href: "ch%32.xhtml" }, ["a/ch2.xhtml", "b/ch2.xhtml"])).toBeUndefined();
  expect(hintedSection({ index: 7 }, sections)).toBeUndefined();
});

test("numbered places bracket a repeated passage between placed neighbours, repeatedly", () => {
  const first: ImportedAnnotation = { kind: "highlight", quote: "unique one", position: 100 };
  const repeated: ImportedAnnotation = { kind: "highlight", quote: "the", position: 150 };
  const second: ImportedAnnotation = { kind: "highlight", quote: "again", position: 180 };
  const last: ImportedAnnotation = { kind: "highlight", quote: "unique two", position: 200 };
  const placements = placeAnnotations(
    [first, repeated, second, last],
    new Map([
      [first, found(match(1, 10))],
      [repeated, found(match(0, 3), match(1, 40), match(3, 1))],
      // Only placeable once `repeated` is: between it and `last`.
      [second, found(match(1, 20), match(1, 60), match(4, 0))],
      [last, found(match(2, 0))],
    ]),
    [],
  );
  expect(placements.map((placement) => (placement.status === "placed" ? placement.match.offset : null))).toEqual([
    10, 40, 60, 0,
  ]);
  // Without numbering, the tie stays.
  const plain: ImportedAnnotation = { kind: "highlight", quote: "the" };
  expect(
    placeAnnotations(
      [first, plain],
      new Map([
        [first, found(match(1, 10))],
        [plain, found(match(0, 1), match(2, 1))],
      ]),
      [],
    )[1].status,
  ).toBe("ambiguous");
});
