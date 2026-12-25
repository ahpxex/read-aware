/**
 * Books heavy enough to show what reading costs: long novels, chapters of a
 * million characters, picture books, scans and comics with pages as large as
 * real ones. All are made here from a seed, once per machine, under
 * target/e2e-perf (git-ignored).
 */
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { strToU8, zipSync, type Zippable } from "fflate";
import { makeScannedPDFFixture } from "../../../web/tests/fixtures/foliate-pdf";
import { DEFAULT_LIBRARY, makeBook } from "../../sandbox/books";
import { seededRandom } from "../fault-proxy";
import { patternPng } from "../images";
import { REPO_ROOT } from "../readaware";

/** Where the made books and libraries stay between runs. */
export const PERF_CACHE = join(REPO_ROOT, "target/e2e-perf");
/** Raise when what a book is made of changes, so that no cached one of another make is used. */
const BOOKS_VERSION = 1;

export interface PerfBook {
  file: string;
  /** How the shelf names it. */
  title: string | RegExp;
  make: () => Uint8Array | Promise<Uint8Array>;
}

/** The size of a scanned or drawn page, in pixels. */
const PAGE_PIXELS = [1200, 1600] as const;

export const PERF_BOOKS = {
  /** 4.5 MB of text in 150 chapters. */
  novel: {
    file: "novel.epub",
    title: /^The \w+ \w+ 00001/,
    make: () => makeBook(1, { ...DEFAULT_LIBRARY, chapters: 150, kilobytes: 4_500 }),
  },
  /** Two chapters of 1.2 million Chinese characters each: a web novel exported without chapters. */
  endlessChapter: {
    file: "endless-chapter.epub",
    title: "遗忘的来信 00003",
    make: () => makeBook(3, { ...DEFAULT_LIBRARY, chapters: 2, kilobytes: 2_400 }),
  },
  /** 60 sections, each with a full-page picture. */
  pictures: { file: "pictures.epub", title: "The Picture Book", make: makePictureBook },
  /** 60 pages, each one picture: what a scan is. */
  scan: { file: "scan.pdf", title: "Scan", make: () => makeScannedPDFFixture(60, PAGE_PIXELS) },
  /** 400 pages of text. */
  textPdf: { file: "text.pdf", title: "The Long Report", make: makeTextPDF },
  /** 80 drawn pages. */
  comic: { file: "The Long Comic.cbz", title: "The Long Comic", make: makeComic },
  /** 8 MB of plain Chinese text with a heading for every chapter. */
  plainText: { file: "The Long Text.txt", title: "The Long Text", make: makePlainText },
} satisfies Record<string, PerfBook>;

export type PerfBookName = keyof typeof PERF_BOOKS;

/** The path of a perf book, made on first use. */
export async function perfBook(name: PerfBookName): Promise<string> {
  const { file, make } = PERF_BOOKS[name];
  const dir = join(PERF_CACHE, `books-${BOOKS_VERSION}`);
  const path = join(dir, file);
  if (!existsSync(path)) {
    mkdirSync(dir, { recursive: true });
    // Under another name until complete; test files may ask for one book at once.
    const partial = `${path}.${process.pid}`;
    writeFileSync(partial, await make());
    renameSync(partial, path);
  }
  return path;
}

function makePictureBook(): Uint8Array {
  const count = 60;
  const ids = Array.from({ length: count }, (_, index) => `plate-${index + 1}`);
  const files: Zippable = {
    // First and uncompressed, as EPUB requires.
    mimetype: [strToU8("application/epub+zip"), { level: 0 }],
    "META-INF/container.xml": strToU8(
      '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    ),
    "nav.xhtml": strToU8(
      `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol>${ids.map((id, index) => `<li><a href="${id}.xhtml">Plate ${index + 1}</a></li>`).join("")}</ol></nav></body></html>`,
    ),
    "book.opf": strToU8(
      `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:readaware:perf:pictures</dc:identifier><dc:title>The Picture Book</dc:title><dc:creator>Perf</dc:creator><dc:language>en</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>${ids.map((id) => `<item id="${id}" href="${id}.xhtml" media-type="application/xhtml+xml"/><item id="${id}-image" href="${id}.png" media-type="image/png"/>`).join("")}</manifest><spine>${ids.map((id) => `<itemref idref="${id}"/>`).join("")}</spine></package>`,
    ),
  };
  ids.forEach((id, index) => {
    files[`${id}.xhtml`] = strToU8(
      `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Plate ${index + 1}</title></head><body><h1>Plate ${index + 1}</h1><p>What the plate shows.</p><img src="${id}.png" alt="Plate ${index + 1}"/></body></html>`,
    );
    files[`${id}.png`] = [patternPng(...PAGE_PIXELS, index), { level: 0 }];
  });
  return zipSync(files);
}

function makeComic(): Uint8Array {
  const pages = Array.from({ length: 80 }, (_, index) => [
    `page-${String(index + 1).padStart(3, "0")}.png`,
    [patternPng(...PAGE_PIXELS, index), { level: 0 }] as [Uint8Array, { level: 0 }],
  ]);
  return zipSync(Object.fromEntries(pages) as Zippable);
}

const PDF_WORDS =
  "the report found that every system under load fails at its slowest part and not at its largest".split(" ");

async function makeTextPDF(): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle("The Long Report");
  const font = await pdf.embedFont(StandardFonts.TimesRoman);
  const random = seededRandom(11);
  for (let number = 1; number <= 400; number++) {
    const page = pdf.addPage([600, 800]);
    const lines = Array.from({ length: 48 }, () =>
      Array.from({ length: 14 }, () => PDF_WORDS[Math.floor(random() * PDF_WORDS.length)]).join(" "),
    );
    page.drawText([`Page ${number}`, ...lines].join("\n"), { x: 50, y: 750, size: 11, lineHeight: 14, font });
  }
  return await pdf.save();
}

function makePlainText(): Uint8Array {
  const random = seededRandom(23);
  const characters = "山水之间有人走过旧桥看见灯火想起从前的事于是停下脚步听风吹过屋檐与树梢";
  const parts: string[] = [];
  for (let chapter = 1; chapter <= 800; chapter++) {
    parts.push(`第${chapter}章 旧桥`);
    for (let line = 0; line < 34; line++) {
      let text = "　　";
      for (let at = 0; at < 98; at++) text += characters[Math.floor(random() * characters.length)];
      parts.push(`${text}。`);
    }
  }
  return new TextEncoder().encode(parts.join("\n\n"));
}
