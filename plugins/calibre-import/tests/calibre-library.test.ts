import { Database } from "bun:sqlite";
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { calibreDate, languageTag, readCalibreLibrary, stars } from "../src/calibre-library";
import { htmlToText } from "../src/html-text";

const dir = mkdtempSync(join(tmpdir(), "calibre-library-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const SCHEMA = readFileSync(join(import.meta.dir, "fixtures/calibre-9.19-schema.sql"), "utf8");

let counter = 0;
/** A library database with Calibre's own tables, as the bytes the plugin reads. */
function library(fill: (db: Database) => void): Uint8Array {
  const path = join(dir, `metadata-${counter++}.db`);
  const db = new Database(path, { create: true });
  db.run(SCHEMA);
  fill(db);
  db.close();
  return new Uint8Array(readFileSync(path));
}

test("a book with everything Calibre records about it", () => {
  const bytes = library((db) => {
    db.run(`INSERT INTO books (id, title, sort, timestamp, pubdate, series_index, author_sort, path, uuid, has_cover)
            VALUES (3, '杀死一只知更鸟', '杀死一只知更鸟', '2026-12-02 07:21:08+00:00', '2017-01-31 16:00:00+00:00', 1.5,
                    'Lee, Harper & 哈珀·李', 'Ha Po _Li/Sha Si (3)', 'uuid-3', 1)`);
    db.run("INSERT INTO authors (id, name, sort) VALUES (1, 'Harper Lee', 'Lee, Harper'), (2, '哈珀·李', '哈珀·李')");
    // Link order is Calibre's author order.
    db.run("INSERT INTO books_authors_link (id, book, author) VALUES (10, 3, 2), (11, 3, 1)");
    db.run("INSERT INTO tags (id, name) VALUES (1, '小说'), (2, '美国文学')");
    db.run("INSERT INTO books_tags_link (book, tag) VALUES (3, 1), (3, 2)");
    db.run("INSERT INTO series (id, name, sort) VALUES (1, '哈珀·李作品', '哈珀·李作品')");
    db.run("INSERT INTO books_series_link (book, series) VALUES (3, 1)");
    db.run("INSERT INTO publishers (id, name) VALUES (1, '译林出版社')");
    db.run("INSERT INTO books_publishers_link (book, publisher) VALUES (3, 1)");
    db.run("INSERT INTO ratings (id, rating) VALUES (1, 7)");
    db.run("INSERT INTO books_ratings_link (book, rating) VALUES (3, 1)");
    db.run("INSERT INTO languages (id, lang_code) VALUES (1, 'zho'), (2, 'eng')");
    db.run("INSERT INTO books_languages_link (book, lang_code, item_order) VALUES (3, 2, 1), (3, 1, 0)");
    db.run(
      "INSERT INTO identifiers (book, type, val) VALUES (3, 'isbn', '978-7-5447-6650-0'), (3, 'MOBI-ASIN', 'B06VSFXC4C')",
    );
    db.run("INSERT INTO comments (book, text) VALUES (3, '<div><p>第一段&nbsp;&amp;</p><p>第二段<br/>换行</p></div>')");
    db.run(`INSERT INTO data (book, format, uncompressed_size, name) VALUES
            (3, 'AZW3', 611823, 'Sha Si - Ha Po _Li'), (3, 'EPUB', 400000, 'Sha Si - Ha Po _Li')`);
    db.run(`INSERT INTO custom_columns (label, name, datatype, display, normalized, mark_for_delete)
            VALUES ('read_status', 'Read status', 'enumeration', '{}', 1, 0), ('gone', 'Deleted', 'text', '{}', 0, 1)`);
  });
  const { books, customColumns } = readCalibreLibrary(bytes);
  expect(customColumns).toEqual(["Read status"]);
  expect(books).toHaveLength(1);
  const [book] = books;
  expect(book).toMatchObject({
    id: 3,
    uuid: "uuid-3",
    title: "杀死一只知更鸟",
    authors: ["哈珀·李", "Harper Lee"],
    authorSort: "Lee, Harper & 哈珀·李",
    folder: "Ha Po _Li/Sha Si (3)",
    cover: "Ha Po _Li/Sha Si (3)/cover.jpg",
    series: "哈珀·李作品",
    seriesIndex: 1.5,
    tags: ["小说", "美国文学"],
    rating: 3.5,
    publisher: "译林出版社",
    languages: ["zh", "en"],
    identifiers: [
      { scheme: "isbn", value: "978-7-5447-6650-0" },
      { scheme: "mobi-asin", value: "B06VSFXC4C" },
    ],
    description: "第一段 &\n\n第二段\n换行",
  });
  expect(book!.formats).toEqual([
    { format: "AZW3", path: "Ha Po _Li/Sha Si (3)/Sha Si - Ha Po _Li.azw3", size: 611823 },
    { format: "EPUB", path: "Ha Po _Li/Sha Si (3)/Sha Si - Ha Po _Li.epub", size: 400000 },
  ]);
  // Calibre stored the local midnight of 1 February as a UTC instant; the reader's calendar date depends on their zone.
  expect(book!.published).toBe(calibreDate("2017-01-31 16:00:00+00:00"));
});

test("a bare book: no series index without a series, no cover, unrated, no date", () => {
  const bytes = library((db) => {
    db.run(`INSERT INTO books (id, title, pubdate, series_index, path, uuid, has_cover)
            VALUES (1, 'Untitled', '0101-01-01 00:00:00+00:00', 1.0, 'Unknown/Untitled (1)', 'u1', 0)`);
    db.run("INSERT INTO ratings (id, rating) VALUES (1, 0)");
    db.run("INSERT INTO books_ratings_link (book, rating) VALUES (1, 1)");
  });
  expect(readCalibreLibrary(bytes).books[0]).toMatchObject({
    authors: [],
    cover: null,
    series: null,
    seriesIndex: null,
    rating: null,
    published: null,
    formats: [],
  });
});

test("a database that is not a Calibre library is told apart from an unreadable one", () => {
  const path = join(dir, "other.db");
  const db = new Database(path, { create: true });
  db.run("CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT)");
  db.close();
  expect(() => readCalibreLibrary(new Uint8Array(readFileSync(path)))).toThrow(
    expect.objectContaining({ code: "calibre/not-a-library" }),
  );
  expect(() => readCalibreLibrary(new TextEncoder().encode("x".repeat(200)))).toThrow(
    expect.objectContaining({ code: "calibre/unreadable-database" }),
  );
});

test("dates, languages and ratings convert the way Calibre shows them", () => {
  const local = new Date(2014, 9, 5); // 5 October 2014, local midnight
  expect(calibreDate(local.toISOString().replace("T", " ").replace("Z", "+00:00"))).toBe("2014-10-05");
  expect(calibreDate("0101-01-01 00:00:00+00:00")).toBeNull();
  expect(calibreDate("garbage")).toBeNull();
  expect(languageTag("zho")).toBe("zh");
  expect(languageTag("fra")).toBe("fr");
  expect(languageTag("yue")).toBe("yue");
  expect(languageTag("und")).toBeNull();
  expect(languageTag("not a code")).toBeNull();
  expect(stars(0)).toBeNull();
  expect(stars(1)).toBe(0.5);
  expect(stars(7)).toBe(3.5);
  expect(stars(10)).toBe(5);
});

test("descriptions lose their markup and keep their paragraphs", () => {
  expect(htmlToText("<p>One&#8217;s &lt;b&gt;</p>\n<p>Two&#x2014;three</p><script>x()</script>")).toBe(
    "One’s <b>\n\nTwo—three",
  );
  expect(htmlToText("plain   text")).toBe("plain text");
});
