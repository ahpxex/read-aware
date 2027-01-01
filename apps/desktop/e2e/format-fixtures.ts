/**
 * Books in every reader format besides EPUB, written into a directory before
 * the app starts. The engine's own fixtures (apps/web/tests/fixtures) provide
 * the PDF, MOBI, KF8 and FB2 files; a comic archive and plain-text formats
 * are made here.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { zipSync } from "fflate";
import { fb2Fixture } from "../../web/tests/fixtures/foliate-books";
import { makeKF8Fixture, makeMOBI6Fixture } from "../../web/tests/fixtures/foliate-mobi";
import { makePDFFixture } from "../../web/tests/fixtures/foliate-pdf";
import { solidPng } from "../../web/tests/fixtures/solid-png";

/** The fixture files and how the shelf and the reader show them. */
export const FORMAT_BOOKS = {
  pdf: { file: "engine.pdf", title: "PDF Engine Fixture", author: "Test Writer" },
  mobi: { file: "engine.mobi", title: "MOBI & KF8 Fixture", author: "Ada Writer" },
  /** The MOBI fixture's metadata, in a KF8 file. */
  azw3: { file: "engine.azw3", title: "MOBI & KF8 Fixture", author: "Ada Writer" },
  fb2: { file: "engine.fb2", title: "Test Book", author: "Ada Writer" },
  cbz: { file: "Night Train.cbz", title: "Night Train", author: "Comic Artist" },
  txt: { file: "Plain Notes.txt", title: "Plain Notes" },
  md: { file: "Markdown Notes.md", title: "Markdown Notes" },
} as const;

export type FormatBook = keyof typeof FORMAT_BOOKS;

/** Writes every fixture into `dir` and returns their paths. */
export async function writeFormatBooks(dir: string): Promise<Record<FormatBook, string>> {
  const path = (book: FormatBook) => join(dir, FORMAT_BOOKS[book].file);
  writeFileSync(path("pdf"), await makePDFFixture([600, 800], 3));
  writeFileSync(path("mobi"), new Uint8Array(await makeMOBI6Fixture().file.arrayBuffer()));
  writeFileSync(path("azw3"), new Uint8Array(await makeKF8Fixture().file.arrayBuffer()));
  writeFileSync(path("fb2"), fb2Fixture);
  writeFileSync(path("cbz"), comicArchive());
  writeFileSync(
    path("txt"),
    "Plain Notes\n\nThe first paragraph of a plain text file.\n\nThe second paragraph ends the file.\n",
  );
  writeFileSync(
    path("md"),
    "# Markdown Notes\n\nA paragraph with **strong** words.\n\n## A Second Heading\n\n- one item\n- another item\n",
  );
  return Object.fromEntries(Object.keys(FORMAT_BOOKS).map((book) => [book, path(book as FormatBook)])) as Record<
    FormatBook,
    string
  >;
}

/** Three pages, each a flat colour, and the ComicInfo.xml that names the comic. */
function comicArchive(): Uint8Array {
  const pages: [number, number, number][] = [
    [200, 40, 40],
    [40, 160, 60],
    [40, 60, 200],
  ];
  const comicInfo = `<?xml version="1.0" encoding="utf-8"?>
<ComicInfo xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema">
  <Title>${FORMAT_BOOKS.cbz.title}</Title>
  <Writer>${FORMAT_BOOKS.cbz.author}</Writer>
  <PageCount>${pages.length}</PageCount>
</ComicInfo>`;
  return zipSync({
    "ComicInfo.xml": new TextEncoder().encode(comicInfo),
    ...Object.fromEntries(pages.map((rgb, index) => [`page-${index + 1}.png`, solidPng(300, 450, rgb)])),
  });
}
