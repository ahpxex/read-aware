import { expect, test } from "bun:test";
import { koboDocumentHref, koboSource, looksLikeSqlite } from "./kobo-database";

test("Kobo rows become annotations with their document and order", () => {
  const source = koboSource({
    bookmarks: 3,
    books: [
      {
        volumeId: "file:///mnt/onboard/Herbert/Dune%20-%20Frank%20Herbert.kepub.epub",
        title: null,
        author: "Frank Herbert",
        annotations: [
          {
            text: "Fear is the mind-killer.",
            note: "Litany",
            created: "2024-03-01T10:00:00.000",
            contentId: "file:///mnt/onboard/Herbert/Dune%20-%20Frank%20Herbert.kepub.epub!OEBPS!Text!ch2.xhtml",
            position: 2.5,
          },
          { text: "Plain", note: null, created: "garbage", contentId: "elsewhere", position: null },
        ],
      },
    ],
  });
  expect(source.skipped.bookmarks).toBe(3);
  expect(source.books[0].title).toBe("Dune - Frank Herbert");
  expect(source.books[0].authors).toEqual(["Frank Herbert"]);
  expect(source.books[0].annotations).toEqual([
    {
      kind: "note",
      quote: "Fear is the mind-killer.",
      body: "Litany",
      createdAt: "2024-03-01T10:00:00.000Z",
      position: 2.5,
      section: { href: "OEBPS/Text/ch2.xhtml" },
    },
    { kind: "highlight", quote: "Plain" },
  ]);
});

test("a chapter's ContentID names its document in either Kobo spelling", () => {
  const volume = "file:///mnt/onboard/book.epub";
  expect(koboDocumentHref(volume, `${volume}#(12)OEBPS/Text/ch09.html`)).toBe("OEBPS/Text/ch09.html");
  expect(koboDocumentHref("8f2a-uuid", "8f2a-uuid!OEBPS!ch1.xhtml")).toBe("OEBPS/ch1.xhtml");
  expect(koboDocumentHref(volume, `${volume}`)).toBeUndefined();
  expect(looksLikeSqlite(new TextEncoder().encode("SQLite format 3\u0000rest"))).toBe(true);
  expect(looksLikeSqlite(new TextEncoder().encode("return {"))).toBe(false);
});
