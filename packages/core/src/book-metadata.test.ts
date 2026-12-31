import { describe, expect, test } from "bun:test";
import {
  authorOrderKey,
  checkedExtensionValue,
  checkedMetadataFields,
  checkedRating,
  checkedTagName,
  isCoreMetadataField,
  isValidMetadataFieldKey,
  metadataFieldNamespace,
  normalizeBookMetadataListQuery,
  normalizeCoreMetadataValue,
  normalizeIsbn,
  resolvedMetadataValue,
  tagKey,
} from "./book-metadata";

const field = (key: string, value: unknown) => normalizeCoreMetadataValue(key as "subtitle", value);

describe("tags and ratings", () => {
  test("a tag is 1 to 64 characters, counted as the reader sees them", () => {
    expect(checkedTagName("  Science   fiction ")).toBe("Science fiction");
    expect(checkedTagName("x".repeat(64))).toHaveLength(64);
    expect(checkedTagName("📚".repeat(64))).toBe("📚".repeat(64));
    for (const name of ["", "  ", "x".repeat(65), "📚".repeat(65)]) expect(() => checkedTagName(name)).toThrow();
  });

  test("one tag, however it is typed", () => {
    expect(tagKey(" Science  FICTION")).toBe(tagKey("science fiction"));
    expect(tagKey("Cafe\u0301")).toBe(tagKey("CAF\u00c9"));
    expect(tagKey("science")).not.toBe(tagKey("science fiction"));
  });

  test("a rating is half a star to five, in half stars", () => {
    for (const rating of [null, 0.5, 1, 4.5, 5]) expect(checkedRating(rating)).toBe(rating);
    for (const rating of [0, 0.25, 4.75, 5.5, -1, Number.NaN, Number.POSITIVE_INFINITY])
      expect(() => checkedRating(rating)).toThrow();
  });
});

describe("fields", () => {
  test("a key is a standard name or a plugin's own", () => {
    for (const key of ["subtitle", "a".repeat(64), "goodreads.shelf", `${"p".repeat(64)}.${"k".repeat(64)}`])
      expect(isValidMetadataFieldKey(key), key).toBe(true);
    for (const key of [
      "",
      "Subtitle",
      "a".repeat(65),
      ".shelf",
      "goodreads.",
      "Good.shelf",
      "p.a.b",
      `p.${"k".repeat(65)}`,
    ])
      expect(isValidMetadataFieldKey(key), key).toBe(false);
    expect(metadataFieldNamespace("goodreads.shelf")).toBe("goodreads");
    expect(metadataFieldNamespace("subtitle")).toBeNull();
    expect(isCoreMetadataField("authors")).toBe(true);
    expect(isCoreMetadataField("goodreads.shelf")).toBe(false);
  });

  test("text is trimmed, bounded, and nothing when blank", () => {
    for (const key of ["subtitle", "authorSort", "series", "publisher", "language"]) {
      expect(field(key, "  Dune ")).toBe("Dune");
      expect(field(key, "  ")).toBeNull();
      expect(field(key, null)).toBeNull();
      expect(field(key, "x".repeat(2000))).toHaveLength(2000);
      expect(() => field(key, "x".repeat(2001))).toThrow();
      expect(() => field(key, 7)).toThrow();
    }
    expect(field("description", "x".repeat(20000))).toHaveLength(20000);
    expect(() => field("description", "x".repeat(20001))).toThrow();
  });

  test("a publication date is a year, a month or a day", () => {
    for (const date of ["1965", "1965-08", "1965-12-31"]) expect(field("published", date)).toBe(date);
    expect(field("published", " ")).toBeNull();
    for (const date of ["65", "1965-00", "1965-13", "1965-08-00", "1965-08-32", "August 1965"])
      expect(() => field("published", date)).toThrow();
  });

  test("a series position is not negative", () => {
    for (const index of [0, 1.5]) expect(field("seriesIndex", index)).toBe(index);
    for (const index of [-1, Number.NaN, "1"]) expect(() => field("seriesIndex", index)).toThrow();
  });

  test("lists name each entry once, whatever its case", () => {
    for (const key of ["authors", "subjects"]) {
      expect(field(key, [" Frank Herbert ", "frank herbert", "", "Brian Herbert"])).toEqual([
        "Frank Herbert",
        "Brian Herbert",
      ]);
      expect(field(key, ["", " "])).toBeNull();
      expect(field(key, ["x".repeat(500)])).toHaveLength(1);
      expect(() => field(key, ["x".repeat(501)])).toThrow();
      expect(() => field(key, "Frank Herbert")).toThrow();
    }
  });

  test("contributors need a name and a role", () => {
    expect(
      field("contributors", [
        { name: " Ann ", role: " trl " },
        { name: "", role: "trl" },
        { name: "Bo", role: "" },
      ]),
    ).toEqual([{ name: "Ann", role: "trl" }]);
    expect(field("contributors", [])).toBeNull();
    expect(field("contributors", [{ name: "x".repeat(500), role: "x".repeat(16) }])).toHaveLength(1);
    for (const bad of [
      "Ann",
      [{ name: "Ann" }],
      [null],
      [{ name: "x".repeat(501), role: "trl" }],
      [{ name: "Ann", role: "x".repeat(17) }],
    ])
      expect(() => field("contributors", bad)).toThrow();
  });

  test("identifiers carry a scheme, and an ISBN is checked", () => {
    expect(
      field("identifiers", [
        { scheme: "ISBN", value: "978-0-441-01359-3" },
        { scheme: "goodreads", value: " 44767458 " },
        { scheme: "", value: "x" },
        { scheme: "doi", value: "" },
      ]),
    ).toEqual([
      { scheme: "isbn", value: "9780441013593" },
      { scheme: "goodreads", value: "44767458" },
    ]);
    expect(field("identifiers", [])).toBeNull();
    expect(field("identifiers", [{ scheme: "x".repeat(32), value: "x".repeat(200) }])).toHaveLength(1);
    for (const bad of [
      "isbn",
      [{ scheme: "isbn", value: "12345" }],
      [{ scheme: "x".repeat(33), value: "x" }],
      [{ scheme: "doi", value: "x".repeat(201) }],
    ])
      expect(() => field("identifiers", bad)).toThrow();
  });

  test("an ISBN is 13 digits, or 10 with an X to close", () => {
    expect(normalizeIsbn("urn:isbn:9780441013593")).toBe("9780441013593");
    expect(normalizeIsbn("ISBN 0-8044-2957-x")).toBe("080442957X");
    for (const isbn of ["978044101359", "97804410135930", "X804429570", ""])
      expect(() => normalizeIsbn(isbn)).toThrow();
  });

  test("a plugin's value is JSON of at most 4 KiB", () => {
    expect(checkedExtensionValue("p.k", { shelf: ["read"] })).toEqual({ shelf: ["read"] });
    // The quotes around the text count too.
    expect(checkedExtensionValue("p.k", "x".repeat(4094))).toHaveLength(4094);
    expect(() => checkedExtensionValue("p.k", "x".repeat(4095))).toThrow();
    expect(() => checkedExtensionValue("p.k", undefined)).toThrow();
  });
});

