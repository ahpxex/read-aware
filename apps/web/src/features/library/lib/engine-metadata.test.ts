import { expect, test } from "bun:test";
import { withDom } from "../../../../tests/helpers/foliate-dom";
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

test("dates keep what they name", () => {
  expect(publishedDate("D:20010506120000")).toBe("2001-05-06");
  expect(publishedDate("1998-13")).toBe("1998");
  expect(publishedDate("2004-02")).toBe("2004-02");
  expect(publishedDate("0101-01-01")).toBeNull();
  expect(publishedDate("someday")).toBeNull();
});
