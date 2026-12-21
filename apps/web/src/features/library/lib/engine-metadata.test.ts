import { expect, test } from "bun:test";
import { withDom } from "@tests/helpers/foliate-dom";
import { fieldsFromEngineMetadata, publishedDate } from "./engine-metadata";

test("the engine's metadata maps onto the standard fields, empties dropped", async () => {
  await withDom(() => {
    expect(
      fieldsFromEngineMetadata({
        title: "Dune",
        subtitle: " Book One ",
        author: [{ name: { en: "Frank Herbert" } }, "frank herbert"],
        translator: "Ann Lee",
        publisher: [{ name: "Chilton" }],
        published: "1965-08-01T00:00:00Z",
        language: ["en", "fr"],
        description: "<p>Desert <b>planet</b>.</p><p>Spice.</p>",
        subject: ["Science fiction", { name: "Ecology" }],
        identifier: "urn:uuid:42",
        altIdentifier: [
          { scheme: "ISBN", value: "978-0-441-17271-9" },
          { scheme: "isbn", value: "nope" },
        ],
        belongsTo: { series: { name: "Dune Chronicles", position: "1" } },
      }),
    ).toEqual({
      subtitle: "Book One",
      authors: ["Frank Herbert"],
      contributors: [{ name: "Ann Lee", role: "trl" }],
      series: "Dune Chronicles",
      seriesIndex: 1,
      description: "Desert planet.\n\nSpice.",
      publisher: "Chilton",
      published: "1965-08-01",
      language: "en",
      identifiers: [
        { scheme: "uuid", value: "42" },
        { scheme: "isbn", value: "9780441172719" },
      ],
      subjects: ["Science fiction", "Ecology"],
    });
    expect(fieldsFromEngineMetadata({ title: "x", language: "und" })).toEqual({});
    expect(fieldsFromEngineMetadata(undefined)).toEqual({});
  });
});

test("EPUB sort names match the native extractor: one per author, only when every author has one", async () => {
  await withDom(() => {
    // The same authors as crates/store book_metadata.rs
    // `author_sort_names_come_from_file_as_when_every_author_has_one`.
    expect(
      fieldsFromEngineMetadata({
        author: [
          { name: "Frank Herbert", sortAs: "Herbert, Frank" },
          { name: "Kevin J. Anderson", sortAs: "Anderson, Kevin J." },
          { name: "frank herbert", sortAs: "Herbert, Frank" },
        ],
      }).authorSort,
    ).toBe("Herbert, Frank & Anderson, Kevin J.");
    expect(
      fieldsFromEngineMetadata({ author: [{ name: "Frank Herbert", sortAs: "Herbert, Frank" }, "Brian Herbert"] })
        .authorSort,
    ).toBeUndefined();
    // calibre's form: the list's sort name on every author.
    expect(
      fieldsFromEngineMetadata({
        author: [
          { name: "SoBooKs.cc", sortAs: "SoBooKs.cc & 李光耀" },
          { name: "李光耀", sortAs: "SoBooKs.cc & 李光耀" },
        ],
      }).authorSort,
    ).toBe("SoBooKs.cc & 李光耀");
  });
});

test("oversized file metadata is clipped, never rejected", async () => {
  await withDom(() => {
    const fields = fieldsFromEngineMetadata({
      description: "界".repeat(30_000),
      subject: Array.from({ length: 200 }, (_, index) => `s${index}`),
    });
    expect(Array.from(fields.description!).length).toBe(20_000);
    expect(fields.subjects).toHaveLength(64);
  });
});

test("a list of escaped characters is cut to what the store admits for one value", async () => {
  await withDom(() => {
    // Sixty-four items of five hundred control characters are 192 KB of JSON,
    // past the 128 KiB the store's projector admits for one value.
    const long = (index: number) => `${index}${"\u0001".repeat(500)}`;
    const fields = fieldsFromEngineMetadata({
      author: Array.from({ length: 64 }, (_, index) => long(index)),
      subject: Array.from({ length: 64 }, (_, index) => long(index)),
      translator: Array.from({ length: 64 }, (_, index) => long(index)),
    });
    for (const list of [fields.authors!, fields.subjects!, fields.contributors!]) {
      expect(new TextEncoder().encode(JSON.stringify(list)).length).toBeLessThanOrEqual(128 * 1024);
      expect(list.length).toBeGreaterThan(30);
      expect(list.length).toBeLessThan(64);
    }
    expect(fields.authors![1]!.startsWith("1")).toBe(true);
  });
});

test("dates keep what they name", () => {
  expect(publishedDate("D:20010506120000")).toBe("2001-05-06");
  expect(publishedDate("1998-13")).toBe("1998");
  expect(publishedDate("2004-02")).toBe("2004-02");
  expect(publishedDate("0101-01-01")).toBeNull();
  expect(publishedDate("someday")).toBeNull();
});
