/**
 * Books in every reader format besides EPUB, written into a directory before
 * the app starts. The engine's own fixtures (apps/web/tests/fixtures) provide
 * the PDF, MOBI, KF8 and FB2 files; a comic archive and plain-text formats
 * are made here.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { zipSync, zlibSync } from "fflate";
import { fb2Fixture } from "../../web/tests/fixtures/foliate-books";
import { makeKF8Fixture, makeMOBI6Fixture } from "../../web/tests/fixtures/foliate-mobi";
import { makePDFFixture } from "../../web/tests/fixtures/foliate-pdf";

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

/** An RGB PNG of one colour. */
function solidPng(width: number, height: number, [r, g, b]: [number, number, number]): Uint8Array {
  const row = new Uint8Array(1 + width * 3);
  for (let x = 0; x < width; x++) row.set([r, g, b], 1 + x * 3);
  const raw = new Uint8Array(row.length * height);
  for (let y = 0; y < height; y++) raw.set(row, y * row.length);
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 2, 0, 0, 0], 8); // 8-bit depth, truecolour, deflate, no filter method, no interlace
  return concat(
    Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
    chunk("IHDR", header),
    chunk("IDAT", zlibSync(raw)),
    chunk("IEND", new Uint8Array()),
  );
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const body = concat(new TextEncoder().encode(type), data);
  const bytes = new Uint8Array(12 + data.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, data.length);
  bytes.set(body, 4);
  view.setUint32(8 + data.length, crc32(body));
  return bytes;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}