describe("a set of changes", () => {
  test("clearing a field is kept only where the writer may clear", () => {
    const change = { subtitle: " ", publisher: "Ace", "p.k": null };
    expect(checkedMetadataFields(change, { allowNull: true })).toEqual({
      subtitle: null,
      publisher: "Ace",
      "p.k": null,
    });
    expect(checkedMetadataFields(change, { allowNull: false })).toEqual({ publisher: "Ace" });
  });

  test("a plugin writes standard fields and its own, never another plugin's", () => {
    const options = { allowNull: false, namespace: "goodreads" };
    expect(checkedMetadataFields({ subtitle: "Dune", "goodreads.shelf": "read" }, options)).toEqual({
      subtitle: "Dune",
      "goodreads.shelf": "read",
    });
    expect(() => checkedMetadataFields({ "calibre.shelf": "read" }, options)).toThrow("goodreads cannot write");
    expect(checkedMetadataFields({ "calibre.shelf": "read" }, { allowNull: false })).toEqual({
      "calibre.shelf": "read",
    });
    expect(() => checkedMetadataFields({ "Not a key": 1 }, options)).toThrow("Unknown field");
  });

  test("one field holds at most 128 KiB", () => {
    // Each entry is 502 bytes with its quotes, one more with its comma, plus the brackets.
    const subjects = (bytes: number) => {
      const entries = Array.from({ length: 260 }, (_, index) => String(index).padStart(500, "s"));
      const left = bytes - (2 + entries.length * 503) - 2;
      return [...entries, "t".repeat(left)];
    };
    expect(() => checkedMetadataFields({ subjects: subjects(128 * 1024) }, { allowNull: false })).not.toThrow();
    expect(() => checkedMetadataFields({ subjects: subjects(128 * 1024 + 1) }, { allowNull: false })).toThrow(
      "too large",
    );
  });
});

test("a record's value and the author a shelf sorts by", () => {
  const record = { fields: [{ field: "subtitle", value: "Dune" }] } as never;
  expect(resolvedMetadataValue(record, "subtitle")).toBe("Dune");
  expect(resolvedMetadataValue(record, "publisher")).toBeUndefined();
  expect(resolvedMetadataValue(null, "subtitle")).toBeUndefined();
  expect(authorOrderKey({ author: "Frank Herbert", authorSort: "Herbert, Frank" })).toBe("Herbert, Frank");
  expect(authorOrderKey({ author: "Frank Herbert", authorSort: null })).toBe("Frank Herbert");
  expect(authorOrderKey({})).toBe("");
});

test("a list of books and the fields wanted of them is bounded and without repeats", () => {
  const query = { bookIds: ["a", "b"], fields: ["publisher", "goodreads.rating"] };
  expect(normalizeBookMetadataListQuery(query)).toEqual(query);
  expect(normalizeBookMetadataListQuery({ ...query, bookIds: [] }).bookIds).toEqual([]);
  for (const wrong of [
    { bookIds: ["a", "a"] },
    { bookIds: [""] },
    { bookIds: Array.from({ length: 501 }, (_, index) => `b${index}`) },
    { bookIds: "a" },
    { fields: [] },
    { fields: ["Not a field"] },
    { fields: Array.from({ length: 17 }, (_, index) => `x.f${index}`) },
  ])
    expect(() => normalizeBookMetadataListQuery({ ...query, ...wrong } as never)).toThrow();
});
